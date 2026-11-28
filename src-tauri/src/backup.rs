//! `backup_check`: compares the recordings folder with the backup folder file by file, by SHA-256 (Phase 6a).
//!
//! The mirror writes each session to the same relative path under the backup root (`wb_recorder::controller::backup_dir_for`),
//! so the check pairs the two trees by that path. It only reads. It never runs while a recording is open and stops by
//! itself, between two files, when one starts: the recording comes first (AGENTS.md rule 2).

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;

use serde::Serialize;
use tauri::{AppHandle, Manager as _};
use wb_queue::layout::{session_dirs, session_key};
use wb_recorder::session::session_files;
use wb_recorder::util::{now_ist, rel_slash, rfc3339, sha256_file};

use crate::boundary::blocking;
use crate::sessions::lock_is_held;
use crate::state::{AppState, lock};

pub const STOPPED_BY_RECORDING: &str = "stopped: a recording started";

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum BackupState {
    NotSet,
    DriveMissing,
    Checked,
    Stopped,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Difference {
    pub file: String,
    /// "missing_in_backup" | "differs" | "extra_in_backup"
    pub kind: &'static str,
    pub primary_sha256: Option<String>,
    pub backup_sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SessionCheck {
    pub name: String,
    pub files_checked: u32,
    /// Why the session was left out (for example "recording now").
    pub skipped: Option<String>,
    pub differences: Vec<Difference>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct BackupCheck {
    pub primary_root: String,
    pub backup_root: Option<String>,
    pub state: BackupState,
    pub stopped: Option<String>,
    pub checked_at: String,
    pub sessions: Vec<SessionCheck>,
    pub all_match: bool,
    pub files_checked: u32,
    pub bytes_hashed: u64,
}

/// Files the post-processing queue writes after the recording (the mirror's last copy is older than these), so they are
/// not part of what the backup holds: the transcript database and its WAL files, the revision files, the marker.
fn is_queue_file(rel: &str) -> bool {
    let name = rel.rsplit('/').next().unwrap_or(rel);
    name.starts_with("transcript.db")
        || name.ends_with(".jsonl")
        || name == wb_queue::night::FASTER_MACHINE_FILE
}

fn recording_files(dir: &Path) -> BTreeSet<String> {
    session_files(dir)
        .unwrap_or_default()
        .iter()
        .filter_map(|p| rel_slash(dir, p))
        .filter(|rel| !is_queue_file(rel))
        .collect()
}

/// Compares the two trees. `recording` is read before every file; once it is true the check ends with
/// [`BackupState::Stopped`] and never claims a match. `live` says whether a session folder is being recorded.
pub fn check(
    root: &Path,
    backup_root: Option<&Path>,
    recording: &dyn Fn() -> bool,
    live: &dyn Fn(&Path) -> bool,
) -> BackupCheck {
    let mut out = BackupCheck {
        primary_root: root.display().to_string(),
        backup_root: backup_root.map(|b| b.display().to_string()),
        state: BackupState::Checked,
        stopped: None,
        checked_at: rfc3339(now_ist()),
        sessions: Vec::new(),
        all_match: false,
        files_checked: 0,
        bytes_hashed: 0,
    };
    let Some(backup_root) = backup_root else {
        out.state = BackupState::NotSet;
        return out;
    };
    if !backup_root.is_dir() {
        out.state = BackupState::DriveMissing;
        return out;
    }

    for dir in session_dirs(root) {
        let mut s = SessionCheck {
            name: session_key(&dir),
            files_checked: 0,
            skipped: None,
            differences: Vec::new(),
        };
        let Ok(rel_dir) = dir.strip_prefix(root) else {
            continue;
        };
        if live(&dir) {
            s.skipped = Some("recording now".into());
            out.sessions.push(s);
            continue;
        }
        let backup_dir: PathBuf = backup_root.join(rel_dir);
        let primary = recording_files(&dir);
        let backup = if backup_dir.is_dir() {
            recording_files(&backup_dir)
        } else {
            BTreeSet::new()
        };
        for rel in &primary {
            if recording() {
                out.state = BackupState::Stopped;
                out.stopped = Some(STOPPED_BY_RECORDING.into());
                out.sessions.push(s);
                return out;
            }
            let p = dir.join(rel);
            let b = backup_dir.join(rel);
            s.files_checked += 1;
            out.files_checked += 1;
            if !backup.contains(rel) {
                s.differences.push(Difference {
                    file: rel.clone(),
                    kind: "missing_in_backup",
                    primary_sha256: sha256_file(&p).ok(),
                    backup_sha256: None,
                });
                continue;
            }
            out.bytes_hashed += std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
            match (sha256_file(&p), sha256_file(&b)) {
                (Ok(x), Ok(y)) if x == y => {}
                (x, y) => s.differences.push(Difference {
                    file: rel.clone(),
                    kind: "differs",
                    primary_sha256: x.ok(),
                    backup_sha256: y.ok(),
                }),
            }
        }
        for rel in backup.difference(&primary) {
            s.differences.push(Difference {
                file: rel.clone(),
                kind: "extra_in_backup",
                primary_sha256: None,
                backup_sha256: sha256_file(&backup_dir.join(rel)).ok(),
            });
        }
        out.sessions.push(s);
    }
    out.all_match = out.sessions.iter().all(|s| s.differences.is_empty());
    out
}

#[tauri::command]
pub async fn backup_check(app: AppHandle) -> Result<BackupCheck, String> {
    blocking("backup_check", move || {
        let state = app.state::<AppState>();
        if state.recording.load(Ordering::Acquire) {
            return Err("A session is recording. Check the backup after it stops.".to_string());
        }
        let (root, backup) = {
            let s = lock(&state.settings);
            (s.recordings_root(), s.backup_root())
        };
        let recording = || state.recording.load(Ordering::Acquire);
        Ok(check(&root, backup.as_deref(), &recording, &lock_is_held))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    fn root(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("wb-backup-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn write(dir: &Path, rel: &str, bytes: &[u8]) {
        let p = dir.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, bytes).unwrap();
    }

    /// A recordings folder with one dated session of three files, and an identical backup.
    fn pair(name: &str) -> (PathBuf, PathBuf) {
        let base = root(name);
        let (r, b) = (base.join("rec"), base.join("bak"));
        for t in [&r, &b] {
            write(t, "2027-02-08/hall-a__talk/session.json", b"{}");
            write(t, "2027-02-08/hall-a__talk/part-001.wav", b"RIFF-one");
            write(t, "2027-02-08/hall-a__talk/part-002.wav", b"RIFF-two");
        }
        (r, b)
    }

    fn never() -> bool {
        false
    }
    fn not_live(_: &Path) -> bool {
        false
    }

    #[test]
    fn identical_trees_match_and_queue_files_are_not_compared() {
        let (r, b) = pair("same");
        write(&r, "2027-02-08/hall-a__talk/transcript.db", b"only here");
        write(&r, "2027-02-08/hall-a__talk/post-1.jsonl", b"{}");
        let c = check(&r, Some(&b), &never, &not_live);
        assert_eq!(c.state, BackupState::Checked);
        assert!(c.all_match);
        assert_eq!(c.files_checked, 3);
        assert!(c.bytes_hashed > 0);
    }

    #[test]
    fn one_changed_byte_is_reported_as_differs() {
        let (r, b) = pair("diff");
        write(&b, "2027-02-08/hall-a__talk/part-002.wav", b"RIFF-twp");
        let c = check(&r, Some(&b), &never, &not_live);
        assert!(!c.all_match);
        let d = &c.sessions[0].differences;
        assert_eq!(d.len(), 1);
        assert_eq!((d[0].file.as_str(), d[0].kind), ("part-002.wav", "differs"));
        assert_ne!(d[0].primary_sha256, d[0].backup_sha256);
    }

    #[test]
    fn a_missing_file_and_an_extra_file_are_reported() {
        let (r, b) = pair("missing");
        std::fs::remove_file(b.join("2027-02-08/hall-a__talk/part-001.wav")).unwrap();
        write(&b, "2027-02-08/hall-a__talk/part-009.wav", b"stray");
        let c = check(&r, Some(&b), &never, &not_live);
        let kinds: Vec<_> = c.sessions[0]
            .differences
            .iter()
            .map(|d| (d.file.as_str(), d.kind))
            .collect();
        assert!(kinds.contains(&("part-001.wav", "missing_in_backup")));
        assert!(kinds.contains(&("part-009.wav", "extra_in_backup")));
        assert!(!c.all_match);
    }

    #[test]
    fn a_session_with_no_backup_folder_at_all_is_all_missing() {
        let (r, b) = pair("nofolder");
        std::fs::remove_dir_all(b.join("2027-02-08")).unwrap();
        let c = check(&r, Some(&b), &never, &not_live);
        assert_eq!(c.sessions[0].differences.len(), 3);
    }

    #[test]
    fn a_live_session_is_skipped_and_named() {
        let (r, b) = pair("live");
        let live = |d: &Path| d.ends_with("hall-a__talk");
        let c = check(&r, Some(&b), &never, &live);
        assert_eq!(c.sessions[0].skipped.as_deref(), Some("recording now"));
        assert_eq!(c.files_checked, 0);
    }

    #[test]
    fn no_backup_folder_set_and_a_missing_drive_are_states_not_errors() {
        let (r, b) = pair("states");
        assert_eq!(
            check(&r, None, &never, &not_live).state,
            BackupState::NotSet
        );
        std::fs::remove_dir_all(&b).unwrap();
        let c = check(&r, Some(&b), &never, &not_live);
        assert_eq!(c.state, BackupState::DriveMissing);
        assert!(!c.all_match);
    }

    #[test]
    fn a_recording_starting_mid_check_stops_it_between_files() {
        let (r, b) = pair("stop");
        let seen = Cell::new(0);
        // The flag turns on after the first file has been looked at.
        let recording = || {
            seen.set(seen.get() + 1);
            seen.get() > 1
        };
        let c = check(&r, Some(&b), &recording, &not_live);
        assert_eq!(c.state, BackupState::Stopped);
        assert_eq!(c.stopped.as_deref(), Some("stopped: a recording started"));
        assert_eq!(c.files_checked, 1);
        assert!(!c.all_match, "a stopped check never claims a match");
    }
}
