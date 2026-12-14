// What the System screen and the Start Session dialog say, from a capability profile. Pure functions
// (tested in view.test.ts). All speeds are real-time factors; the screen shows them as "0.73×".
import type {
  CapGpu,
  CapLang,
  CapMeasurement,
  Capability,
  DeviceConfig,
  OverrideKind,
  SavedCheck,
  SessionPlan,
} from "../ipc";

/** Shown wherever transcription falls behind the recording (owner, 13 Nov 2026). */
export const LAG_TEXT = "transcripts may take hours on this computer; the recording is not affected";

export const LANG_NAME: Record<CapLang, string> = { en: "English", hi: "Hindi", ur: "Urdu" };

export function sameConfig(a: DeviceConfig, b: DeviceConfig): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "gpu" && b.kind === "gpu") return a.index === b.index;
  if (a.kind === "hybrid" && b.kind === "hybrid") return a.gpu === b.gpu;
  return true;
}

export function gib(bytes: number): string {
  const v = bytes / 2 ** 30;
  return `${v >= 10 ? Math.round(v) : v.toFixed(1)} GiB`;
}

export function times(rtf: number): string {
  return `${rtf.toFixed(2)}×`;
}

/** Minutes as "about 7 min" or "about 1 h 7 min". */
export function aboutMinutes(min: number): string {
  const m = Math.max(1, Math.round(min));
  if (m < 60) return `about ${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r === 0 ? `about ${h} h` : `about ${h} h ${r} min`;
}

export function checkTime(seconds: number): string {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
}

function gpuOf(cap: Capability, index: number): CapGpu | undefined {
  return cap.hardware.gpus.find((g) => g.index === index);
}

/** "cpu 3", "uhd graphics", "cpu 1 + uhd graphics": the device configuration of a row. */
export function configLabel(cap: Capability, m: Pick<CapMeasurement, "config" | "threads">): string {
  const gpu = (i: number) =>
    (gpuOf(cap, i)?.name ?? `gpu ${i}`)
      .replace(/\(R\)|\(TM\)/g, "")
      .trim()
      .toLowerCase();
  switch (m.config.kind) {
    case "cpu":
      return `cpu ${m.threads}`;
    case "gpu":
      return gpu(m.config.index);
    case "hybrid":
      return `cpu ${m.threads} + ${gpu(m.config.gpu)}`;
  }
}

export interface SpeedRow {
  model: string;
  role: string;
  devices: string;
  speed: string;
  memory: string;
  result: { label: string; tone: "success" | "warning" | "info" | "neutral" } | null;
}

function roleText(m: CapMeasurement, chosenHinglish: boolean): string {
  const lang = LANG_NAME[m.lang];
  // A Hindi-only session loads the model alone: the detector belongs to English + Hindi only.
  if (chosenHinglish) {
    const front = m.detector ? ` (detector ${m.detector})` : "";
    return `Rolling, English + Hindi${front} and Hindi only`;
  }
  if (m.detector) return `Rolling, ${lang} (detector ${m.detector})`;
  if (m.live_standin) return `Live test, ${lang}`;
  return `${m.mode === "near_live" ? "Near-live" : "Rolling"}, ${lang}`;
}

/** Whether every processor cell of the model keeps up (profile.rs models_measured_on_processor). */
function keepsUpOnProcessor(cap: Capability, model: string): boolean {
  const cells = cap.measurements.filter(
    (m) => m.model === model && m.config.kind === "cpu" && m.mode === "rolling" && !m.detector,
  );
  return cells.length > 0 && cells.every((m) => m.rtf > 0 && m.rtf <= 1);
}

/** The one model whose Hindi processor cells keep up, or null when none or several do. */
function onlyHindiOnProcessor(cap: Capability): string | null {
  const slowest = new Map<string, number>();
  for (const m of cap.measurements) {
    if (m.config.kind === "cpu" && m.lang === "hi" && m.mode === "rolling" && !m.detector) {
      slowest.set(m.model, Math.max(slowest.get(m.model) ?? 0, m.rtf));
    }
  }
  const [first, second] = [...slowest].filter(([, rtf]) => rtf > 0 && rtf <= 1);
  return first && !second ? first[0] : null;
}

/** The engine's RAM and, apart, its graphics memory (an integrated adapter takes it out of the same RAM). */
function memoryText(cap: Capability, m: CapMeasurement): string {
  // Spaces that do not break, so that a narrow cell wraps only after the dot, never inside a value.
  const oneLine = (text: string) => text.replace(/ /g, "\u00a0");
  const ram = oneLine(`${gib(m.peak_commit_bytes)} RAM`);
  if (!m.gpu_local_bytes) return ram;
  const shared = m.config.kind === "gpu" && gpuOf(cap, m.config.index)?.kind === "integrated";
  return `${ram}\u00a0· ${oneLine(`${gib(m.gpu_local_bytes)} ${shared ? "shared graphics" : "card"}`)}`;
}

/** Said under the table when it has pair rows (the system check adds the two cells; see check.rs). */
export function pairNote(cap: Capability): string | null {
  return cap.measurements.some((m) => m.detector)
    ? "A row with a detector adds the two models' memory, measured separately: they were not measured loaded together."
    : null;
}

/** The Speed test table: one row per measurement, with what the rules decided for it. */
export function speedRows(cap: Capability): SpeedRow[] {
  const d = cap.decision;
  const chosen = d.config?.config;
  const bars = d.bars;
  const onlyHindi = onlyHindiOnProcessor(cap);
  return cap.measurements.map((m) => {
    const lang = d.languages[m.lang];
    const onChosen =
      chosen &&
      (sameConfig(chosen, m.config) ||
        (chosen.kind === "hybrid" && m.config.kind === "gpu" && m.config.index === chosen.gpu));
    // Where the check chose a Hinglish model, English + Hindi and Hindi-only sessions run on it, not on the
    // ranked Hindi pick (session.rs is_hinglish_session). The judged cell is the Hindi rolling one.
    const h = d.hinglish;
    const hindiOnHinglish = h.ok && !!onChosen && m.lang === "hi" && m.mode === "rolling" && !m.live_standin;
    const chosenHinglish =
      hindiOnHinglish && m.model === h.model && (m.detector ?? null) === (h.detector ?? null);
    // A graphics-only setup that gives up on its graphics engine moves jobs to the processor (executor.rs
    // cpu_fallback): where the Hinglish model is too slow there, Hindi runs on the best-ranked model that
    // keeps up on the processor, which need not be the graphics pick.
    // shortcut: the profile has no manifest ranks, so a row is labelled only when one model keeps up and
    // there is nothing to rank; name the backend's pick once the profile carries the order.
    const fallback =
      h.ok &&
      !!h.model &&
      chosen?.kind === "gpu" &&
      !keepsUpOnProcessor(cap, h.model) &&
      m.config.kind === "cpu" &&
      m.lang === "hi" &&
      m.mode === "rolling" &&
      !m.live_standin &&
      !m.detector &&
      m.model === onlyHindi;
    let result: SpeedRow["result"] = null;
    if (m.live_standin) {
      result =
        m.rtf <= bars.live_standin_rtf
          ? { label: "Fits live", tone: "success" }
          : { label: "Too slow", tone: "warning" };
    } else if (m.mode === "near_live") {
      result =
        m.rtf >= 1
          ? { label: "Slower than real time", tone: "warning" }
          : m.rtf > bars.near_live_rtf || m.truncated_chunks > 0
            ? { label: "Too slow", tone: "warning" }
            : { label: "Fits", tone: "info" };
    } else if (chosenHinglish || (lang?.rolling?.model === m.model && onChosen && !hindiOnHinglish)) {
      result = { label: "Chosen", tone: "success" };
    } else if (fallback) {
      result = { label: "Fallback", tone: "info" };
    } else if (lang?.night?.model === m.model && onChosen) {
      result = { label: "Fits overnight", tone: "info" };
    } else if (m.rtf > bars.rolling_rtf) {
      result = { label: "Too slow", tone: "warning" };
    }
    return {
      model: m.model,
      role: fallback ? "Rolling, Hindi, if the graphics engine fails" : roleText(m, chosenHinglish),
      devices: configLabel(cap, m),
      speed: times(m.rtf),
      memory: memoryText(cap, m),
      result,
    };
  });
}

/** "Core i5-1235U · Iris Xe": the processor and the first graphics adapter, for the top bar. */
export function machineLabel(cap: Capability): string {
  const clean = (t: string) =>
    t
      .replace(/\((R|TM)\)/g, "")
      .replace(/^Intel\s+/i, "")
      .replace(/^NVIDIA\s+(GeForce\s+)?/i, "")
      .replace(/\s+(CPU|Processor)\b.*$/i, "")
      .replace(/\s+Graphics$/i, "")
      .replace(/\s+/g, " ")
      .trim();
  const gpu = cap.hardware.gpus.find((g) => g.vulkan_usable);
  const cpu = clean(cap.hardware.cpu_brand);
  return gpu ? `${cpu} · ${clean(gpu.name)}` : cpu;
}

export interface HardwareRow {
  part: string;
  found: string;
  mono?: boolean;
  result: { label: string; tone: "success" | "warning" | "neutral" };
}

export function hardwareRows(cap: Capability): HardwareRow[] {
  const hw = cap.hardware;
  const d = cap.decision;
  const cpuOk = hw.avx2;
  const gpus = hw.gpus.filter((g) => g.vulkan_usable);
  const hybrid = d.config?.config.kind === "hybrid";
  const power =
    hw.on_mains_power === null ? "power source unknown" : hw.on_mains_power ? "mains power" : "battery power";
  const disks = hw.disks
    .map((x) => `${x.path.slice(0, 2)} ${Math.round(x.free_bytes / 1e9)} GB free`)
    .join(" · ");
  const memOk = hw.total_ram_bytes >= 8 * 2 ** 30;
  return [
    {
      part: "Processor",
      found: `${hw.cpu_brand} · ${hw.physical_cores} cores, ${hw.logical_processors} threads · AVX2 ${hw.avx2 ? "yes" : "no"}, AVX-512 ${hw.avx512 ? "yes" : "no"}`,
      result: cpuOk ? { label: "OK", tone: "success" } : { label: "Not supported", tone: "warning" },
    },
    {
      part: "Memory",
      found: `${gib(hw.total_ram_bytes)} · ${gib(hw.available_ram_bytes)} free`,
      mono: true,
      result: memOk ? { label: "OK", tone: "success" } : { label: "Too little", tone: "warning" },
    },
    {
      part: "Graphics",
      found:
        gpus.length === 0
          ? "No graphics adapter the speech engine can use"
          : gpus
              .map(
                (g) =>
                  `${g.name} (Vulkan)${g.kind === "integrated" ? " · shared memory" : ` · ${gib(g.dedicated_bytes)}`}`,
              )
              .join(" · ") + (hybrid ? " · faster together with the CPU" : ""),
      result:
        gpus.length === 0
          ? { label: "CPU only", tone: "neutral" }
          : hybrid
            ? { label: "Hybrid", tone: "success" }
            : { label: "OK", tone: "success" },
    },
    {
      part: "Storage and power",
      found: `${disks || "free space unknown"} · ${power}`,
      result: { label: "OK", tone: "success" },
    },
    {
      part: "Audio input",
      found:
        hw.audio_inputs === 0
          ? "No audio input found"
          : `${hw.audio_inputs} input${hw.audio_inputs === 1 ? "" : "s"}`,
      result: hw.audio_inputs === 0 ? { label: "None", tone: "warning" } : { label: "OK", tone: "success" },
    },
  ];
}

export interface ReadyRow {
  label: string;
  value: string;
  /** A sentence under the value, set in the body font (the value itself is a time or a duration). */
  note?: string;
  bold?: boolean;
}

/** The Verdict card's paragraphs: the rules' summary lines without the per-language lines, which the
 * "Ready after a 90-minute talk" card and the speed table already show. */
export function verdictLines(cap: Capability): string[] {
  // The card's heading already names the mode, so a first sentence that only repeats it is dropped.
  return cap.decision.verdict
    .filter((line) => !/^(English|Hindi|Urdu)\b/.test(line))
    .map((line) => line.replace(/^Record only\.\s*/, "").replace(/^Record \+ post-process\.\s+/, ""))
    .filter((line) => line.length > 0);
}

/**
 * The Record screen's Transcription card: devices, speed and threads from the saved profile. The Speed row lists only
 * the session's own languages (English and Hindi when no session is open), so it fits one line in the side card.
 */
export function transcriptionRows(
  cap: Capability | null | undefined,
  languages: readonly string[] = ["en", "hi"],
): [string, string][] {
  const config = cap?.decision.config;
  if (!cap || !config) {
    return [
      ["Devices", "Not measured"],
      ["Speed", "Not measured"],
      ["Threads", "Not measured"],
    ];
  }
  // A no-break space keeps "UR" and its speed on one line in the narrow side card.
  // Where the check chose the Hinglish model, Hindi sessions run on it, so its speed is the one shown (the queue and the
  // Start Session dialog follow the same rule).
  // shortcut: that speed is the check's Hindi cell, a little over a Hindi-only run; fine for a side card.
  const h = cap.decision.hinglish;
  const hinglish = h.ok && h.model && h.rtf != null && !languages.includes("ur") ? h.rtf : null;
  const speeds = (["en", "hi", "ur"] as const)
    .filter((l) => languages.includes(l))
    .map((l) => {
      const rtf = l === "hi" && hinglish !== null ? hinglish : cap.decision.languages[l]?.rolling?.rtf;
      return rtf === undefined ? null : `${l.toUpperCase()}\u00a0${times(rtf)}`;
    })
    .filter((s): s is string => s !== null);
  return [
    // The backend in brackets is for the System screen; the side card keeps the adapter's name short.
    ["Devices", config.label.replace(/\s*\((Vulkan|CUDA|OpenVINO)\)$/, "")],
    ["Speed", speeds.length > 0 ? speeds.join(" · ") : "Not measured"],
    ["Threads", `${config.cpu_threads} CPU`],
  ];
}

const LIVE_NAME = { en: "English", hi: "Hindi", ur: "Urdu" } as const;

/** The languages the profile clears live text for, in words: "English", "English and Hindi", ... */
export function liveLanguages(cap: Capability | null | undefined): string[] {
  if (!cap) return [];
  return (["en", "hi", "ur"] as const)
    .filter((l) => cap.decision.languages[l]?.live.offered)
    .map((l) => LIVE_NAME[l]);
}

/** "English", "English and Hindi", "English, Hindi and Urdu". */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The "Ready after a 90-minute talk" card: English, Hindi, Urdu and the night pass. */
export function readyRows(cap: Capability): ReadyRow[] {
  const rows: ReadyRow[] = [];
  for (const lang of ["en", "hi", "ur"] as const) {
    const r = cap.decision.languages[lang]?.rolling;
    if (!r) {
      rows.push({ label: LANG_NAME[lang], value: "not measured" });
    } else if (r.lags) {
      rows.push({ label: LANG_NAME[lang], value: aboutMinutes(r.ready_after_stop_min), note: LAG_TEXT });
    } else {
      rows.push({ label: LANG_NAME[lang], value: aboutMinutes(r.ready_after_stop_min) });
    }
  }
  const nightLangs = (["en", "hi", "ur"] as const).filter((l) => !!cap.decision.languages[l]?.night);
  const measured = (["en", "hi", "ur"] as const).every(
    (l) => cap.decision.languages[l]?.night_note !== "The night model is measured by the full check.",
  );
  rows.push({
    label: "Night pass",
    value: nightLangs.length > 0 ? "Done by 08:00" : measured ? "None needed" : "Measured by the full check",
    note: nightLangs.length > 0 ? nightLangs.map((l) => LANG_NAME[l]).join(", ") : undefined,
  });
  return rows;
}

export const OVERRIDE_TEXT: Record<OverrideKind, { label: string; risk: string }> = {
  process_while_recording: {
    label: "Process while recording",
    risk: "Transcription runs in the background while recording continues. Turning it off saves the processor for the recorder, and each talk is transcribed after Stop instead.",
  },
  pause_on_battery: {
    label: "Pause on battery power",
    risk: "Background transcription pauses when the computer runs on its battery. Turning it off lets it use the battery, which can run it flat during a session.",
  },
  allow_live_anyway: {
    label: "Allow live captions anyway",
    risk: "Live captions are offered although the system check measured this computer as too slow for them. Captions can lag, drop words or load the processor while recording. Recording itself stays protected.",
  },
};

/** The System screen's list of saved checks: the complete profile in use and a partial check kept apart. */
export function savedCheckRows(
  checks: SavedCheck[],
  when: (iso: string) => string,
): { label: string; value: string; note: string }[] {
  const hasComplete = checks.some((c) => c.file === "main" && !c.partial);
  return checks.map((c) => {
    const label =
      c.file === "partial" ? "Partial check" : c.partial ? "Check in use (partial)" : "Complete check";
    const note = c.in_use
      ? c.file === "partial"
        ? "In use, with safe defaults"
        : "In use"
      : c.file === "partial" && hasComplete
        ? "Kept apart; the complete check stays in use"
        : "Not in use";
    return {
      label,
      value: `${c.kind === "full" ? "Full" : "Quick"} · tier ${c.tier} · ${when(c.started_at)}`,
      note,
    };
  });
}

/** Current state of an override: the last logged change, else the verdict's default. */
export function overrideOn(cap: Capability, kind: OverrideKind): boolean {
  const last = [...cap.overrides].reverse().find((o) => o.kind === kind);
  // A later check that did not pass the recorder safety test switches processing while recording off again.
  if (last && kind === "process_while_recording" && !cap.decision.process_while_recording) return false;
  if (last) return last.enabled && last.confirmed;
  if (kind === "process_while_recording") return cap.decision.process_while_recording;
  if (kind === "pause_on_battery") return cap.decision.pause_on_battery;
  return false;
}

/** Start Session dialog: the mode card text for post-processing. */
export function recordPostText(plan: SessionPlan | null): string {
  if (!plan) return "Transcribed on this machine while recording continues.";
  if (plan.record_only) {
    return "This machine records only; transcription runs on another computer.";
  }
  if (plan.ready_after_stop_min === null) return "Transcribed on this machine while recording continues.";
  return plan.lags
    ? `Transcribed on this machine, but it falls behind the recording: ready ${aboutMinutes(plan.ready_after_stop_min)} after Stop for a 90-minute talk. Transcripts may take hours on this computer; the recording is not affected.`
    : `Transcribed on this machine while recording continues. Ready ${aboutMinutes(plan.ready_after_stop_min)} after Stop.`;
}
