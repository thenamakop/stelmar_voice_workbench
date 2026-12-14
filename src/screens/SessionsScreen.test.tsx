import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { mockIPC } from "@tauri-apps/api/mocks";
import { useQueue } from "../queue/useQueue";
import { useRecorder } from "../recording/useRecorder";
import type { SessionRow } from "../ipc";
import type { ProgrammeSession } from "../sessions/view";
import { useCapability } from "../system/useCapability";
import { bridge } from "../test/mockBridge";
import type { MockOptions } from "../test/mockBridge";
import { SessionsScreen } from "./SessionsScreen";

const PROGRAMME: ProgrammeSession[] = [
  {
    id: "d1-urdu",
    day: "Day 1",
    date: "2027-02-08",
    start: "10:00",
    end: "11:00",
    kind: "Talk",
    title: "Urdu Poetry Hour",
    venue: "Audi 2",
    transcribe: true,
    languages: ["en", "ur"],
  },
  {
    id: "d1-hindi",
    day: "Day 1",
    date: "2027-02-08",
    start: "11:00",
    end: "12:00",
    kind: "Talk",
    title: "Hindi Panel",
    venue: "Audi 3",
    transcribe: true,
    languages: ["en", "hi"],
  },
  {
    id: "d1-parallel",
    day: "Day 1",
    date: "2027-02-08",
    start: "14:00",
    end: "15:00",
    kind: "Talk",
    title: "Parallel Track",
    venue: "Seminar Halls",
    transcribe: true,
    languages: ["en", "hi"],
    parallel: true,
  },
  {
    id: "d1-lunch",
    day: "Day 1",
    date: "2027-02-08",
    start: "13:00",
    end: "14:00",
    kind: null,
    title: "Lunch",
    venue: "Courtyard",
    transcribe: false,
  },
];

function row(over: Partial<SessionRow>): SessionRow {
  return {
    dir: "D:\\rec\\2027-02-08\\x",
    name: "2027-02-08/x",
    programme_id: null,
    title: "x",
    hall: null,
    scheduled: null,
    date_ist: "2027-02-08",
    opened_at: "2027-02-08T10:00:03+05:30",
    closed_at: "2027-02-08T11:00:00+05:30",
    expected_languages: ["en", "hi"],
    script: "devanagari",
    mode: "record_post",
    audio_ms: 3_600_000,
    parts: 6,
    state: "transcribed",
    rolling_cursor_ms: 3_600_000,
    night: null,
    faster_machine: null,
    error: null,
    ...over,
  };
}

function Harness({ onNavigate = () => {} }: { onNavigate?: () => void }) {
  const notify = vi.fn();
  const recorder = useRecorder(notify);
  const capability = useCapability(recorder.subscribeCheck, notify);
  const queue = useQueue(recorder.subscribeQueue, notify);
  return (
    <SessionsScreen
      recorder={recorder}
      capability={capability}
      queue={queue}
      notify={notify}
      onNavigate={onNavigate}
      programme={PROGRAMME}
    />
  );
}

/** Mounts the screen over the mock bridge; `started` collects the arguments of every start_recording. */
function mount(opts: MockOptions = {}, onNavigate?: () => void) {
  const handler = bridge({ capability: "tier-c-low", state: "idle", calls: [], ...opts });
  const started: unknown[] = [];
  mockIPC((cmd, args) => {
    if (cmd === "start_recording") started.push(args);
    return handler(cmd, args);
  });
  const view = render(<Harness onNavigate={onNavigate} />);
  return { started, view };
}

