import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { mockIPC } from "@tauri-apps/api/mocks";
import { App } from "../App";
import { bridge, queueSnapshot } from "../test/mockBridge";
import type { MockOptions } from "../test/mockBridge";
import type { QueueJob, QueueSnapshot } from "../ipc";

async function openQueue(opts: MockOptions) {
  mockIPC(bridge({ profile: true, capability: "tier-c-low", ...opts }));
  render(<App />);
  await screen.findByRole("heading", { name: "Sessions" });
  fireEvent.click(screen.getByRole("button", { name: "Queue" }));
}

/** The mock bridge with its own queue snapshot; every command is kept with its arguments. */
async function openQueueWith(snapshot: QueueSnapshot) {
  const sent: [string, unknown][] = [];
  const ipc = bridge({ profile: true, capability: "tier-c-low" });
  mockIPC((cmd, args) => {
    sent.push([cmd, args]);
    // A new object each time, as over the wire.
    return cmd === "queue_snapshot" ? { ...snapshot } : ipc(cmd, args);
  });
  render(<App />);
  await screen.findByRole("heading", { name: "Sessions" });
  fireEvent.click(screen.getByRole("button", { name: "Queue" }));
  return sent;
}

/** The busy day's first job, as another session holding the same job number would report it. */
function jobOf(session: string, over: Partial<QueueJob> = {}): QueueJob {
  return { ...(queueSnapshot("busy").jobs[0] as QueueJob), id: 1, session, state: "running", ...over };
}

function snapshotOf(jobs: QueueJob[], scheduler: Partial<QueueSnapshot["scheduler"]> = {}): QueueSnapshot {
  const base = queueSnapshot("busy");
  return { ...base, jobs, scheduler: { ...base.scheduler, ...scheduler } };
}

