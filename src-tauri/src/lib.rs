//! STELMAR Voice Workbench app process.
//!
//! Phase 1: audio capture and crash-safe recording (crates/wb-recorder) behind Tauri commands
//! and channel events, crash recovery at start-up, and a display guard that recovers from
//! WebView2 process failures without touching the recording.

mod boundary;
mod capability;
mod display;
mod engines;
#[cfg(feature = "gate-hooks")]
mod gate;
mod machine;
mod queue;
// `start_session` here is replaced by `syscheck::start_recording` (the command layer that cancels a running
// system check first); this file stays byte-identical to the Phase 1 gate build, so its old command is unused.
mod backup;
#[allow(dead_code)]
mod recording;
mod sessions;
mod settings;
mod state;
mod syscheck;
#[cfg(windows)]
mod win;

use std::fs::OpenOptions;
use std::sync::Mutex;

use tauri::{Manager, RunEvent, WindowEvent};

use crate::state::AppState;

/// Worker threads of the async runtime, from the affinity mask (logged at start).
static RUNTIME_WORKERS: std::sync::OnceLock<usize> = std::sync::OnceLock::new();

/// Errors that stop the app from starting.
#[derive(Debug, thiserror::Error)]
pub enum RunError {
    #[error("Tauri runtime error: {0}")]
    Tauri(#[from] tauri::Error),
}

fn init_logging(app: &tauri::App) {
    let Ok(dir) = app.path().app_log_dir() else {
        return;
    };
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let Ok(file) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("app.log"))
    else {
        return;
    };
    let _ = tracing_subscriber::fmt()
        .with_writer(Mutex::new(file))
        .with_ansi(false)
        .with_thread_names(true)
        .with_target(false)
        .try_init();
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    init_logging(app);
    boundary::install_panic_hook();
    tracing::info!(
        version = recording::APP_VERSION,
        pid = std::process::id(),
        gate_hooks = cfg!(feature = "gate-hooks"),
        "app started"
    );
    // Emulation (wb-emulate) is a development aid: only development and gate builds read it.
    #[cfg(any(debug_assertions, feature = "gate-hooks"))]
    tracing::info!(
        emulated = std::env::var("WB_EMULATE").unwrap_or_default(),
        "emulation profile"
    );
    let machine = machine::get();
    tracing::info!(
        runtime_workers = RUNTIME_WORKERS.get().copied().unwrap_or(0),
        logical_processors = machine.logical_processors,
        physical_cores = machine.physical_cores,
        std_available_parallelism = machine.std_available_parallelism,
        total_ram_bytes = machine.total_ram_bytes,
        available_ram_bytes = machine.available_ram_bytes,
        job_memory_limit_bytes = machine.job_memory_limit_bytes.unwrap_or(0),
        "machine view (from the affinity mask and the job limit, not from the host)"
    );
    let data_dir = app.path().app_data_dir()?;
    #[cfg(feature = "gate-hooks")]
    let data_dir = gate::data_dir_override().unwrap_or(data_dir);
    let settings = settings::load(&data_dir, app.path().document_dir().ok());
    let (state, events_rx) = AppState::new(data_dir, settings);
    // The queue's tap in the forwarder never blocks it (`queue::feed`); the receiver only prompts the queue to
    // re-read `parts.json`.
    let (feed, parts_rx) = queue::feed::Feed::new();
    let feed = std::sync::Arc::new(feed);
    state::spawn_forwarder(
        events_rx,
        state.snapshot.clone(),
        state.subscribers.clone(),
        Some(feed.clone()),
    );
    app.manage(state);
    app.manage(engines::Registry::default());
    app.manage(syscheck::CheckState::default());
    #[cfg(feature = "gate-hooks")]
    gate::apply_overrides(app.handle());

    engines::start(app.handle());
    queue::init(app.handle(), feed, parts_rx);
    #[cfg(feature = "gate-hooks")]
    queue::gate_hooks::start_day_plan(app.handle());

