import { describe, expect, it } from "vitest";
import type { SessionRow } from "../ipc";
import { groupDay, isRecordable, newestFirst, otherDates, slotLabel, statusOf } from "./view";
import type { ProgrammeSession } from "./view";

// Tests for src/sessions/view.ts (new in Phase 6a, no earlier test file). The user's instruction: "build the Sessions
// screen ... one row per session, status Badges ... parallel rows one per hall ... Other sessions".
const ITEMS: ProgrammeSession[] = [
  {
    id: "a",
    day: "Day 1",
    date: "2027-02-08",
    start: "10:00",
    end: "11:00",
    kind: null,
    title: "A",
    venue: "V",
  },
  {
    id: "b",
    day: "Day 2",
    date: "2027-02-09",
    start: "10:00",
    end: "11:00",
    kind: null,
    title: "B",
    venue: "V",
  },
];

function row(over: Partial<SessionRow>): SessionRow {
  return {
    dir: "d",
    name: "n",
    programme_id: null,
    title: "t",
    hall: null,
    scheduled: null,
    date_ist: "2027-02-08",
    opened_at: "2027-02-08T10:00:00+05:30",
    closed_at: null,
    expected_languages: ["en", "hi"],
    script: "devanagari",
    mode: "record_post",
    audio_ms: 0,
    parts: 0,
    state: "recorded",
    rolling_cursor_ms: null,
    night: null,
    faster_machine: null,
    error: null,
    ...over,
  };
}

describe("groupDay", () => {
  it("puts recordings under their programme item, newest first, and the rest under other", () => {
    const rows = [
      row({ dir: "1", programme_id: "a", opened_at: "2027-02-08T10:00:00+05:30" }),
      row({ dir: "2", programme_id: "a", opened_at: "2027-02-08T10:30:00+05:30" }),
      row({ dir: "3", programme_id: null }),
      row({ dir: "4", programme_id: "gone" }),
      row({ dir: "5", programme_id: "b", date_ist: "2027-02-09" }),
    ];
    const day1 = groupDay(ITEMS, rows, { date: "2027-02-08", day: "Day 1" });
    expect(day1.lines).toHaveLength(1);
    expect(day1.lines[0]?.recorded.map((r) => r.dir)).toEqual(["2", "1"]);
    expect(day1.other.map((r) => r.dir).sort()).toEqual(["3", "4"]);
    const day2 = groupDay(ITEMS, rows, { date: "2027-02-09", day: "Day 2" });
    expect(day2.lines[0]?.recorded.map((r) => r.dir)).toEqual(["5"]);
    expect(day2.other).toEqual([]);
  });
});

describe("otherDates", () => {
  it("groups the recordings outside the programme days by date, newest first, undated last", () => {
    const at = (dir: string, date: string, time: string, over: Partial<SessionRow> = {}) =>
      row({ dir, date_ist: date, opened_at: `${date}T${time}:00+05:30`, ...over });
    const rows = [
      at("on-programme", "2027-02-09", "10:00"),
      at("old", "2026-12-13", "09:00"),
      at("am", "2027-01-20", "09:00"),
      // Started from a programme row in a rehearsal: its date is what counts here.
      at("pm", "2027-01-20", "15:00", { programme_id: "a" }),
      row({ dir: "unreadable", date_ist: "", opened_at: "" }),
      row({ dir: "not-a-date", date_ist: "imports", opened_at: "" }),
    ];
    expect(otherDates(ITEMS, rows).map((g) => [g.date, g.rows.map((r) => r.dir)])).toEqual([
      ["2027-01-20", ["pm", "am"]],
      ["2026-12-13", ["old"]],
      ["", ["unreadable", "not-a-date"]],
    ]);
  });
});

describe("a recording made off its item's date", () => {
  const rows = [
    row({ dir: "rehearsal", programme_id: "a", date_ist: "2027-01-20" }),
    // Item b is on Day 2; this was recorded on Day 1.
    row({ dir: "early", programme_id: "b", date_ist: "2027-02-08" }),
  ];

  it("is on no programme row and in no day's Other sessions", () => {
    for (const day of [
      { date: "2027-02-08", day: "Day 1" },
      { date: "2027-02-09", day: "Day 2" },
    ]) {
      const group = groupDay(ITEMS, rows, day);
      expect(group.lines.flatMap((l) => l.recorded)).toEqual([]);
      expect(group.other).toEqual([]);
    }
  });

  it("is listed under its own date among the other dates, also when that is a programme day", () => {
    expect(otherDates(ITEMS, rows).map((g) => [g.date, g.rows.map((r) => r.dir)])).toEqual([
      ["2027-02-08", ["early"]],
      ["2027-01-20", ["rehearsal"]],
    ]);
  });
});

describe("statusOf", () => {
  it("says Not Started with no recording and maps every state to a label", () => {
    expect(statusOf(undefined).label).toBe("Not Started");
    expect(statusOf(row({ state: "interrupted" })).label).toBe("Needs Recovery");
    expect(statusOf(row({ state: "recording" })).dot).toBe(true);
    expect(statusOf(row({ state: "transcribed" })).tone).toBe("success");
    expect(statusOf(row({ state: "reviewed" })).label).toBe("Reviewed");
  });
});

describe("isRecordable", () => {
  it("is false only where the programme says the item is not transcribed", () => {
    expect(isRecordable({ transcribe: false })).toBe(false);
    expect(isRecordable({ transcribe: true })).toBe(true);
    // An item with no flag is still offered (the programme's default is to record).
    expect(isRecordable({})).toBe(true);
  });
});

describe("newestFirst", () => {
  it("does not reorder the input", () => {
    const a = row({ dir: "a", opened_at: "2027-02-08T09:00:00+05:30" });
    const b = row({ dir: "b", opened_at: "2027-02-08T11:00:00+05:30" });
    const input = [a, b];
    expect(newestFirst(input).map((r) => r.dir)).toEqual(["b", "a"]);
    expect(input[0]).toBe(a);
  });
});

describe("slotLabel", () => {
  it("writes the date and the slot in IST as the mockup does", () => {
    expect(slotLabel({ date: "2027-02-08", start: "12:00", end: "13:30" })).toBe(
      "08 FEB 2027 · 12:00–13:30 IST",
    );
  });
});