describe("Sessions: starting from a row", () => {
  it("opens the dialog on Urdu in Nastaliq for an Urdu row, with that row's title and hall", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Start recording: Urdu Poetry Hour" }));
    const dialog = await screen.findByRole("dialog");
    expect((within(dialog).getByLabelText(/Session title/) as HTMLInputElement).value).toBe(
      "Urdu Poetry Hour",
    );
    expect((within(dialog).getByLabelText(/Hall/) as HTMLInputElement).value).toBe("Audi 2");
    expect((within(dialog).getByRole("radio", { name: /Nastaliq/ }) as HTMLInputElement).checked).toBe(true);
    // The header of design/mockups/start-session.html: the title and the slot in IST under it.
    expect(within(dialog).getByText(/^\d\d [A-Z]{3} 2027 · \d\d:\d\d–\d\d:\d\d IST$/)).toBeTruthy();
    expect(within(dialog).getAllByText("Urdu Poetry Hour").length).toBeGreaterThan(0);
  });

  it("shows no slot line when New Session opens the dialog", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /New Session/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByText(/ IST$/)).toBeNull();
  });

  it("does not keep the previous row's languages when another row opens the dialog", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Start recording: Urdu Poetry Hour" }));
    const first = await screen.findByRole("dialog");
    expect((within(first).getByRole("radio", { name: /Nastaliq/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(first).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Start recording: Hindi Panel" }));
    const second = await screen.findByRole("dialog");
    expect((within(second).getByLabelText(/Session title/) as HTMLInputElement).value).toBe("Hindi Panel");
    expect((within(second).getByRole("radio", { name: /Devanagari/ }) as HTMLInputElement).checked).toBe(
      true,
    );
  });

  it("sends the programme id and the scheduled time, then goes to the Record screen", async () => {
    const navigate = vi.fn();
    const { started } = mount({}, navigate);
    fireEvent.click(await screen.findByRole("button", { name: "Start recording: Hindi Panel" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Start Recording" }));
    await waitFor(() => expect(started).toHaveLength(1));
    const request = (started[0] as { request: Record<string, unknown> }).request;
    expect(request.programme_id).toBe("d1-hindi");
    expect(request.scheduled).toBe("2027-02-08T11:00:00+05:30");
    expect(request.title).toBe("Hindi Panel");
    expect(request.expected_languages).toEqual(["en", "hi"]);
    await waitFor(() => expect(navigate).toHaveBeenCalled());
  });

  it("opens a parallel row with the Hall field empty", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Start recording: Parallel Track" }));
    const dialog = await screen.findByRole("dialog");
    expect((within(dialog).getByLabelText(/Hall/) as HTMLInputElement).value).toBe("");
  });

  it("New Session opens the dialog with the defaults", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /New Session/ }));
    const dialog = await screen.findByRole("dialog");
    expect((within(dialog).getByLabelText(/Session title/) as HTMLInputElement).value).toBe(
      "Unscheduled Session",
    );
    expect((within(dialog).getByRole("radio", { name: /Devanagari/ }) as HTMLInputElement).checked).toBe(
      true,
    );
  });

  it("switches every Start button off while a session is recording", async () => {
    mount({ state: "recording" });
    await waitFor(() => {
      const buttons = screen.getAllByRole("button", { name: /^Start recording:/ });
      expect(buttons.length).toBeGreaterThan(0);
      expect(buttons.every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
    });
    expect((screen.getByRole("button", { name: /New Session/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("Sessions: what the folder holds", () => {
  it("shows a status Badge per row, and Not Started where nothing was recorded", async () => {
    mount({
      sessions: [
        row({
          programme_id: "d1-hindi",
          title: "Hindi Panel",
          state: "transcribing",
          name: "2027-02-08/hindi",
        }),
      ],
    });
    expect(await screen.findByText("Transcribing")).toBeTruthy();
    expect(screen.getAllByText("Not Started").length).toBeGreaterThan(0);
  });

  // Owner's decision A (29 Nov 2026): an item the programme does not transcribe (Registration, Networking Tea, Lunch,
  // Poster Session) says "Not recorded" and has no Start button; New Session still covers an unplanned recording.
  it("shows Not recorded and no Start button for a programme item that is not transcribed", async () => {
    mount();
    expect(await screen.findByText("Not recorded")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start recording: Lunch" })).toBeNull();
    // The recorded items keep their Start buttons, and New Session is still there.
    expect(screen.getByRole("button", { name: "Start recording: Hindi Panel" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /New Session/ })).toBeTruthy();
    // Lunch is not "Not Started": nothing is expected of it.
    expect((await screen.findAllByText("Not Started")).length).toBe(2);
  });

  it("lists a parallel item's recordings one per hall", async () => {
    mount({
      sessions: [
        row({
          programme_id: "d1-parallel",
          title: "Parallel Track",
          hall: "Hall A",
          dir: "D:\\rec\\a",
          state: "transcribed",
        }),
        row({
          programme_id: "d1-parallel",
          title: "Parallel Track",
          hall: "Hall B",
          dir: "D:\\rec\\b",
          state: "recorded",
        }),
      ],
    });
    expect(await screen.findByText("Hall A")).toBeTruthy();
    expect(screen.getByText("Hall B")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start recording: Parallel Track" }).textContent).toContain(
      "Start in a Hall",
    );
  });

  it("lists a recording that matches no programme item under Other sessions", async () => {
    mount({ sessions: [row({ title: "Hallway Chat", programme_id: null })] });
    expect(await screen.findByText("Other sessions")).toBeTruthy();
    expect(screen.getByText("Hallway Chat")).toBeTruthy();
  });

  it("lists recordings from other dates under their own tab, newest first, with their status", async () => {
    mount({
      sessions: [
        row({
          dir: "a",
          title: "Mic Test",
          date_ist: "2026-12-13",
          opened_at: "2026-12-13T09:00:00+05:30",
          state: "recorded",
        }),
        row({
          dir: "b",
          title: "Hall Dry Run",
          date_ist: "2027-01-20",
          opened_at: "2027-01-20T15:00:00+05:30",
          state: "transcribed",
        }),
      ],
    });
    fireEvent.click(await screen.findByRole("tab", { name: /Other Dates/ }));
    const text = document.body.textContent ?? "";
    expect(text.indexOf("Hall Dry Run")).toBeGreaterThan(-1);
    expect(text.indexOf("Hall Dry Run")).toBeLessThan(text.indexOf("Mic Test"));
    expect(screen.getByText(/20 Jan.*2027/)).toBeTruthy();
    expect(screen.getByText(/13 Dec.*2026/)).toBeTruthy();
    expect(screen.getByText("Transcribed")).toBeTruthy();
    expect(screen.getByText("Recorded")).toBeTruthy();
    // The programme's items are not on this tab.
    expect(screen.queryByText("Urdu Poetry Hour")).toBeNull();
  });

  it("has no Other Dates tab while every recording is on a programme day", async () => {
    mount({ sessions: [row({ title: "Hallway Chat" })] });
    expect(await screen.findByText("Hallway Chat")).toBeTruthy();
    expect(screen.queryByRole("tab", { name: /Other Dates/ })).toBeNull();
  });

  it("puts a recording whose date cannot be read under Date unknown, with no time", async () => {
    mount({
      sessions: [
        row({ title: "damaged-folder", date_ist: "", opened_at: "", closed_at: null, state: "unknown" }),
      ],
    });
    fireEvent.click(await screen.findByRole("tab", { name: /Other Dates/ }));
    expect(screen.getByText("Date unknown")).toBeTruthy();
    expect(screen.getByText("damaged-folder").parentElement?.textContent).not.toContain("IST");
  });

  it("does not let a rehearsal mark its programme row: it is listed under Other Dates only", async () => {
    mount({
      sessions: [
        row({
          programme_id: "d1-hindi",
          title: "Hindi Panel rehearsal",
          state: "transcribed",
          date_ist: "2027-01-20",
          opened_at: "2027-01-20T15:00:00+05:30",
        }),
      ],
    });
    const tab = await screen.findByRole("tab", { name: /Other Dates/ });
    expect((await screen.findAllByText("Not Started")).length).toBe(2);
    expect(screen.queryByText("Transcribed")).toBeNull();
    expect(screen.queryByText("Hindi Panel rehearsal")).toBeNull();
    fireEvent.click(tab);
    expect(screen.getByText("Hindi Panel rehearsal")).toBeTruthy();
    expect(screen.getByText("Transcribed")).toBeTruthy();
  });

  it("marks the programme row with the same recording made on the item's own date", async () => {
    mount({ sessions: [row({ programme_id: "d1-hindi", title: "Hindi Panel", state: "transcribed" })] });
    expect(await screen.findByText("Transcribed")).toBeTruthy();
    expect(screen.getAllByText("Not Started")).toHaveLength(1);
    expect(screen.queryByRole("tab", { name: /Other Dates/ })).toBeNull();
  });

  it("shows no mode for a folder whose session.json cannot be read", async () => {
    mount({
      sessions: [
        row({
          title: "damaged-folder",
          date_ist: "",
          opened_at: "",
          closed_at: null,
          expected_languages: [],
          state: "unknown",
        }),
      ],
    });
    fireEvent.click(await screen.findByRole("tab", { name: /Other Dates/ }));
    expect(screen.getByText("damaged-folder")).toBeTruthy();
    expect(screen.queryByText("Record + post-process")).toBeNull();
  });

  it("says so when the recordings folder is empty", async () => {
    mount({ sessions: [] });
    expect(await screen.findByText(/No recordings are in the recordings folder yet/)).toBeTruthy();
  });

  it("keeps the programme and offers Try Again when the folder cannot be read", async () => {
    mount({ sessions: new Error("the recordings folder is gone") });
    expect(await screen.findByText(/recordings folder could not be read/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try Again" })).toBeTruthy();
    expect(screen.queryByText("Reading…")).toBeNull();
    expect(screen.getAllByText("Unknown").length).toBeGreaterThan(0);
    expect(screen.getByText("Urdu Poetry Hour")).toBeTruthy();
  });
});

describe("Sessions: refresh", () => {
  it("reads the folder only while the screen is shown", async () => {
    const calls: string[] = [];
    const { view } = mount({ calls, sessions: [] });
    await waitFor(() => expect(calls.filter((c) => c === "list_sessions").length).toBeGreaterThan(0));
    view.unmount();
    const seen = calls.filter((c) => c === "list_sessions").length;
    await new Promise((r) => setTimeout(r, 1200));
    expect(calls.filter((c) => c === "list_sessions").length).toBe(seen);
  });
});
