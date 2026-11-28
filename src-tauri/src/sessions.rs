//! `list_sessions`: one row per session folder in the recordings folder, for the Sessions screen (Phase 6a).
//!
//! Read-only: nothing here writes a session file, and the listing never opens `transcript.db` for writing or waits for it
//! (`wb_queue::peek`). A session the queue has open is not read from its file at all: the queue answers for it.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager as _};
use wb_queue::layout::{session_dirs, session_key};
use wb_queue::peek::{JobSummary, read_job_summaries};
use wb_queue::store::{JobKind, JobState};

use crate::boundary::blocking;
use crate::queue::QueueState;
use crate::state::{AppState, lock};

/// One session folder, as the Sessions screen shows it.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SessionRow {
    /// Absolute folder; Review and export (Phase 6b) open the session from it.
    pub dir: String,
    /// The queue's key for the session: `2027-02-08/hall-a__talk`, or the folder name for an import.
    pub name: String,
    pub programme_id: Option<String>,
    pub title: String,
    pub hall: Option<String>,
    pub scheduled: Option<String>,
    /// The IST day: the date folder, or the day `opened_at` falls on.
    pub date_ist: String,
    pub opened_at: String,
    pub closed_at: Option<String>,
    pub expected_languages: Vec<String>,
    /// "devanagari" or "nastaliq", from `start-options.json`.
    pub script: Option<String>,
    /// "record_post" or "live_post": `start-options.json` holds the real one (`session.json` always says record_post).
    pub mode: String,
    pub audio_ms: u64,
    pub parts: u32,
    /// recording, interrupted, recorded, transcribing, transcribed, reviewed (not before 6b) or unknown.
    pub state: &'static str,
    pub rolling_cursor_ms: Option<u64>,
    /// The night job's state (queued, running, paused, done, parked) when the session has one.
    pub night: Option<&'static str>,
    /// Why the session is "best finished on a faster machine", from `faster-machine.json`.
    pub faster_machine: Option<String>,
    /// Why a file could not be read, or why the state is unknown.
    pub error: Option<String>,
}

const SESSION_FILE: &str = "session.json";
const DB_FILE: &str = "transcript.db";

fn state_name(s: JobState) -> &'static str {
    match s {
        JobState::Queued => "queued",
        JobState::Running => "running",
        JobState::Paused => "paused",
        JobState::Done => "done",
        JobState::Parked => "parked",
    }
}

fn read_json(path: &Path) -> Option<serde_json::Value> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

/// The jobs of a session the queue does not have open, from its database; `Err` is why the state is unknown.
fn jobs_from_file(dir: &Path) -> Result<Vec<JobSummary>, String> {
    let db = dir.join(DB_FILE);
    if !db.is_file() {
        return Ok(Vec::new());
    }
    match read_job_summaries(&db) {
        Ok(Some(jobs)) => Ok(jobs),
        Ok(None) => Err("the transcript database is busy".to_owned()),
        Err(e) => Err(format!("the transcript database could not be read: {e}")),
    }
}

/// The state of a closed session from its jobs.
fn state_of_jobs(
    jobs: &[JobSummary],
) -> (
    &'static str,
    Option<u64>,
    Option<&'static str>,
    Option<String>,
) {
    let main: Vec<&JobSummary> = jobs
        .iter()
        .filter(|j| matches!(j.kind, JobKind::Rolling | JobKind::Import))
        .collect();
    let night = jobs
        .iter()
        .find(|j| j.kind == JobKind::Night)
        .map(|j| state_name(j.state));
    let cursor = jobs
        .iter()
        .find(|j| j.kind == JobKind::Rolling)
        .map(|j| j.cursor_ms);
    if main.is_empty() {
        return ("recorded", cursor, night, None);
    }
    if main.iter().any(|j| j.state == JobState::Parked) {
        let why = "A transcription job stopped; the Queue screen says why.".to_owned();
        return ("transcribing", cursor, night, Some(why));
    }
    if main.iter().all(|j| j.state == JobState::Done) {
        ("transcribed", cursor, night, None)
    } else {
        ("transcribing", cursor, night, None)
    }
}

