import { useMemo, useState } from "react";
import programmeFile from "../../docs/programme.json";
import { Badge, Button, SessionItem, Tabs, Tooltip } from "../ds";
import { px } from "../ds/units";
import type { SessionRow } from "../ipc";
import type { QueueState } from "../queue/useQueue";
import type { Recorder } from "../recording/useRecorder";
import { useStartSession } from "../recording/useStartSession";
import type { StartTarget } from "../recording/useStartSession";
import { clockOf, groupDay, isRecordable, otherDates, slotLabel, statusOf } from "../sessions/view";
import type { ProgrammeLine, ProgrammeSession } from "../sessions/view";
import { useSessionList } from "../sessions/useSessionList";
import { MainWithSide, Note, Overline, PageHead } from "../shell/layout";
import type { CapabilityState } from "../system/useCapability";
import { StartSessionDialog } from "./StartSessionDialog";

// The STELMAR 2027 programme by day (docs/programme.json), each item with what the recordings folder holds for it:
// a status, the mode and the languages it was recorded in, and a Start button that opens the Start Session dialog with
// that item's title, hall and languages. A recording counts for its item only on the item's date; an item's recording
// from any other date, and any other recording made off the programme's days, is under the "Other Dates" tab.

const PROGRAMME = (programmeFile as { sessions: ProgrammeSession[] }).sessions;

const OTHER_TAB = "Other Dates";

/** "2027-02-08" -> "Mon 8 Feb" in IST, with the year where the date is outside the programme. */
function dayLabel(date: string, withYear = false): string {
  // en-IN puts a second comma before the year ("Wed, 20 Jan, 2027").
  return new Intl.DateTimeFormat(withYear ? "en-GB" : "en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: withYear ? "numeric" : undefined,
    timeZone: "Asia/Kolkata",
  }).format(new Date(`${date}T12:00:00+05:30`));
}

const LANGUAGE_WORD: Record<string, string> = { en: "English", hi: "Hindi", ur: "Urdu" };

/** "English + Hindi (Devanagari)" from a recording's languages and script. */
function languagesOf(row: SessionRow): string {
  const names = row.expected_languages.map((c) => LANGUAGE_WORD[c] ?? c);
  const unique = [...new Set(names)];
  const script = row.expected_languages.some((c) => c === "hi" || c === "ur") && row.script;
  return unique.join(" + ") + (script ? ` (${script === "nastaliq" ? "Nastaliq" : "Devanagari"})` : "");
}

const MODE_LABEL: Record<string, string> = { record_post: "Record + post-process", live_post: "Live text" };

export interface SessionsScreenProps {
  recorder: Recorder;
  capability: CapabilityState;
  queue: QueueState;
  notify: (t: { tone: "danger" | "warning" | "success" | "info"; title: string; message?: string }) => void;
  onNavigate: (route: "record") => void;
  /** The programme to show; the bundled one by default. */
  programme?: ProgrammeSession[];
}

