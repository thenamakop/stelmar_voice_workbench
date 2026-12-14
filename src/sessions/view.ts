// Pure helpers for the Sessions screen: the programme joined to what the recordings folder holds. Nothing here touches
// the bridge, so each rule is tested on its own (view.test.ts).
import type { BadgeTone } from "../ds";
import type { SessionRow, SessionStateName } from "../ipc";

export interface ProgrammeSession {
  id: string;
  day: string;
  date: string;
  start: string;
  end: string;
  kind: string | null;
  title: string;
  venue: string;
  transcribe?: boolean;
  languages?: string[];
  parallel?: boolean;
}

export const STATE_LABEL: Record<SessionStateName | "not_started", string> = {
  not_started: "Not Started",
  recording: "Recording",
  interrupted: "Needs Recovery",
  recorded: "Recorded",
  transcribing: "Transcribing",
  transcribed: "Transcribed",
  reviewed: "Reviewed",
  unknown: "Unknown",
};

export const STATE_TONE: Record<SessionStateName | "not_started", BadgeTone> = {
  not_started: "neutral",
  recording: "danger",
  interrupted: "warning",
  recorded: "info",
  transcribing: "info",
  transcribed: "success",
  reviewed: "award",
  unknown: "neutral",
};

/** Whether the programme expects a recording of this item (`transcribe` is false for Registration, Lunch and the like). */
export function isRecordable(item: Pick<ProgrammeSession, "transcribe">): boolean {
  return item.transcribe !== false;
}

/** The newest session first (opened_at is RFC 3339 with the IST offset, so text order is time order). */
export function newestFirst(rows: SessionRow[]): SessionRow[] {
  return [...rows].sort((a, b) => b.opened_at.localeCompare(a.opened_at));
}

export interface ProgrammeLine {
  item: ProgrammeSession;
  /** Recordings made for this item on its own date, newest first. A parallel item has one per hall. */
  recorded: SessionRow[];
}

export interface DayGroup {
  lines: ProgrammeLine[];
  /** Recordings of this day that belong to no programme item (New Session, or an item the programme no longer lists). */
  other: SessionRow[];
}

/** The programme items of one day with their recordings, and the day's recordings that match no item. */
export function groupDay(
  items: ProgrammeSession[],
  rows: SessionRow[],
  day: { date: string; day: string },
): DayGroup {
  const ofDay = items.filter((i) => i.day === day.day);
  const known = new Set(items.map((i) => i.id));
  const lines = ofDay.map((item) => ({
    item,
    // A rehearsal or a test started from this row must not mark it: only the item's own date counts.
    recorded: newestFirst(rows.filter((r) => r.programme_id === item.id && r.date_ist === item.date)),
  }));
  const other = newestFirst(
    rows.filter((r) => r.date_ist === day.date && (!r.programme_id || !known.has(r.programme_id))),
  );
  return { lines, other };
}

export interface DateGroup {
  /** "2026-12-13", or "" where the folder's date cannot be read. */
  date: string;
  rows: SessionRow[];
}

/**
 * The recordings no programme day shows (tests, rehearsals), by date, newest first; undated ones last. That is every
 * recording of an item made off the item's date, even on another programme day, and the rest made on no programme day.
 */
export function otherDates(items: ProgrammeSession[], rows: SessionRow[]): DateGroup[] {
  const programme = new Set(items.map((i) => i.date));
  const dateOf = new Map(items.map((i) => [i.id, i.date]));
  const byDate = new Map<string, SessionRow[]>();
  for (const row of rows) {
    const day = row.date_ist;
    const scheduled = row.programme_id ? dateOf.get(row.programme_id) : undefined;
    // Shown on its programme row, or under that day's "Other sessions".
    if (scheduled ? scheduled === day : programme.has(day)) continue;
    // Anything that is not a date (an unreadable or renamed folder) must not reach the date formatting.
    const date = /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(day)) ? day : "";
    byDate.set(date, [...(byDate.get(date) ?? []), row]);
  }
  return [...byDate]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([date, ofDate]) => ({ date, rows: newestFirst(ofDate) }));
}

/** A recording's status as the row's Badge shows it. */
export function statusOf(row: SessionRow | undefined): { label: string; tone: BadgeTone; dot: boolean } {
  const state: SessionStateName | "not_started" = row ? row.state : "not_started";
  return { label: STATE_LABEL[state], tone: STATE_TONE[state], dot: state === "recording" };
}

/** "10:05" from an IST RFC 3339 time. */
export function clockOf(rfc3339: string): string {
  return rfc3339.slice(11, 16);
}

/** "08 FEB 2027 · 12:00–13:30 IST": the dialog's line under the title (design/mockups/start-session.html). */
export function slotLabel(item: Pick<ProgrammeSession, "date" | "start" | "end">): string {
  const day = new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  }).format(new Date(`${item.date}T12:00:00+05:30`));
  return `${day.toUpperCase()} · ${item.start}–${item.end} IST`;
}