/// One folder's row. `open_jobs` has the jobs of the sessions the queue has open (read from the queue, not the file).
fn row_of(
    dir: &Path,
    live: &dyn Fn(&Path) -> bool,
    open_jobs: &HashMap<PathBuf, Vec<JobSummary>>,
) -> SessionRow {
    let name = session_key(dir);
    let mut row = SessionRow {
        dir: dir.display().to_string(),
        name,
        programme_id: None,
        title: dir
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        hall: None,
        scheduled: None,
        date_ist: String::new(),
        opened_at: String::new(),
        closed_at: None,
        expected_languages: Vec::new(),
        script: None,
        mode: "record_post".to_owned(),
        audio_ms: 0,
        parts: 0,
        state: "unknown",
        rolling_cursor_ms: None,
        night: None,
        faster_machine: None,
        error: None,
    };
    // A date folder above the session gives the day; otherwise the day the recording opened on.
    if let Some(day) = row.name.split_once('/').map(|(d, _)| d.to_owned()) {
        row.date_ist = day;
    }
    let meta = match wb_recorder::session::load_meta(dir) {
        Ok(m) => m,
        Err(e) => {
            // session.json can be mid-write or damaged: this poll says unknown, the next one may read it.
            row.error = Some(format!("session.json could not be read: {e}"));
            return row;
        }
    };
    row.programme_id = meta.programme_id;
    row.title = meta.title;
    row.hall = meta.hall;
    row.scheduled = meta.scheduled;
    if row.date_ist.is_empty() {
        row.date_ist = meta.opened_at.chars().take(10).collect();
    }
    row.opened_at = meta.opened_at;
    row.closed_at = meta.closed_at;
    row.expected_languages = meta.expected_languages;
    row.mode = meta.mode;
    if let Some(v) = read_json(&dir.join("start-options.json")) {
        if let Some(m) = v["mode"].as_str() {
            row.mode = m.to_owned();
        }
        row.script = v["hindi_urdu_script"].as_str().map(str::to_owned);
    }
    match wb_recorder::parts::load(dir) {
        Ok(p) => {
            row.parts = u32::try_from(p.parts.len()).unwrap_or(u32::MAX);
            row.audio_ms = p.parts.iter().map(|x| x.duration_ms).sum();
        }
        Err(e) => row.error = Some(format!("parts.json could not be read: {e}")),
    }
    row.faster_machine = read_json(&dir.join(wb_queue::night::FASTER_MACHINE_FILE))
        .and_then(|v| v["reason"].as_str().map(str::to_owned));

    // A closed session has no lock to test (the recorder saves closed_at before it releases the lock), so the probe only
    // runs for folders a recording or a crash left open.
    if row.closed_at.is_none() {
        row.state = if live(dir) {
            "recording"
        } else {
            "interrupted"
        };
        return row;
    }
    let jobs = match open_jobs.get(dir) {
        Some(jobs) => Ok(jobs.clone()),
        None => jobs_from_file(dir),
    };
    match jobs {
        Ok(jobs) => {
            let (state, cursor, night, error) = state_of_jobs(&jobs);
            row.state = state;
            row.rolling_cursor_ms = cursor;
            row.night = night;
            if error.is_some() {
                row.error = error;
            }
        }
        Err(why) => row.error = Some(why),
    }
    row
}

/// Every session folder under `root`, oldest day first.
pub fn list(
    root: &Path,
    live: &dyn Fn(&Path) -> bool,
    open_jobs: &HashMap<PathBuf, Vec<JobSummary>>,
) -> Vec<SessionRow> {
    let mut rows: Vec<SessionRow> = session_dirs(root)
        .iter()
        .filter(|d| d.join(SESSION_FILE).is_file())
        .map(|d| row_of(d, live, open_jobs))
        .collect();
    rows.sort_by(|a, b| (&a.date_ist, &a.opened_at).cmp(&(&b.date_ist, &b.opened_at)));
    rows
}

/// Whether another process holds the session's lock. Unlike `wb_recorder::session::is_live` this opens the lock file
/// shared and never creates it, so the probe cannot make a Resume or a repair (which take the lock exclusively) fail for
/// more than the instant the handle is open, and cannot bring back a lock file a clean close just removed.
pub(crate) fn lock_is_held(dir: &Path) -> bool {
    let path = dir.join(wb_recorder::session::LOCK_FILE);
    let mut opts = std::fs::OpenOptions::new();
    opts.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE
        opts.share_mode(7);
    }
    // ERROR_SHARING_VIOLATION: the recorder holds the file with no sharing.
    matches!(opts.open(&path), Err(e) if e.raw_os_error() == Some(32))
}

