import { useState } from "react";
import { Badge, Button, Card, Tooltip } from "../ds";
import type { BadgeTone } from "../ds";
import { backupCheck } from "../ipc";
import type { BackupCheck } from "../ipc";
import { Note, Overline, Table } from "../shell/layout";

// Settings > Backup check: compares the recordings folder with the backup folder by SHA-256. The command refuses while
// a recording is open and stops itself when one starts, so the button is off while a session records.

const KIND_LABEL = {
  missing_in_backup: "Missing in backup",
  differs: "Differs",
  extra_in_backup: "Only in backup",
} as const;

function verdict(r: BackupCheck): { tone: BadgeTone; text: string } {
  if (r.state === "not_set") return { tone: "neutral", text: "No backup folder is set" };
  if (r.state === "drive_missing") return { tone: "danger", text: "The backup folder is not available" };
  if (r.state === "stopped") return { tone: "warning", text: r.stopped ?? "stopped: a recording started" };
  if (r.all_match) return { tone: "success", text: "All files match" };
  const n = r.sessions.reduce((sum, s) => sum + s.differences.length, 0);
  if (n > 0) return { tone: "danger", text: `${n} ${n === 1 ? "file differs" : "files differ"}` };
  // No differences, yet no match claimed: nothing was compared, or a session was left out or could not be read.
  if (r.files_checked === 0) return { tone: "neutral", text: "Nothing to compare" };
  return { tone: "warning", text: "Some sessions were not checked" };
}

export function BackupCard({
  recording,
  notify,
}: {
  recording: boolean;
  notify: (t: { tone: "danger"; title: string; message?: string }) => void;
}) {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<BackupCheck | null>(null);

  const run = () => {
    setRunning(true);
    backupCheck()
      .then(setResult)
      .catch((e: unknown) =>
        notify({
          tone: "danger",
          title: "The backup could not be checked",
          message: e instanceof Error ? e.message : String(e),
        }),
      )
      .finally(() => setRunning(false));
  };

  const button = (
    <Button variant="secondary" disabled={recording || running} onClick={run}>
      {running ? "Checking…" : "Check Backup"}
    </Button>
  );
  const shown = result ? verdict(result) : null;
  const rows =
    result?.sessions.flatMap((s) =>
      s.differences.map((d) => [
        { content: s.name, mono: true },
        { content: d.file, mono: true },
        { content: KIND_LABEL[d.kind] },
        { content: (d.primary_sha256 ?? "none").slice(0, 12), mono: true },
        { content: (d.backup_sha256 ?? "none").slice(0, 12), mono: true },
      ]),
    ) ?? [];
  const skipped = result?.sessions.filter((s) => s.skipped) ?? [];
  const unreadable = result?.sessions.filter((s) => s.error) ?? [];

  return (
    <Card style={{ display: "flex", flexDirection: "column", gap: 16, gridColumn: "1 / -1" }}>
      <Overline>Backup check</Overline>
      <Note>
        Compares every recording file in the recordings folder with its copy in the backup folder. Transcripts
        are not part of the backup.
      </Note>
      <div>{recording ? <Tooltip content="A session is recording">{button}</Tooltip> : button}</div>
      <div role="status">
        {shown && result && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
              <Badge tone={shown.tone}>{shown.text}</Badge>
              {result.state !== "not_set" && result.state !== "drive_missing" && (
                <Note>
                  {result.files_checked} files compared
                  {result.state === "stopped" ? " before it stopped" : ""}
                </Note>
              )}
            </div>
            {result.state === "drive_missing" && result.backup_root && <Note>{result.backup_root}</Note>}
            {skipped.length > 0 && (
              <Note>Left out, recording now: {skipped.map((s) => s.name).join(", ")}</Note>
            )}
            {unreadable.map((s) => (
              <Note key={s.name}>
                {s.name}: {s.error}
              </Note>
            ))}
            {rows.length > 0 && (
              <Table headers={["Session", "File", "Result", "Recordings", "Backup"]} rows={rows} />
            )}
          </div>
        )}
      </div>
    </Card>
  );
}