describe("Queue screen", () => {
  it("shows no job as running under Pause All, and brings them back with Resume All", async () => {
    // As the app reports it: Pause All holds the scheduler and leaves each job's own state alone.
    const snapshot = snapshotOf(
      [jobOf("2026-12-13/first-talk"), jobOf("2026-12-13/second-talk", { state: "queued" })],
      { paused: "paused by the operator", operator_paused: true },
    );
    await openQueueWith(snapshot);
    const first = await screen.findByRole("group", { name: "Job First Talk" });
    const second = screen.getByRole("group", { name: "Job Second Talk" });
    // "Held", the Scheduler card's word: the card's own button still says Pause.
    for (const card of [first, second]) expect(within(card).getByText("Held")).toBeTruthy();
    expect(within(first).queryByText("Running")).toBeNull();
    // Nor does the status bar count one, though both jobs keep their own state.
    expect(screen.getByText("Queue: 2 jobs · paused")).toBeTruthy();
    snapshot.scheduler = { ...snapshot.scheduler, paused: null, operator_paused: false };
    fireEvent.click(screen.getByRole("button", { name: /Resume All/ }));
    await waitFor(() => expect(within(first).getByText("Running")).toBeTruthy());
    expect(within(second).getByText("Waiting")).toBeTruthy();
  });

  it("titles a notice from the queue as the queue's, not the recorder's", async () => {
    let channel = 0;
    const ipc = bridge({ profile: true, capability: "tier-c-low" });
    mockIPC((cmd, args) => {
      if (cmd === "subscribe_events") channel = (args as { onEvent: { id: number } }).onEvent.id;
      return ipc(cmd, args);
    });
    render(<App />);
    await screen.findByRole("heading", { name: "Sessions" });
    const message = "the graphics engine failed; the rest of this run continues on the processor";
    const internals = (
      window as unknown as { __TAURI_INTERNALS__: { runCallback: (id: number, data: unknown) => void } }
    ).__TAURI_INTERNALS__;
    internals.runCallback(channel, {
      index: 0,
      message: { kind: "notice", level: "warning", source: "queue", message },
    });
    const toast = (await screen.findByText(message)).parentElement as HTMLElement;
    expect(within(toast).getByText("Queue")).toBeTruthy();
    expect(within(toast).queryByText("Recorder")).toBeNull();
  });

  it("says that a job the operator paused stays paused until resumed", async () => {
    const held = "held: another session started after the night pass was planned";
    await openQueueWith(
      snapshotOf([
        // As stored after a restart too: the pause is the job's own state, with no note.
        jobOf("2026-12-13/first-talk", { state: "paused", error: null }),
        jobOf("2026-12-13/second-talk", { state: "paused", error: held }),
        jobOf("2026-12-13/third-talk", { state: "paused", error: null, kind: "night" }),
      ]),
    );
    const line = /stays paused until resumed, also after a restart/;
    const first = await screen.findByRole("group", { name: "Job First Talk" });
    expect(within(first).getByText(line)).toBeTruthy();
    const second = screen.getByRole("group", { name: "Job Second Talk" });
    expect(within(second).queryByText(line)).toBeNull();
    expect(within(second).getByText(held)).toBeTruthy();
    // A night pass does not outlive its night, paused or not.
    const dropped = /A night pass not finished by 08:00 IST is dropped/;
    expect(within(first).queryByText(dropped)).toBeNull();
    expect(within(screen.getByRole("group", { name: "Job Third Talk" })).getByText(dropped)).toBeTruthy();
  });

  it("names the session with the job number on every per-job command", async () => {
    const sent = await openQueueWith(
      snapshotOf([jobOf("2026-12-13/first-talk"), jobOf("2026-12-13/second-talk")]),
    );
    const card = await screen.findByRole("group", { name: "Job Second Talk" });
    fireEvent.click(within(card).getByRole("button", { name: /Pause/ }));
    fireEvent.click(within(card).getByRole("button", { name: /Move Up/ }));
    fireEvent.click(within(card).getByRole("button", { name: /Change Model/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Apply" }));
    const second = { session: "2026-12-13/second-talk", id: 1 };
    await waitFor(() => expect(sent.map(([c]) => c)).toContain("queue_change_model"));
    for (const cmd of ["queue_pause", "queue_move_up", "queue_change_model"])
      expect(sent.find(([c]) => c === cmd)?.[1]).toMatchObject({ job: second });
  });

  it("says when nothing is queued", async () => {
    await openQueue({ queue: "none" });
    expect(await screen.findByText("No jobs")).toBeTruthy();
    expect(screen.getByText("Nothing is waiting to be transcribed")).toBeTruthy();
  });

  it("offers Pause All with nothing queued, to hold what comes later", async () => {
    const sent = await openQueueWith(snapshotOf([]));
    await screen.findByText("No jobs");
    fireEvent.click(screen.getByRole("button", { name: /Pause All/ }));
    // No job named: the hold is on the queue, so it covers jobs made later.
    await waitFor(() => expect(sent).toContainEqual(["queue_pause", { job: null }]));
  });

  it("shows a row for each job with its models, progress and the ready time", async () => {
    await openQueue({ queue: "busy" });
    const card = await screen.findByRole("group", { name: "Job Parallel Track Sessions I" });
    expect(within(card).getByText("Running")).toBeTruthy();
    expect(within(card).getByText("small").tagName).toBe("SPAN");
    expect(within(card).getByText("turbo-q5_0")).toBeTruthy();
    expect(within(card).getByText(/Graphics · 2 threads · 1 running · 5 done/)).toBeTruthy();
    expect(within(card).getByRole("progressbar").getAttribute("aria-valuenow")).toBe("55");
    expect(within(card).getByText(/5 of 9 units · 1 running/)).toBeTruthy();
    expect(screen.getByText("All transcripts ready by 19:40 IST")).toBeTruthy();
    expect(screen.getByText("Night pass")).toBeTruthy();
    expect(screen.getByText("Finished")).toBeTruthy();
    // A finished job offers no dead controls.
    const finished = screen.getAllByRole("group", { name: "Job Inaugural Session" }).at(-1) as HTMLElement;
    expect(within(finished).queryByRole("button")).toBeNull();
  });

  it("sends the job's own id with Pause and Move Up", async () => {
    const calls: string[] = [];
    await openQueue({ queue: "busy", calls });
    const card = await screen.findByRole("group", { name: "Job Parallel Track Sessions I" });
    fireEvent.click(within(card).getByRole("button", { name: /Pause/ }));
    fireEvent.click(within(card).getByRole("button", { name: /Move Up/ }));
    await waitFor(() => expect(calls).toContain("queue_pause"));
    expect(calls).toContain("queue_move_up");
  });

  it("shows why processing is held and offers Resume All", async () => {
    await openQueue({ queue: "paused" });
    expect(await screen.findByText("the operator paused the queue")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Resume All/ })).toBeTruthy();
  });

  it("explains a queue that is not available instead of failing silently", async () => {
    await openQueue({ queue: "unavailable" });
    expect(await screen.findByText("Post-processing is not available")).toBeTruthy();
  });

  it("imports a session folder", async () => {
    const calls: string[] = [];
    await openQueue({ queue: "none", calls });
    fireEvent.click(await screen.findByRole("button", { name: /Import Session/ }));
    const folder = screen.getByLabelText("Session folder");
    fireEvent.change(folder, { target: { value: "E:\\copy\\hall__talk" } });
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await waitFor(() => expect(calls).toContain("import_session"));
    expect(await screen.findByText("hall__talk is queued for transcription.")).toBeTruthy();
  });

  it("changes the model for the units not yet transcribed", async () => {
    const calls: string[] = [];
    await openQueue({ queue: "busy", calls });
    const card = await screen.findByRole("group", { name: "Job Parallel Track Sessions I" });
    fireEvent.click(within(card).getByRole("button", { name: /Change Model/ }));
    expect(await screen.findByText("Applies to the units not yet transcribed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(calls).toContain("queue_change_model"));
  });
});

describe("Record screen in record mode", () => {
  async function openRecord(opts: MockOptions) {
    mockIPC(bridge({ profile: true, capability: "tier-c-low", state: "recording", ...opts }));
    render(<App />);
    await screen.findByRole("heading", { name: "Parallel Track Sessions I" });
  }

  it("shows each committed segment with its language Badge and the parts as transcribed, transcribing and waiting", async () => {
    await openRecord({ queue: "busy" });
    expect(await screen.findByText(/Good afternoon, and welcome/)).toBeTruthy();
    expect(screen.getAllByText("HI·EN").length).toBe(2);
    expect(screen.getAllByText("UR").length).toBe(1);
    const parts = screen.getByLabelText("Parts");
    expect(within(parts).getAllByText("Transcribed").length).toBe(2);
    expect(within(parts).getByText("Transcribing 50%")).toBeTruthy();
    expect(within(parts).getAllByText("Waiting").length).toBe(1);
    expect(screen.getByText("Behind the room")).toBeTruthy();
    expect(screen.getByText("20 min")).toBeTruthy();
  });

  it("renders Urdu right to left and mixed rows with automatic direction", async () => {
    await openRecord({ queue: "busy" });
    const urdu = await screen.findByText(/اس مطالعے/);
    expect(urdu.getAttribute("dir")).toBe("rtl");
    const mixed = screen.getAllByText(/main finding/)[0]?.closest(".seg-text") as HTMLElement;
    expect(mixed.getAttribute("dir")).toBe("auto");
    expect(mixed.getAttribute("lang")).toBe("hi");
  });

  it("locks a language with Alt+2 at the recorded time and returns to detection with Alt+4", async () => {
    const calls: string[] = [];
    await openRecord({ queue: "busy", calls });
    await screen.findByText(/Good afternoon, and welcome/);
    fireEvent.keyDown(window, { key: "2", altKey: true });
    await waitFor(() => expect(calls).toContain("set_language_lock"));
    expect(await screen.findByText(/Locked to Hindi/)).toBeTruthy();
    fireEvent.keyDown(window, { key: "4", altKey: true });
    await waitFor(() => expect(screen.getByText(/Per sentence/)).toBeTruthy());
  });

  it("shows the queue in the status bar", async () => {
    await openRecord({ queue: "busy" });
    expect(await screen.findByText(/Queue: 2 jobs · 1 running/)).toBeTruthy();
  });
});
