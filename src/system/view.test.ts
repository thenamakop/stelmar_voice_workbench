import { describe, expect, it } from "vitest";
import { profile, planFor, withPair } from "../test/profiles";
import {
  aboutMinutes,
  checkTime,
  gib,
  hardwareRows,
  machineLabel,
  overrideOn,
  pairNote,
  readyRows,
  savedCheckRows,
  transcriptionRows,
  liveLanguages,
  joinNames,
  recordPostText,
  speedRows,
  times,
  verdictLines,
} from "./view";

describe("formatting", () => {
  it("writes speeds, sizes and times the way the mockup does", () => {
    expect(times(0.734)).toBe("0.73×");
    expect(gib(1.4 * 2 ** 30)).toBe("1.4 GiB");
    expect(gib(16 * 2 ** 30)).toBe("16 GiB");
    expect(aboutMinutes(7.3)).toBe("about 7 min");
    expect(aboutMinutes(66.6)).toBe("about 1 h 7 min");
    expect(aboutMinutes(120)).toBe("about 2 h");
    expect(checkTime(312)).toBe("5 min 12 s");
  });
});

describe("the speed test table", () => {
  it("marks the chosen rows and the rows that miss the bar", () => {
    const cap = profile("tier-c-low");
    const rows = speedRows(cap);
    expect(rows.length).toBe(cap.measurements.length);
    expect(rows.some((r) => r.result?.label === "Chosen")).toBe(true);
    expect(
      rows.filter((r) => r.role.startsWith("Near-live")).every((r) => r.result?.tone === "warning"),
    ).toBe(true);
  });

  it("names the device configuration of each row", () => {
    const rows = speedRows(profile("tier-c-mid-hybrid"));
    expect(rows.some((r) => /^cpu \d+$/.test(r.devices))).toBe(true);
    expect(rows.some((r) => /graphics/.test(r.devices))).toBe(true);
  });

  it("marks the Hinglish pair as chosen for English + Hindi and Hindi, not the ranked Hindi pick", () => {
    const rows = speedRows(withPair(profile("tier-g")));
    const chosen = rows.filter((r) => r.result?.label === "Chosen").map((r) => r.role);
    expect(chosen).toContain("Rolling, English + Hindi (detector small-q5_0) and Hindi only");
    // English-only sessions still run on the ranked English pick.
    expect(chosen).toContain("Rolling, English");
    const turbo = rows.find((r) => r.model === "large-v3-turbo-q5_0" && r.role === "Rolling, Hindi");
    expect(turbo?.result).toBeNull();
  });

  it("marks the Hinglish model itself where it was chosen without a detector", () => {
    const row = speedRows(profile("tier-g")).find((r) => r.model === "hinglish-q8_0");
    expect(row?.result?.label).toBe("Chosen");
    expect(row?.role).toBe("Rolling, English + Hindi and Hindi only");
  });

  it("labels the processor's Hindi pick as the fallback, never the graphics row", () => {
    const cap = withPair(profile("tier-g"));
    const cpu = cap.measurements.find((m) => m.model === "large-v3-turbo-q5_0" && m.config.kind === "cpu");
    if (!cpu) throw new Error("the profile has no processor cell");
    const fallbacks = () => speedRows(cap).filter((r) => r.result?.label === "Fallback");
    // At the fixture's 1.36× it does not keep up: nothing is labelled.
    expect(fallbacks()).toEqual([]);
    cpu.rtf = 0.9;
    expect(fallbacks().map((r) => r.role)).toEqual(["Rolling, Hindi, if the graphics engine fails"]);
    expect(fallbacks()[0]?.devices).toMatch(/^cpu /);
  });

  // The models labelled Fallback, with two Hindi models measured on the processor at these speeds.
  const fallbackModels = (turbo: number, medium: number) => {
    const cap = withPair(profile("tier-g"));
    const cpu = cap.measurements.find((m) => m.model === "large-v3-turbo-q5_0" && m.config.kind === "cpu");
    if (!cpu) throw new Error("the profile has no processor cell");
    cpu.rtf = turbo;
    cap.measurements.push({ ...cpu, model: "medium", rtf: medium });
    return speedRows(cap)
      .filter((r) => r.result?.label === "Fallback")
      .map((r) => r.model);
  };

  it("labels no fallback when two Hindi models keep up on the processor", () => {
    expect(fallbackModels(0.9, 0.8)).toEqual([]);
  });

  it("labels the one Hindi model that keeps up on the processor, also when graphics picked another", () => {
    expect(fallbackModels(1.36, 0.8)).toEqual(["medium"]);
  });

  it("labels no fallback when no Hindi model keeps up on the processor", () => {
    expect(fallbackModels(1.36, 1.2)).toEqual([]);
  });

  it("labels RAM and graphics memory GiB in the hardware table, and disk space GB", () => {
    const cap = profile("tier-g");
    cap.hardware.disks = [{ role: "recordings", path: "D:\\Recordings", free_bytes: 388e9 }];
    const [, memory, graphics, storage] = hardwareRows(cap);
    expect(memory?.found).toMatch(/ GiB · .* GiB free/);
    expect(graphics?.found).toMatch(/ GiB/);
    expect(storage?.found).toMatch(/ GB free/);
  });

  it("shows RAM and graphics memory apart, in GiB, and says a pair's figures are added", () => {
    const cap = withPair(profile("tier-g"));
    const spaced = (text = "") => text.replace(/\s/g, " ");
    const memory = speedRows(cap).pop()?.memory;
    expect(spaced(memory)).toBe("4.5 GiB RAM · 3.1 GiB card");
    // One ordinary space only, after the dot: that is the one place the cell may wrap.
    expect(memory?.split(" ")).toHaveLength(2);
    const shared = speedRows(profile("tier-c-low")).map((r) => spaced(r.memory));
    expect(shared.some((text) => text.endsWith("GiB shared graphics"))).toBe(true);
    expect(pairNote(cap)).toMatch(/measured separately/);
    expect(pairNote(profile("tier-g"))).toBeNull();
  });
});

