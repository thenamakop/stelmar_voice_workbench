// The saved capability profile and the system check, shared by the System screen, the Start Session
// dialog and the top bar. The profile is read from the app (capability.json); the check runs in the app
// process and reports progress as events.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  cancelSystemCheck,
  getCapability,
  listEngines,
  runSystemCheck,
  setOverride as setOverrideCmd,
} from "../ipc";
import type { AppEvent, CapabilityView, CheckProgress, OverrideKind } from "../ipc";
import type { Notify } from "../recording/useRecorder";

export interface CapabilityState {
  view: CapabilityView | null;
  running: boolean;
  progress: CheckProgress | null;
  run: (full: boolean) => Promise<void>;
  cancel: () => Promise<void>;
  setOverride: (kind: OverrideKind, enabled: boolean, confirmed: boolean) => Promise<boolean>;
  refresh: () => Promise<void>;
}

/** How often, and how many times at most, the hook asks whether the engines have been probed. */
const PROBE_POLL_MS = 1000;
const PROBE_TRIES = 180;

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function useCapability(
  subscribeCheck: (listener: (event: AppEvent) => void) => () => void,
  notify: Notify,
): CapabilityState {
  const [view, setView] = useState<CapabilityView | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<CheckProgress | null>(null);
  const notifyRef = useRef(notify);
  useEffect(() => {
    notifyRef.current = notify;
  }, [notify]);

  const refresh = useCallback(async () => {
    try {
      const v = await getCapability();
      setView(v);
      setRunning(v.running);
    } catch (err) {
      notifyRef.current({
        tone: "danger",
        title: "Could not read the system check profile",
        message: message(err),
      });
    }
  }, []);

  useEffect(() => {
    let off = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The app compares the saved profile with this computer only once the speech engines have been probed
    // (the fingerprint needs them); before that it shows the profile as it is, with no changes. So when the
    // engines were still being probed at the first read, read again as soon as they are done.
    const probing = async () => {
      try {
        return !(await listEngines()).engines_done;
      } catch {
        return false; // the profile does not depend on the registry
      }
    };
    const load = async () => {
      // Asked first: "done" here means the read below already has the comparison.
      let waiting = await probing();
      try {
        const v = await getCapability();
        if (off) return;
        setView(v);
        setRunning(v.running);
      } catch (err) {
        if (!off)
          notifyRef.current({
            tone: "danger",
            title: "Could not read the system check profile",
            message: message(err),
          });
        return;
      }
      for (let tries = 0; waiting && tries < PROBE_TRIES; tries++) {
        await new Promise<void>((resolve) => {
          timer = setTimeout(resolve, PROBE_POLL_MS);
        });
        if (off) return;
        waiting = await probing();
        if (!waiting && !off) await refresh();
      }
    };
    void load();
    return () => {
      off = true;
      if (timer) clearTimeout(timer);
    };
  }, [refresh]);

  useEffect(
    () =>
      subscribeCheck((e) => {
        if (e.kind === "check_progress") {
          setRunning(true);
          setProgress(e.progress);
        } else if (e.kind === "check_done") {
          setRunning(false);
          setProgress(null);
          void refresh();
          notifyRef.current({
            tone: "success",
            title: "System check finished",
            message: "The profile is saved and used for the next recording.",
          });
        } else if (e.kind === "check_failed") {
          setRunning(false);
          setProgress(null);
          void refresh();
          notifyRef.current({ tone: "danger", title: "The system check did not finish", message: e.message });
        }
      }),
    [subscribeCheck, refresh],
  );

  const run = useCallback(async (full: boolean) => {
    try {
      setRunning(true);
      setProgress({ phase: "Starting", detail: "", elapsed_s: 0, cells_done: 0 });
      await runSystemCheck(full);
    } catch (err) {
      setRunning(false);
      setProgress(null);
      notifyRef.current({ tone: "danger", title: "Could not start the system check", message: message(err) });
    }
  }, []);

  const cancel = useCallback(async () => {
    try {
      await cancelSystemCheck();
    } catch (err) {
      notifyRef.current({
        tone: "danger",
        title: "Could not cancel the system check",
        message: message(err),
      });
    }
  }, []);

  const setOverride = useCallback(async (kind: OverrideKind, enabled: boolean, confirmed: boolean) => {
    try {
      setView(await setOverrideCmd(kind, enabled, confirmed));
      return true;
    } catch (err) {
      notifyRef.current({ tone: "danger", title: "Could not change the override", message: message(err) });
      return false;
    }
  }, []);

  return { view, running, progress, run, cancel, setOverride, refresh };
}