#[tauri::command]
pub async fn list_sessions(app: AppHandle) -> Result<Vec<SessionRow>, String> {
    blocking("list_sessions", move || {
        let root = lock(&app.state::<AppState>().settings).recordings_root();
        let open = app
            .try_state::<QueueState>()
            .map(|q| q.0.open_job_summaries())
            .unwrap_or_default();
        Ok(list(&root, &lock_is_held, &open))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use wb_queue::revision::Transcript;
    use wb_queue::store::NewJob;

    fn root(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("wb-sessions-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn session_json(closed: bool, mode: &str) -> String {
        serde_json::json!({
            "version": 1, "title": "Opening talk", "hall": "hall-a", "programme_id": "p1",
            "scheduled": "2027-02-08T10:00:00+05:30", "expected_languages": ["en", "hi"],
            "language_log": [], "mode": mode, "models": [], "devices": [], "app_version": "0",
            "input": null, "backup_root": null, "opened_at": "2027-02-08T10:00:03+05:30",
            "closed_at": closed.then_some("2027-02-08T11:00:00+05:30"), "events": []
        })
        .to_string()
    }

    fn folder(dir: &Path, closed: bool, job: Option<(JobKind, JobState)>) {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(
            dir.join("session.json"),
            session_json(closed, "record_post"),
        )
        .unwrap();
        if let Some((kind, state)) = job {
            let mut t = Transcript::open(dir).unwrap();
            let id = t
                .store_mut()
                .create_job(&NewJob {
                    session: "s".into(),
                    kind,
                    models_by_lang: serde_json::json!({}),
                    languages: vec!["en".into()],
                    revision: "post-1".into(),
                    created_ms: 0,
                })
                .unwrap();
            t.store_mut().set_job_state(id, state, None, 1).unwrap();
        }
    }

    fn no_live(_: &Path) -> bool {
        false
    }

    fn rows(root: &Path) -> Vec<SessionRow> {
        list(root, &no_live, &HashMap::new())
    }

    #[test]
    fn lists_dated_and_flat_layouts() {
        let r = root("layouts");
        folder(&r.join("2027-02-08").join("hall-a__talk"), true, None);
        folder(&r.join("imported-talk"), true, None);
        let got = rows(&r);
        let names: Vec<&str> = got.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names.len(), 2);
        assert!(names.contains(&"2027-02-08/hall-a__talk") && names.contains(&"imported-talk"));
        let dated = got.iter().find(|s| s.name.contains('/')).unwrap();
        assert_eq!(
            (
                dated.date_ist.as_str(),
                dated.programme_id.as_deref(),
                dated.hall.as_deref()
            ),
            ("2027-02-08", Some("p1"), Some("hall-a"))
        );
        let _ = std::fs::remove_dir_all(&r);
    }

    /// A night job closed with "night pass not needed on this profile" (Parked) leaves the session transcribed; the
    /// listing names the night state and shows no error for it.
    #[test]
    fn a_parked_night_job_leaves_the_session_transcribed() {
        let job = |kind, state, cursor_ms| JobSummary {
            kind,
            state,
            cursor_ms,
        };
        let jobs = [
            job(JobKind::Rolling, JobState::Done, 5),
            job(JobKind::Night, JobState::Parked, 0),
        ];
        assert_eq!(
            state_of_jobs(&jobs),
            ("transcribed", Some(5), Some("parked"), None)
        );
    }

    #[test]
    fn state_follows_lock_closed_and_job_rows() {
        let r = root("states");
        let dir = |n: &str| r.join("2027-02-08").join(n);
        folder(&dir("live"), false, None);
        folder(&dir("crashed"), false, None);
        folder(&dir("plain"), true, None);
        folder(
            &dir("running"),
            true,
            Some((JobKind::Rolling, JobState::Running)),
        );
        folder(&dir("done"), true, Some((JobKind::Rolling, JobState::Done)));
        folder(
            &dir("parked"),
            true,
            Some((JobKind::Rolling, JobState::Parked)),
        );
        let live_dir = dir("live");
        let live = move |d: &Path| d == live_dir.as_path();
        let got = list(&r, &live, &HashMap::new());
        let state = |n: &str| got.iter().find(|s| s.name.ends_with(n)).unwrap().state;
        assert_eq!(state("live"), "recording");
        assert_eq!(state("crashed"), "interrupted");
        assert_eq!(state("plain"), "recorded");
        assert_eq!(state("running"), "transcribing");
        assert_eq!(state("done"), "transcribed");
        assert_eq!(state("parked"), "transcribing");
        assert!(
            got.iter()
                .find(|s| s.name.ends_with("parked"))
                .unwrap()
                .error
                .is_some()
        );
        let _ = std::fs::remove_dir_all(&r);
    }

    #[test]
    fn mode_and_script_come_from_start_options() {
        let r = root("options");
        let d = r.join("2027-02-08").join("hall-a__talk");
        folder(&d, true, None);
        std::fs::write(
            d.join("start-options.json"),
            r#"{"mode":"live_post","hindi_urdu_script":"nastaliq","expected_languages":["en","ur"]}"#,
        )
        .unwrap();
        let s = &rows(&r)[0];
        assert_eq!(
            (s.mode.as_str(), s.script.as_deref()),
            ("live_post", Some("nastaliq"))
        );
        let _ = std::fs::remove_dir_all(&r);
    }

    #[test]
    fn an_unreadable_session_json_gives_unknown_not_an_error() {
        let r = root("torn");
        let d = r.join("2027-02-08").join("hall-a__talk");
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("session.json"), b"{ \"version\": 1, \"ti").unwrap();
        let s = &rows(&r)[0];
        assert_eq!(s.state, "unknown");
        assert!(s.error.as_deref().unwrap().contains("session.json"));
        let _ = std::fs::remove_dir_all(&r);
    }

    #[test]
    fn a_faster_machine_marker_shows_its_reason() {
        let r = root("faster");
        let d = r.join("2027-02-08").join("hall-a__talk");
        folder(&d, true, None);
        std::fs::write(
            d.join("faster-machine.json"),
            wb_queue::night::faster_machine_json(
                "the night needs 27.0 h",
                Some("hinglish-q8_0"),
                1,
            ),
        )
        .unwrap();
        assert_eq!(
            rows(&r)[0].faster_machine.as_deref(),
            Some("the night needs 27.0 h")
        );
        let _ = std::fs::remove_dir_all(&r);
    }

    #[test]
    fn reading_the_listing_does_not_write_the_database() {
        let r = root("nowrite");
        let d = r.join("2027-02-08").join("hall-a__talk");
        folder(&d, true, Some((JobKind::Rolling, JobState::Done)));
        let db = d.join("transcript.db");
        let before = std::fs::read(&db).unwrap();
        assert_eq!(rows(&r)[0].state, "transcribed");
        assert_eq!(std::fs::read(&db).unwrap(), before);
        let _ = std::fs::remove_dir_all(&r);
    }

    /// A session the queue has open is answered by the queue: its file is not opened (the file here is not even a database).
    #[test]
    fn an_open_session_is_not_read_from_the_file() {
        let r = root("open");
        let d = r.join("2027-02-08").join("hall-a__talk");
        folder(&d, true, None);
        std::fs::write(
            d.join("transcript.db"),
            b"not a database at all, never opened",
        )
        .unwrap();
        assert_eq!(
            rows(&r)[0].state,
            "unknown",
            "the file alone cannot be read"
        );
        let open = HashMap::from([(
            d.clone(),
            vec![JobSummary {
                kind: JobKind::Rolling,
                state: JobState::Running,
                cursor_ms: 5,
            }],
        )]);
        let s = &list(&r, &no_live, &open)[0];
        assert_eq!((s.state, s.rolling_cursor_ms), ("transcribing", Some(5)));
        let _ = std::fs::remove_dir_all(&r);
    }

    /// The busy case: a writer holds the database, the listing answers at once with "unknown".
    #[test]
    fn a_busy_database_gives_unknown_and_the_listing_does_not_wait() {
        let r = root("busy");
        let d = r.join("2027-02-08").join("hall-a__talk");
        folder(&d, true, None);
        let writer = rusqlite_writer(&d.join("transcript.db"));
        let t = std::time::Instant::now();
        let s = rows(&r).remove(0);
        assert_eq!(s.state, "unknown");
        assert_eq!(s.error.as_deref(), Some("the transcript database is busy"));
        assert!(
            t.elapsed() < std::time::Duration::from_millis(500),
            "{:?}",
            t.elapsed()
        );
        drop(writer);
        let _ = std::fs::remove_dir_all(&r);
    }

    /// A rollback-journal database under an exclusive transaction: what a non-WAL file would give a reader.
    fn rusqlite_writer(db: &Path) -> rusqlite::Connection {
        let _ = std::fs::remove_file(db);
        let c = rusqlite::Connection::open(db).unwrap();
        c.execute_batch(
            "PRAGMA journal_mode=DELETE;
             CREATE TABLE jobs(kind TEXT, state TEXT, cursor_ms INTEGER, position INTEGER);
             BEGIN EXCLUSIVE;",
        )
        .unwrap();
        // A database with a connection open has a `-wal` file; without one the listing reads it as an immutable file.
        std::fs::write(db.with_file_name("transcript.db-wal"), b"").unwrap();
        c
    }

    #[test]
    fn the_lock_probe_sees_a_held_lock_and_leaves_resume_possible() {
        let d = root("lock-probe");
        assert!(!lock_is_held(&d), "no lock file, nothing held");
        assert!(
            !d.join(wb_recorder::session::LOCK_FILE).exists(),
            "the probe must not create the lock"
        );
        let held = wb_recorder::session::SessionLock::acquire(&d).unwrap();
        assert!(lock_is_held(&d));
        held.release();
        // A leftover lock file nobody holds (a crash): not held, and a Resume can still take it after the probe.
        std::fs::write(d.join(wb_recorder::session::LOCK_FILE), b"").unwrap();
        assert!(!lock_is_held(&d));
        assert!(wb_recorder::session::SessionLock::acquire(&d).is_ok());
        let _ = std::fs::remove_dir_all(&d);
    }
}