    let handle = app.handle().clone();
    std::thread::Builder::new()
        .name("wb-recovery-scan".into())
        .spawn(move || recording::scan_for_recovery(&handle))?;

    for window in app.webview_windows().values() {
        display::guard(window);
    }
    #[cfg(feature = "gate-hooks")]
    gate::start(app.handle());
    Ok(())
}

/// Starts the app and blocks until it exits.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() -> Result<(), RunError> {
    if let Some(workers) = machine::install_runtime() {
        let _ = RUNTIME_WORKERS.set(workers);
    }
    let app = tauri::Builder::default()
        .setup(setup)
        .on_window_event(|window, event| {
            // Closing the window mid-session would end the recording: ask for Stop first.
            if let WindowEvent::CloseRequested { api, .. } = event
                && recording::is_recording(window.app_handle())
            {
                api.prevent_close();
                tracing::warn!("window close refused while recording");
                window
                    .app_handle()
                    .state::<AppState>()
                    .broadcast(serde_json::json!({ "kind": "close_blocked" }));
            }
        })
        .invoke_handler(tauri::generate_handler![
            capability::has_capability_profile,
            recording::list_inputs,
            recording::get_settings,
            recording::save_settings,
            syscheck::start_recording,
            recording::pause,
            recording::resume,
            recording::stop_session,
            recording::subscribe_events,
            recording::recorder_snapshot,
            recording::recovery_list,
            syscheck::recover_and_queue,
            engines::list_engines,
            engines::recheck_registry,
            syscheck::get_capability,
            syscheck::run_system_check,
            syscheck::cancel_system_check,
            syscheck::set_override,
            syscheck::session_plan,
            queue::queue_snapshot,
            queue::queue_pause,
            queue::queue_resume,
            queue::queue_move_up,
            queue::queue_change_model,
            queue::set_language_lock,
            queue::import_session,
            queue::session_transcript,
            backup::backup_check,
            sessions::list_sessions,
        ])
        .build(tauri::generate_context!())?;
    app.run(|_handle, event| {
        if let RunEvent::Exit = event {
            tracing::info!("app exiting");
        }
    });
    Ok(())
}

#[cfg(test)]
mod acl_tests {
    /// Every command in the handler list must be in the ACL list of `build.rs` and granted by the capability file:
    /// Tauri refuses any other command at run time, and the mock bridge of the UI tests cannot show that (Phase 6a:
    /// `list_sessions` and `backup_check` were registered and never granted).
    #[test]
    fn every_registered_command_is_in_the_acl_list_and_granted() {
        use std::collections::BTreeSet;
        let lib = include_str!("lib.rs");
        let handler = lib
            .split("generate_handler![")
            .nth(1)
            .and_then(|s| s.split(']').next())
            .unwrap_or_default();
        let registered: BTreeSet<String> = handler
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(|l| {
                l.trim_end_matches(',')
                    .rsplit("::")
                    .next()
                    .unwrap_or_default()
                    .to_owned()
            })
            .collect();
        let build = include_str!("../build.rs");
        let commands: BTreeSet<String> = build
            .split("COMMANDS: &[&str] = &[")
            .nth(1)
            .and_then(|s| s.split("];").next())
            .unwrap_or_default()
            .split('"')
            .skip(1)
            .step_by(2)
            .map(str::to_owned)
            .collect();
        let capability = include_str!("../capabilities/default.json");
        let granted: BTreeSet<String> = capability
            .split('"')
            .filter_map(|t| t.strip_prefix("allow-"))
            .map(|t| t.replace('-', "_"))
            .collect();
        assert!(registered.len() > 25, "{registered:?}");
        assert_eq!(
            registered, commands,
            "handler list and COMMANDS in build.rs"
        );
        assert_eq!(
            registered, granted,
            "handler list and capabilities/default.json"
        );
    }
}
