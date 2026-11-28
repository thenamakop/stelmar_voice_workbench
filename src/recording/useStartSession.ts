import { useCallback, useState } from "react";
import type { CapabilityState } from "../system/useCapability";
import type { StartChoice, StartSessionDialogProps } from "../screens/StartSessionDialog";
import type { Recorder } from "./useRecorder";

/** What a programme row (or nothing, for "New Session") fills into the Start Session dialog. */
export interface StartTarget {
  title?: string;
  hall?: string;
  languages?: string[];
  programmeId?: string;
  scheduled?: string;
  /** The programme slot as the dialog shows it under the title. */
  slot?: string;
}

/**
 * The Start Session dialog's wiring, shared by the Record and Sessions screens so the two entry points cannot diverge:
 * the open state, the input device choice and what a start sends to the recorder. The screen renders the dialog with
 * `key={serial}`, so each opening starts from its own row's title, hall and languages (the dialog reads them once).
 */
export function useStartSession(recorder: Recorder, capability: CapabilityState, onStarted?: () => void) {
  const { inputs, settings, busy } = recorder;
  const [target, setTarget] = useState<StartTarget | null>(null);
  const [serial, setSerial] = useState(0);

  // The operator's choice, else the last device used, else the first input (the default).
  const [chosenDevice, setDeviceId] = useState("");
  const deviceId = inputs.some((d) => d.id === chosenDevice)
    ? chosenDevice
    : ((inputs.find((d) => d.id === settings?.last_device_id) ?? inputs[0])?.id ?? "");

  const open = useCallback((t: StartTarget = {}) => {
    setSerial((n) => n + 1);
    setTarget(t);
  }, []);
  const close = useCallback(() => setTarget(null), []);

  const onStart = (choice: StartChoice) => {
    void recorder
      .start({
        title: choice.title,
        hall: choice.hall || null,
        programme_id: target?.programmeId ?? null,
        scheduled: target?.scheduled ?? null,
        device_id: deviceId || null,
        expected_languages: choice.expected_languages,
        mode: choice.mode,
        hindi_urdu_script: choice.hindi_urdu_script,
      })
      .then((ok) => {
        if (ok) {
          setTarget(null);
          onStarted?.();
        }
      });
  };

  const dialogProps: StartSessionDialogProps = {
    open: target !== null,
    onClose: close,
    inputs,
    deviceId,
    onDevice: setDeviceId,
    busy,
    checkRunning: capability.running,
    profileKey: capability.view?.capability?.created_at ?? "none",
    initialTitle: target?.title,
    initialHall: target?.hall,
    initialLanguages: target?.languages,
    slot: target?.slot,
    onStart,
  };
  return { open, isOpen: target !== null, serial, deviceId, setDeviceId, dialogProps };
}