export function SessionsScreen({
  recorder,
  capability,
  queue,
  notify,
  onNavigate,
  programme = PROGRAMME,
}: SessionsScreenProps) {
  const days = useMemo(() => {
    const seen = new Map<string, string>();
    for (const s of programme) if (!seen.has(s.day)) seen.set(s.day, s.date);
    return [...seen.entries()].map(([day, date]) => ({
      value: day,
      label: day,
      meta: dayLabel(date),
      date,
    }));
  }, [programme]);
  const [day, setDay] = useState(days[0]?.value ?? "");
  const current = days.find((d) => d.value === day) ?? days[0];

  const recording = !!recorder.snapshot?.session;
  const { rows, error, retry } = useSessionList(
    [recorder.snapshot?.session?.dir, recorder.snapshot?.last_stop, queue.snapshot],
    (message) => notify({ tone: "danger", title: "The sessions could not be listed", message }),
  );
  const start = useStartSession(recorder, capability, () => onNavigate("record"));

  const group = useMemo(
    () => (current ? groupDay(programme, rows ?? [], { date: current.date, day: current.value }) : null),
    [programme, rows, current],
  );
  const others = useMemo(() => otherDates(programme, rows ?? []), [programme, rows]);
  const otherCount = others.reduce((n, g) => n + g.rows.length, 0);
  const showOther = day === OTHER_TAB && otherCount > 0;
  const tabs =
    otherCount === 0
      ? days
      : [
          ...days,
          {
            value: OTHER_TAB,
            label: OTHER_TAB,
            meta: `${otherCount} recording${otherCount === 1 ? "" : "s"}`,
          },
        ];

  const open = (item: ProgrammeSession) => {
    const target: StartTarget = {
      title: item.title,
      hall: item.parallel ? "" : item.venue,
      languages: item.languages,
      programmeId: item.id,
      scheduled: `${item.date}T${item.start}:00+05:30`,
      slot: slotLabel(item),
    };
    start.open(target);
  };

  return (
    <>
      <PageHead
        overline="STELMAR 2027 · Programme"
        title="Sessions"
        meta={<span>Times in IST · the programme is tentative</span>}
        controls={
          <StartButton recording={recording} onClick={() => start.open()} iconLeft="plus">
            New Session
          </StartButton>
        }
      />
      <MainWithSide>
        <Tabs size="lg" value={showOther ? OTHER_TAB : current?.value} onChange={setDay} items={tabs} />
        {error && (
          <div role="alert" style={{ marginTop: 16, display: "flex", gap: 12, alignItems: "center" }}>
            <Note>The recordings folder could not be read.</Note>
            <Button variant="secondary" size="sm" onClick={retry}>
              Try Again
            </Button>
          </div>
        )}
        {rows !== null && rows.length === 0 && !error && (
          <Note style={{ marginTop: 16 }}>
            No recordings are in the recordings folder yet. Start a session from a row below.
          </Note>
        )}
        {showOther ? (
          others.map((g) => (
            <RecordedList
              key={g.date}
              title={g.date ? dayLabel(g.date, true) : "Date unknown"}
              rows={g.rows}
            />
          ))
        ) : (
          <>
            <div style={{ borderTop: "var(--border-w) solid var(--ink-900)", marginTop: 20, maxWidth: 960 }}>
              {group?.lines.map((line) => (
                <Line
                  key={line.item.id}
                  line={line}
                  loaded={rows !== null}
                  failed={error !== null}
                  recording={recording}
                  onStart={() => open(line.item)}
                />
              ))}
            </div>
            {group && group.other.length > 0 && <RecordedList title="Other sessions" rows={group.other} />}
          </>
        )}
      </MainWithSide>
      <StartSessionDialog key={start.serial} {...start.dialogProps} />
    </>
  );
}

/** A Start button that is off while a recording is open, and says why. */
function StartButton({
  recording,
  onClick,
  iconLeft,
  label,
  children,
}: {
  recording: boolean;
  onClick: () => void;
  iconLeft?: "plus" | "circle";
  label?: string;
  children: string;
}) {
  const button = (
    <Button iconLeft={iconLeft} disabled={recording} onClick={onClick} aria-label={label}>
      {children}
    </Button>
  );
  return recording ? <Tooltip content="A session is recording">{button}</Tooltip> : button;
}

