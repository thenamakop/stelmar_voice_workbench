// Entry point for the Playwright build only (vite build --mode e2e, input e2e/index.html).
// It mocks the Tauri bridge with mockIPC before the app starts. Query string:
// ?profile=present (capability.json exists) or anything else (first launch);
// &state=idle|recording|input_lost|recovery (the recorder's state, src/test/mockBridge.ts);
// &capability=<fixture name from crates/wb-capability/fixtures, for example tier-c-low> (a saved profile);
// &fingerprint=changed (the saved profile no longer matches this machine);
// &partial=<fixture name> (a partial check kept apart from the complete profile);
// &check=running (a system check is running right now);
// &queue=busy|paused|unavailable (the post-processing queue; default: empty);
// &sessions=mixed|error (what list_sessions finds; default: an empty recordings folder);
// &backup=diff|stopped|unset|missing (what backup_check answers; default: every file matches);
// &engines=none (every speech engine renamed away: list_engines finds none);
// &probing=1 (the engines are still being probed until the test calls window.finishProbing());
// &pair=1 (the profile's Hinglish model also has a pair cell, a detector in front of it).
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { BACKUP_DIFF, BACKUP_MATCH, BACKUP_STOPPED, MIXED_SESSIONS, bridge } from "./mockBridge";
import type { MockQueue, MockState } from "./mockBridge";

const params = new URLSearchParams(window.location.search);
const probing = params.get("probing") === "1" ? { done: false } : undefined;
if (probing) Object.assign(window, { finishProbing: () => (probing.done = true) });
mockWindows("main");
mockIPC(
  bridge({
    profile: params.get("profile") === "present",
    state: (params.get("state") ?? "idle") as MockState,
    capability: params.get("capability") ?? undefined,
    checkRunning: params.get("check") === "running",
    partialCapability: params.get("partial") ?? undefined,
    fingerprintChange: params.get("fingerprint") === "changed" ? ["the graphics driver changed"] : undefined,
    queue: (params.get("queue") ?? "none") as MockQueue,
    engines: params.get("engines") === "none" ? "none" : "present",
    probing,
    pair: params.get("pair") === "1",
    sessions:
      params.get("sessions") === "mixed"
        ? MIXED_SESSIONS
        : params.get("sessions") === "error"
          ? new Error("the recordings folder could not be opened")
          : [],
    backup:
      {
        diff: BACKUP_DIFF,
        stopped: BACKUP_STOPPED,
        unset: {
          ...BACKUP_MATCH,
          backup_root: null,
          state: "not_set" as const,
          all_match: false,
          sessions: [],
        },
        missing: { ...BACKUP_MATCH, state: "drive_missing" as const, all_match: false, sessions: [] },
      }[params.get("backup") ?? ""] ?? BACKUP_MATCH,
  }),
);

await import("../main");
