//! Where the session folders are under the recordings root. The recorder writes `<root>\<YYYY-MM-DD>\<folder>`
//! (`wb_recorder::session::create_session_dir`); an imported session is copied to `<root>\<folder>`
//! (`import_session`). Everything that looks for sessions uses this one walk, so no code assumes one layout
//! (the start-up resume walked one level and never found a recorded session, Phase 6a).

use std::path::{Path, PathBuf};

const SESSION_FILE: &str = "session.json";
const DB_FILE: &str = "transcript.db";

/// `2027-02-08`: a date folder the recorder made, the same test as `wb_recorder::recovery::scan`.
fn is_date_folder(name: &str) -> bool {
    let b = name.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b.iter()
            .enumerate()
            .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

/// The key of a session in the queue, the IPC and the UI: `2027-02-08/hall-a__talk` for a recorded session, the folder
/// name alone for an imported one. The folder name alone is not unique (the recorder numbers repeats within one day
/// only), the date folder above it is what tells two days apart. `src/queue/view.ts` `sessionName` has the same rule.
pub fn session_key(dir: &Path) -> String {
    let name = |p: &Path| p.file_name().and_then(|n| n.to_str()).map(str::to_owned);
    let Some(folder) = name(dir) else {
        return "session".to_owned();
    };
    match dir.parent().and_then(name) {
        Some(day) if is_date_folder(&day) => format!("{day}/{folder}"),
        _ => folder,
    }
}

/// A folder is a session when it holds `session.json` or `transcript.db`.
fn is_session(dir: &Path) -> bool {
    dir.join(SESSION_FILE).is_file() || dir.join(DB_FILE).is_file()
}

/// Every session folder under `root`, in path order: `<root>\<date>\<folder>` and `<root>\<folder>`. A folder that is
/// not a session and not a date folder is ignored (its children are never searched). An unreadable folder is skipped.
pub fn session_dirs(root: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let Ok(children) = std::fs::read_dir(root) else {
        return found;
    };
    for child in children.flatten() {
        let path = child.path();
        if !path.is_dir() {
            continue;
        }
        if is_session(&path) {
            found.push(path);
        } else if child.file_name().to_str().is_some_and(is_date_folder) {
            let Ok(sessions) = std::fs::read_dir(&path) else {
                continue;
            };
            found.extend(
                sessions
                    .flatten()
                    .map(|s| s.path())
                    .filter(|p| p.is_dir() && is_session(p)),
            );
        }
    }
    found.sort();
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::temp;

    fn session(dir: &Path, file: &str) {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(dir.join(file), b"{}").unwrap();
    }

    #[test]
    fn the_walk_finds_both_layouts_and_ignores_folders_without_session_files() {
        let root = temp("layout");
        session(
            &root.join("2027-02-08").join("hall-a__talk"),
            "session.json",
        );
        session(
            &root.join("2027-02-09").join("hall-a__talk"),
            "transcript.db",
        );
        session(&root.join("imported-talk"), "session.json");
        std::fs::create_dir_all(root.join("2027-02-08").join("empty-folder")).unwrap();
        std::fs::create_dir_all(root.join("notes").join("deeper")).unwrap();
        session(&root.join("notes").join("deeper"), "session.json");
        std::fs::write(root.join("stray.txt"), b"x").unwrap();
        let found: Vec<String> = session_dirs(&root)
            .iter()
            .map(|p| {
                p.strip_prefix(&root)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/")
            })
            .collect();
        assert_eq!(
            found,
            [
                "2027-02-08/hall-a__talk",
                "2027-02-09/hall-a__talk",
                "imported-talk"
            ]
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Phase 6a: two days with the same hall and title (or an unscheduled session with no hall) gave one key, and the
    /// queue skipped the second as "already open".
    #[test]
    fn two_days_with_the_same_folder_name_get_different_keys() {
        let a = session_key(Path::new("D:/rec/2027-02-08/unscheduled-session"));
        let b = session_key(Path::new("D:/rec/2027-02-09/unscheduled-session"));
        assert_eq!(a, "2027-02-08/unscheduled-session");
        assert_ne!(a, b);
    }

    #[test]
    fn an_imported_session_is_keyed_by_its_folder_name() {
        assert_eq!(
            session_key(Path::new("D:/rec/imported-talk")),
            "imported-talk"
        );
        assert_eq!(
            session_key(Path::new("D:\\rec\\2027-02-08\\talk\\")),
            "2027-02-08/talk"
        );
        // A date-shaped folder with no date parent is a flat import.
        assert_eq!(session_key(Path::new("D:/rec/2027-02-08")), "2027-02-08");
    }

    #[test]
    fn a_missing_root_has_no_sessions() {
        assert!(session_dirs(&std::env::temp_dir().join("wb-queue-no-such-root")).is_empty());
    }
}