describe("hardware and ready time", () => {
  it("has the five parts of the mockup in order", () => {
    expect(hardwareRows(profile("tier-g")).map((r) => r.part)).toEqual([
      "Processor",
      "Memory",
      "Graphics",
      "Storage and power",
      "Audio input",
    ]);
  });

  it("reports a machine with no usable graphics as CPU only", () => {
    const graphics = hardwareRows(profile("tier-c-cpu-only"))[2];
    expect(graphics?.result.label).toBe("CPU only");
  });

  it("says a lagging language lags", () => {
    const rows = readyRows(profile("tier-c-cpu-only"));
    expect(rows.find((r) => r.label === "Hindi")?.note).toMatch(
      /take hours on this computer; the recording is not affected/,
    );
    expect(rows.find((r) => r.label === "Hindi")?.value).toMatch(/^about /);
    expect(rows.find((r) => r.label === "English")?.value).not.toMatch(/lags/);
  });
});

describe("the Record screen's Transcription card", () => {
  it("shows the devices, speed and threads of the saved profile", () => {
    const rows = transcriptionRows(profile("tier-c-low"));
    expect(rows[0]).toEqual(["Devices", "Intel(R) UHD Graphics"]);
    expect(rows[1]?.[0]).toBe("Speed");
    expect(rows[1]?.[1]).toMatch(/^EN\u00a00\.35× · HI\u00a00\.73×/);
    expect(rows[2]).toEqual(["Threads", "2 CPU"]);
  });

  it("shows only the session's own languages in the Speed row", () => {
    const speed = (langs?: string[]) => transcriptionRows(profile("tier-c-low"), langs)[1]?.[1] ?? "";
    expect(speed()).not.toMatch(/UR/);
    expect(speed(["en", "ur"])).toMatch(/^EN\s.*· UR\s/);
    expect(speed(["en", "ur"])).not.toMatch(/HI/);
    expect(speed(["ur"])).not.toMatch(/·/);
  });

  it("shows the Hinglish model's speed for Hindi where the check chose it", () => {
    const cap = profile("tier-c-low");
    cap.decision.hinglish = { ...cap.decision.hinglish, ok: true, model: "hinglish-q8_0", rtf: 0.25 };
    expect(transcriptionRows(cap)[1]?.[1]).toMatch(/HI\s0\.25×/);
    expect(transcriptionRows(cap, ["hi"])[1]?.[1]).toMatch(/^HI\s0\.25×$/);
    expect(transcriptionRows(cap, ["en", "ur"])[1]?.[1]).not.toMatch(/0\.25/);
    expect(transcriptionRows(cap, ["hi", "ur"])[1]?.[1]).not.toMatch(/0\.25/);
  });

  it("names the languages live captions are cleared for", () => {
    expect(liveLanguages(profile("tier-g"))).toEqual(["English"]);
    expect(liveLanguages(profile("tier-c-low"))).toEqual([]);
    expect(joinNames(["English"])).toBe("English");
    expect(joinNames(["English", "Hindi"])).toBe("English and Hindi");
    expect(joinNames(["English", "Hindi", "Urdu"])).toBe("English, Hindi and Urdu");
  });

  it("says not measured without a profile", () => {
    expect(transcriptionRows(null).every(([, v]) => v === "Not measured")).toBe(true);
  });
});

