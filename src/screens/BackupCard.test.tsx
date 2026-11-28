import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { mockIPC } from "@tauri-apps/api/mocks";
import type { BackupCheck } from "../ipc";
import { BACKUP_MATCH, bridge } from "../test/mockBridge";
import { BackupCard } from "./BackupCard";

// Tests for src/screens/BackupCard.tsx (new in Phase 6a, no earlier test file). Instruction: "Settings Backup card, mock
// bridge cases, tests (identical, changed byte, missing/extra, live skipped, no-backup/missing-drive, stops mid-check)".
function mount(backup: BackupCheck | Error | undefined, recording = false) {
  const calls: string[] = [];
  mockIPC(bridge({ backup, calls }));
  const notify = vi.fn();
  render(<BackupCard recording={recording} notify={notify} />);
  return { calls, notify };
}

const click = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Check Backup" }));
};

describe("Backup check card", () => {
  it("says all files match when the two folders are identical", async () => {
    mount(undefined);
    await click();
    expect(await screen.findByText("All files match")).toBeTruthy();
    expect(screen.getByText(/3 files compared/)).toBeTruthy();
  });

  it("lists each differing file with a short hash from both sides", async () => {
    mount({
      ...BACKUP_MATCH,
      all_match: false,
      sessions: [
        {
          name: "2027-02-08/hall-a__talk",
          files_checked: 3,
          skipped: null,
          error: null,
          differences: [
            {
              file: "part-002.wav",
              kind: "differs",
              primary_sha256: "aaaaaaaaaaaaffff",
              backup_sha256: "bbbbbbbbbbbbeeee",
            },
            {
              file: "part-001.wav",
              kind: "missing_in_backup",
              primary_sha256: "cccccccccccc1111",
              backup_sha256: null,
            },
            {
              file: "part-009.wav",
              kind: "extra_in_backup",
              primary_sha256: null,
              backup_sha256: "dddddddddddd2222",
            },
          ],
        },
      ],
    });
    await click();
    expect(await screen.findByText("3 files differ")).toBeTruthy();
    expect(screen.getByText("Differs")).toBeTruthy();
    expect(screen.getByText("Missing in backup")).toBeTruthy();
    expect(screen.getByText("Only in backup")).toBeTruthy();
    expect(screen.getByText("aaaaaaaaaaaa")).toBeTruthy();
    expect(screen.getByText("bbbbbbbbbbbb")).toBeTruthy();
  });

  it("never shows 'All files match' for a check that a recording stopped", async () => {
    mount({
      ...BACKUP_MATCH,
      state: "stopped",
      stopped: "stopped: a recording started",
      all_match: false,
      files_checked: 1,
    });
    await click();
    expect(await screen.findByText("stopped: a recording started")).toBeTruthy();
    expect(screen.queryByText("All files match")).toBeNull();
    expect(screen.getByText(/1 files compared before it stopped/)).toBeTruthy();
  });

  it("names a session that was left out because it is recording", async () => {
    mount({
      ...BACKUP_MATCH,
      sessions: [
        { name: "2027-02-08/live", files_checked: 0, skipped: "recording now", error: null, differences: [] },
      ],
    });
    await click();
    expect(await screen.findByText(/Left out, recording now: 2027-02-08\/live/)).toBeTruthy();
  });

  it("does not claim a match when nothing was compared", async () => {
    mount({ ...BACKUP_MATCH, all_match: false, files_checked: 0, sessions: [] });
    await click();
    expect(await screen.findByText("Nothing to compare")).toBeTruthy();
    expect(screen.queryByText("All files match")).toBeNull();
  });

  it("names a session whose folder could not be listed", async () => {
    mount({
      ...BACKUP_MATCH,
      all_match: false,
      sessions: [
        {
          name: "2027-02-08/x",
          files_checked: 0,
          skipped: null,
          error: "the session folder could not be listed: denied",
          differences: [],
        },
      ],
    });
    await click();
    expect(await screen.findByText("Some sessions were not checked")).toBeTruthy();
    expect(screen.getByText(/could not be listed: denied/)).toBeTruthy();
  });

  it("says when no backup folder is set and when the drive is missing", async () => {
    mount({ ...BACKUP_MATCH, backup_root: null, state: "not_set", all_match: false, sessions: [] });
    await click();
    expect(await screen.findByText("No backup folder is set")).toBeTruthy();
  });

  it("says when the backup drive is missing and shows its path", async () => {
    mount({ ...BACKUP_MATCH, state: "drive_missing", all_match: false, sessions: [] });
    await click();
    expect(await screen.findByText("The backup folder is not available")).toBeTruthy();
    expect(screen.getByText("E:/STELMAR-Backup")).toBeTruthy();
  });

  it("switches the button off while a session records", () => {
    const { calls } = mount(undefined, true);
    expect((screen.getByRole("button", { name: "Check Backup" }) as HTMLButtonElement).disabled).toBe(true);
    expect(calls).not.toContain("backup_check");
  });

  it("shows a Toast message for an error from the command", async () => {
    const { notify } = mount(new Error("A session is recording."));
    await click();
    await waitFor(() => expect(notify).toHaveBeenCalled());
    expect(notify.mock.calls[0]?.[0]).toMatchObject({ tone: "danger", message: "A session is recording." });
  });
});