function Line({
  line,
  loaded,
  failed,
  recording,
  onStart,
}: {
  line: ProgrammeLine;
  loaded: boolean;
  /** The folder could not be read: the status is unknown, not still loading. */
  failed: boolean;
  recording: boolean;
  onStart: () => void;
}) {
  const { item, recorded } = line;
  const parallel = !!item.parallel;
  // The programme does not transcribe this item (Registration, Networking Tea, Lunch, Poster Session): it says so and has
  // no Start button; New Session covers an unplanned recording (owner's decision A, 29 Nov 2026).
  const recordable = isRecordable(item);
  // A parallel item is one recording per hall: each is its own line, and the item's own line only starts another.
  const status = parallel ? undefined : recorded[0];
  const shown =
    !recordable && !status
      ? { label: "Not recorded", tone: "neutral" as const, dot: false }
      : loaded
        ? statusOf(status)
        : { label: failed ? "Unknown" : "Reading…", tone: "neutral" as const, dot: false };
  const extra = parallel ? recorded : recorded.slice(1);
  return (
    <div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 16,
          borderBottom: "var(--border-w) solid var(--ink-200)",
        }}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          <SessionItem
            style={{ borderBottom: "none" }}
            start={item.start}
            end={item.end}
            kind={item.kind}
            title={item.title}
            room={item.venue}
          />
        </div>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            minWidth: 260,
            justifyContent: "flex-end",
          }}
        >
          {!parallel && (
            <Badge tone={shown.tone} dot={shown.dot}>
              {shown.label}
            </Badge>
          )}
          {status?.faster_machine && (
            <Tooltip content={status.faster_machine}>
              <Badge tone="warning">Faster machine</Badge>
            </Tooltip>
          )}
          {recordable && (
            <StartButton
              recording={recording}
              onClick={onStart}
              iconLeft="circle"
              label={`Start recording: ${item.title}`}
            >
              {parallel ? "Start in a Hall…" : "Start"}
            </StartButton>
          )}
        </div>
      </div>
      {extra.map((r) => (
        <RecordedLine key={r.dir} row={r} indented />
      ))}
    </div>
  );
}

/** A headed list of recordings that have no programme row of their own. */
function RecordedList({ title, rows }: { title: string; rows: SessionRow[] }) {
  return (
    <div style={{ marginTop: 28, maxWidth: 960 }}>
      <Overline>{title}</Overline>
      <div style={{ borderTop: "var(--border-w) solid var(--ink-900)", marginTop: 10 }}>
        {rows.map((r) => (
          <RecordedLine key={r.dir} row={r} />
        ))}
      </div>
    </div>
  );
}

/** One recording: its hall and times, the languages and mode it was started with, and its status. */
function RecordedLine({ row, indented = false }: { row: SessionRow; indented?: boolean }) {
  const status = statusOf(row);
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 12,
        padding: px(10, 0),
        marginLeft: indented ? 24 : 0,
        borderBottom: "var(--border-w) solid var(--border-hairline)",
        fontSize: 14,
        color: "var(--text-secondary)",
        whiteSpace: "nowrap",
      }}
    >
      <span
        dir="auto"
        style={{
          color: "var(--text-primary)",
          fontWeight: "var(--fw-semibold)",
          minWidth: 0,
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {row.title}
      </span>
      {row.hall && <span style={{ flexShrink: 0 }}>{row.hall}</span>}
      {row.opened_at && (
        <span style={{ flexShrink: 0, fontFamily: "var(--font-mono)", fontSize: 13 }}>
          {clockOf(row.opened_at)}
          {row.closed_at ? `–${clockOf(row.closed_at)}` : ""} IST
        </span>
      )}
      {row.expected_languages.length > 0 && <span style={{ flexShrink: 0 }}>{languagesOf(row)}</span>}
      {/* No opened_at: session.json could not be read, so the backend's mode is only its default. */}
      {row.opened_at && <span style={{ flexShrink: 0 }}>{MODE_LABEL[row.mode] ?? row.mode}</span>}
      <span
        style={{ marginLeft: "auto", flexShrink: 0, display: "inline-flex", gap: 8, alignItems: "center" }}
      >
        {row.night && row.state !== "recording" && <Badge>{`Night pass: ${row.night}`}</Badge>}
        {row.faster_machine && (
          <Tooltip content={row.faster_machine}>
            <Badge tone="warning">Faster machine</Badge>
          </Tooltip>
        )}
        <Badge tone={status.tone} dot={status.dot}>
          {status.label}
        </Badge>
      </span>
    </div>
  );
}