describe("overrides", () => {
  it("start from the verdict and follow the last logged change", () => {
    const cap = profile("tier-c-low");
    expect(overrideOn(cap, "allow_live_anyway")).toBe(false);
    expect(overrideOn(cap, "process_while_recording")).toBe(true);
    cap.overrides.push({
      kind: "process_while_recording",
      enabled: false,
      confirmed: true,
      at: "2026-11-13T10:00:00Z",
    });
    expect(overrideOn(cap, "process_while_recording")).toBe(false);
    cap.overrides.push({
      kind: "allow_live_anyway",
      enabled: true,
      confirmed: false,
      at: "2026-11-13T10:01:00Z",
    });
    expect(overrideOn(cap, "allow_live_anyway")).toBe(false);
  });

  it("keeps processing while recording off when the saved safety test did not pass, whatever was logged", () => {
    const cap = profile("tier-c-low");
    cap.overrides.push({
      kind: "process_while_recording",
      enabled: true,
      confirmed: true,
      at: "2026-11-13T10:00:00Z",
    });
    expect(overrideOn(cap, "process_while_recording")).toBe(true);
    cap.decision.process_while_recording = false;
    expect(overrideOn(cap, "process_while_recording")).toBe(false);
  });
});

describe("the Start Session plan", () => {
  it("offers live only where every ticked language is cleared", () => {
    // Live on the graphics card is English only until Phase 5 checks a Hindi and an Urdu live model.
    const g = profile("tier-g");
    expect(planFor(g, true, false, "devanagari")?.live.selectable).toBe(true);
    const mixed = planFor(g, true, true, "devanagari");
    expect(mixed?.live.selectable).toBe(false);
    expect(mixed?.live.reason).toMatch(/checked for accuracy/);
    expect(planFor(g, false, true, "nastaliq")?.live.selectable).toBe(false);
    const low = profile("tier-c-low");
    const p = planFor(low, true, true, "devanagari");
    expect(p?.live.selectable).toBe(false);
    expect(p?.live.reason).toBeTruthy();
  });

  it("explains a machine that only records", () => {
    const p = planFor(profile("tier-r"), true, true, "devanagari");
    expect(p?.record_only).toBe(true);
    expect(p?.live.selectable).toBe(false);
    expect(recordPostText(p)).toMatch(/records only/);
  });

  it("states the lag for a machine that falls behind", () => {
    const p = planFor(profile("tier-c-cpu-only"), false, true, "devanagari");
    expect(p?.lags).toBe(true);
    expect(recordPostText(p)).toMatch(/falls behind/);
  });

  it("follows the script choice from Hindi to Urdu", () => {
    const p = planFor(profile("tier-c-low"), false, true, "nastaliq");
    expect(p?.models.map((m) => m.lang)).toEqual(["ur"]);
  });
});

describe("the verdict card", () => {
  it("leaves the per-language lines to the ready-time card", () => {
    const cap = profile("tier-c-low");
    expect(cap.decision.verdict.some((l) => /^English/.test(l))).toBe(true);
    const lines = verdictLines(cap);
    expect(lines.some((l) => /^(English|Hindi|Urdu)/.test(l))).toBe(false);
    expect(lines[0]).toMatch(/^Live text is off by default/);
  });
});

describe("the top bar label", () => {
  it("names the processor and the graphics adapter without the trademark marks", () => {
    const cap = profile("tier-c-low");
    cap.hardware.cpu_brand = "12th Gen Intel(R) Core(TM) i5-1235U";
    expect(machineLabel(cap)).toBe("12th Gen Intel Core i5-1235U · UHD");
    cap.hardware.cpu_brand = "Intel(R) Core(TM) i7-1255U CPU @ 1.70GHz";
    expect(machineLabel(cap)).toMatch(/^Core i7-1255U · /);
  });
});

describe("saved checks", () => {
  const base = {
    started_at: "2026-11-14T03:00:00+05:30",
    duration_s: 300,
    fingerprint_id: "3F2A-91C7",
  } as const;
  it("lists the complete check in use and a partial one kept apart", () => {
    const rows = savedCheckRows(
      [
        { ...base, file: "main", kind: "full", tier: "C", partial: false, in_use: true },
        { ...base, file: "partial", kind: "quick", tier: "C", partial: true, in_use: false },
      ],
      (iso) => iso.slice(0, 10),
    );
    expect(rows[0]).toEqual({ label: "Complete check", value: "Full · tier C · 2026-11-14", note: "In use" });
    expect(rows[1]?.label).toBe("Partial check");
    expect(rows[1]?.note).toBe("Kept apart; the complete check stays in use");
  });

  it("says when the partial check is the one in use, with safe defaults", () => {
    const rows = savedCheckRows(
      [
        { ...base, file: "main", kind: "full", tier: "G", partial: false, in_use: false },
        { ...base, file: "partial", kind: "quick", tier: "C", partial: true, in_use: true },
      ],
      (iso) => iso,
    );
    expect(rows[1]?.note).toBe("In use, with safe defaults");
    expect(rows[0]?.note).toBe("Not in use");
  });
});
