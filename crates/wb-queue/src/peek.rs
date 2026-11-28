//! A read-only look at a session's jobs for the Sessions screen (Phase 6a). The queue is the only writer of
//! `transcript.db`; a listing never opens it for writing and never waits for the queue: the connection is read-only with
//! a zero busy timeout, and a database that is busy or locked answers "unknown" (`Ok(None)`), not an error.

use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, ErrorCode, OpenFlags};

use crate::Result;
use crate::store::{JobKind, JobState};

/// What the listing needs of one job.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JobSummary {
    pub kind: JobKind,
    pub state: JobState,
    pub cursor_ms: u64,
}

/// The jobs of the session whose database is `db`. `Ok(None)`: the database is busy or locked right now (state unknown).
/// An error is a database that cannot be read at all (damaged, another schema).
pub fn read_job_summaries(db: &Path) -> Result<Option<Vec<JobSummary>>> {
    match read(db) {
        // Busy or locked; read-only recovery of a crash's leftover WAL; or a writer still creating the tables.
        Err(rusqlite::Error::SqliteFailure(e, msg))
            if matches!(
                e.code,
                ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked | ErrorCode::ReadOnly
            ) || msg
                .as_deref()
                .is_some_and(|m| m.starts_with("no such table")) =>
        {
            Ok(None)
        }
        other => Ok(Some(other?)),
    }
}

/// A `file:` URI for `db` that SQLite opens as an immutable file: no `-wal` or `-shm` file is created or read.
fn immutable_uri(db: &Path) -> String {
    let path = db.to_string_lossy().replace('\\', "/");
    let mut enc = String::with_capacity(path.len());
    for c in path.chars() {
        match c {
            '%' => enc.push_str("%25"),
            '?' => enc.push_str("%3f"),
            '#' => enc.push_str("%23"),
            ' ' => enc.push_str("%20"),
            c => enc.push(c),
        }
    }
    let lead = if enc.starts_with('/') {
        "file:"
    } else {
        "file:///"
    };
    format!("{lead}{enc}?immutable=1")
}

fn read(db: &Path) -> rusqlite::Result<Vec<JobSummary>> {
    // A WAL database opened even read-only creates `-wal` and `-shm` beside it, and those would join the session's
    // backup mirror and manifest. A cleanly closed session has no `-wal` (the last connection checkpoints and removes it),
    // so it is read as an immutable file. If a `-wal` exists the queue or a crash left it, and the normal read-only open
    // is needed to see its pages.
    // shortcut: an immutable read can see a torn page if the queue opens and writes the session during the read; that
    // gives "unknown" for one poll, never a write.
    let wal = db.with_file_name(format!(
        "{}-wal",
        db.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("transcript.db")
    ));
    let conn = if wal.exists() {
        Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY)?
    } else {
        Connection::open_with_flags(
            immutable_uri(db),
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
        )?
    };
    conn.busy_timeout(Duration::ZERO)?;
    let mut st = conn.prepare("SELECT kind, state, cursor_ms FROM jobs ORDER BY position")?;
    let rows = st.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, i64>(2)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (kind, state, cursor) = row?;
        // An unknown kind or state is a newer app's database: skip the job rather than fail the listing.
        if let (Ok(kind), Ok(state)) = (JobKind::parse(&kind), JobState::parse(&state)) {
            out.push(JobSummary {
                kind,
                state,
                cursor_ms: u64::try_from(cursor).unwrap_or(0),
            });
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Error;
    use crate::revision::Transcript;
    use crate::store::NewJob;
    use crate::testutil::temp;
    use std::time::Instant;

    fn db_with_a_job(dir: &Path, state: JobState) {
        let mut t = Transcript::open(dir).unwrap();
        let id = t
            .store_mut()
            .create_job(&NewJob {
                session: "s".into(),
                kind: JobKind::Rolling,
                models_by_lang: serde_json::json!({}),
                languages: vec!["en".into()],
                revision: "post-1".into(),
                created_ms: 0,
            })
            .unwrap();
        t.store_mut().set_job_state(id, state, None, 1).unwrap();
    }

    #[test]
    fn a_closed_wal_database_is_readable_read_only() {
        let dir = temp("peek-wal");
        db_with_a_job(&dir, JobState::Done);
        let jobs = read_job_summaries(&dir.join("transcript.db"))
            .unwrap()
            .unwrap();
        assert_eq!(
            jobs.iter().map(|j| (j.kind, j.state)).collect::<Vec<_>>(),
            [(JobKind::Rolling, JobState::Done)]
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reading_does_not_write_the_database() {
        let dir = temp("peek-nowrite");
        db_with_a_job(&dir, JobState::Queued);
        let db = dir.join("transcript.db");
        let before = (
            std::fs::read(&db).unwrap(),
            std::fs::metadata(&db).unwrap().modified().unwrap(),
        );
        let files = |d: &Path| {
            let mut v: Vec<_> = std::fs::read_dir(d)
                .unwrap()
                .map(|e| e.unwrap().file_name())
                .collect();
            v.sort();
            v
        };
        let names = files(&dir);
        read_job_summaries(&db).unwrap();
        assert_eq!(
            files(&dir),
            names,
            "the listing left a new file beside the database"
        );
        let after = (
            std::fs::read(&db).unwrap(),
            std::fs::metadata(&db).unwrap().modified().unwrap(),
        );
        assert!(before == after, "the main database file changed");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The database is held by a writer (a rollback-journal database with an exclusive transaction: the case a
    /// non-WAL file would give): the listing answers at once with "unknown" and does not wait.
    #[test]
    fn a_busy_database_gives_unknown_without_waiting() {
        let dir = temp("peek-busy");
        let db = dir.join("transcript.db");
        let writer = Connection::open(&db).unwrap();
        writer
            .execute_batch(
                "PRAGMA journal_mode=DELETE; CREATE TABLE jobs(kind TEXT, state TEXT, cursor_ms INTEGER, position INTEGER);
                 BEGIN EXCLUSIVE;",
            )
            .unwrap();
        // A database with a connection open has a `-wal` file; without one it would be read as an immutable file.
        std::fs::write(dir.join("transcript.db-wal"), b"").unwrap();
        let t = Instant::now();
        let got = read_job_summaries(&db).unwrap();
        assert_eq!(got, None);
        assert!(
            t.elapsed() < Duration::from_millis(500),
            "{:?}",
            t.elapsed()
        );
        drop(writer);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_path_with_spaces_and_symbols_is_read() {
        let dir = temp("peek uri #1 %");
        db_with_a_job(&dir, JobState::Done);
        let jobs = read_job_summaries(&dir.join("transcript.db")).unwrap();
        assert_eq!(jobs.map(|j| j.len()), Some(1));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_that_is_not_a_database_is_an_error_not_unknown() {
        let dir = temp("peek-bad");
        let db = dir.join("transcript.db");
        std::fs::write(
            &db,
            b"this is not sqlite, it is long enough to be read as a header",
        )
        .unwrap();
        assert!(matches!(read_job_summaries(&db), Err(Error::Db(_))));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
