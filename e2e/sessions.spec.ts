import { expect, test, type Page } from "@playwright/test";

// Phase 6a screens at 1536x864: Sessions (mixed, empty, error), the Start Session dialog opened from a row, the Record
// screen's tabs and Speed row, and the Settings backup card. The screenshots go to test-results by default; the
// evidence run sets WB_SCREENSHOT_DIR=docs/evidence/phase-6/screenshots (a script writes them, nobody edits them).
const SHOTS = process.env.WB_SCREENSHOT_DIR ?? "test-results/screenshots";
const CAP = "profile=present&capability=tier-c-low";

function watchRequests(page: Page): string[] {
  const remote: string[] = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.hostname !== "localhost" && url.protocol !== "data:") remote.push(req.url());
  });
  return remote;
}

async function fontsReady(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

test("Sessions screen with a mixed day (screenshot)", async ({ page }) => {
  const remote = watchRequests(page);
  await page.goto(`/e2e/index.html?${CAP}&sessions=mixed`);
  await expect(page.getByRole("heading", { level: 1, name: "Sessions" })).toBeVisible();
  await expect(page.getByText("Transcribing", { exact: true })).toBeVisible();
  await expect(page.getByText("Transcribed", { exact: true })).toBeVisible();
  await expect(page.getByText("Recorded", { exact: true })).toBeVisible();
  await expect(page.getByText("Needs Recovery", { exact: true })).toBeVisible();
  await expect(page.getByText("Faster machine").first()).toBeVisible();
  // Parallel Track Sessions I is one line per hall.
  await expect(page.getByText("Seminar Hall B")).toBeVisible();
  await expect(page.getByText("Seminar Hall C")).toBeVisible();
  await expect(page.getByText("Other sessions")).toBeVisible();
  // Registration, Networking Tea and Lunch are not transcribed: "Not recorded", no Start button (owner's decision A).
  await expect(page.getByText("Not recorded", { exact: true })).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Start recording: Lunch" })).toHaveCount(0);
  await fontsReady(page);
  await page.screenshot({ path: `${SHOTS}/sessions-day1-mixed.png` });
  expect(remote).toEqual([]);
});

test("Sessions screen: recordings from other dates have their own tab (screenshot)", async ({ page }) => {
  const remote = watchRequests(page);
  await page.goto(`/e2e/index.html?${CAP}&sessions=dates`);
  await page.getByRole("tab", { name: /Other dates/ }).click();
  await expect(page.getByText("Hall Dry Run", { exact: true })).toBeVisible();
  await expect(page.getByText("Microphone Test", { exact: true })).toBeVisible();
  await expect(page.getByText(/20 Jan.*2027/)).toBeVisible();
  await expect(page.getByText(/13 Dec.*2026/)).toBeVisible();
  await expect(page.getByText("Date unknown", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Start recording:/ })).toHaveCount(0);
  await fontsReady(page);
  // Finished, not mid-way: the tab underline moves with a transition.
  await page.screenshot({ path: `${SHOTS}/sessions-other-dates.png`, animations: "disabled" });
  expect(remote).toEqual([]);
});

test("Sessions screen with an empty recordings folder (screenshot)", async ({ page }) => {
  await page.goto(`/e2e/index.html?${CAP}`);
  await expect(page.getByText(/No recordings are in the recordings folder yet/)).toBeVisible();
  await expect(page.getByText("Not Started", { exact: true }).first()).toBeVisible();
  await fontsReady(page);
  await page.screenshot({ path: `${SHOTS}/sessions-empty.png` });
});

test("Sessions screen when the folder cannot be read (screenshot)", async ({ page }) => {
  await page.goto(`/e2e/index.html?${CAP}&sessions=error`);
  await expect(page.getByRole("alert").getByText(/could not be read/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Try Again" })).toBeVisible();
  await expect(page.getByText("Unknown", { exact: true }).first()).toBeVisible();
  await fontsReady(page);
  await page.screenshot({ path: `${SHOTS}/sessions-error.png` });
});

test("Start Session dialog opened from a row carries that row's title and hall (screenshot)", async ({
  page,
}) => {
  const remote = watchRequests(page);
  await page.goto(`/e2e/index.html?${CAP}`);
  await page.getByRole("button", { name: "Start recording: Inaugural Session & Inaugural Keynote" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel(/Session title/)).toHaveValue("Inaugural Session & Inaugural Keynote");
  await expect(dialog.getByLabel(/Hall/)).toHaveValue("Auditorium");
  await expect(dialog.getByRole("radio", { name: /Devanagari/ })).toBeChecked();
  await fontsReady(page);
  await page.screenshot({ path: `${SHOTS}/start-dialog-from-row.png` });
  // The Urdu choice in the same dialog (the programme lists no Urdu row, so the script is picked here).
  await dialog
    .getByText(/Nastaliq/)
    .first()
    .click();
  await expect(dialog.locator('[lang="ur"][dir="rtl"]')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/start-dialog-from-row-nastaliq.png` });
  expect(remote).toEqual([]);
});

test("Record screen: the Speed row is one line and the tabs carry counts (screenshot)", async ({ page }) => {
  await page.goto(`/e2e/index.html?${CAP}&state=recording&queue=busy`);
  await expect(page.getByRole("tab", { name: /^Transcript\s*\d+$/ })).toBeVisible();
  await expect(page.getByRole("tab", { name: /^Bookmarks\s*0$/ })).toBeVisible();
  const speed = page.getByText(/^EN\s.*HI\s/);
  await expect(speed).toBeVisible();
  const box = await speed.boundingBox();
  // The side card is narrow: before the fix the third language made the row wrap onto a second line.
  expect(box?.height ?? 999).toBeLessThanOrEqual(24);
  await fontsReady(page);
  await page.screenshot({ path: `${SHOTS}/record-tabs-and-speed.png` });
});

async function openSettings(page: Page, query: string) {
  await page.setViewportSize({ width: 1536, height: 1100 });
  await page.goto(`/e2e/index.html?${CAP}&${query}`);
  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
}

test("Settings backup check: every file matches (screenshot)", async ({ page }) => {
  const remote = watchRequests(page);
  await openSettings(page, "backup=match");
  await page.getByRole("button", { name: "Check Backup" }).click();
  await expect(page.getByText("All files match")).toBeVisible();
  await fontsReady(page);
  await page.screenshot({ path: `${SHOTS}/settings-backup-match.png` });
  expect(remote).toEqual([]);
});

test("Settings backup check: differences are listed (screenshot)", async ({ page }) => {
  await openSettings(page, "backup=diff");
  await page.getByRole("button", { name: "Check Backup" }).click();
  await expect(page.getByText("2 files differ")).toBeVisible();
  await expect(page.getByText("Missing in backup")).toBeVisible();
  await fontsReady(page);
  await page.screenshot({ path: `${SHOTS}/settings-backup-differences.png` });
});

test("Settings backup check: a recording that starts stops the check and no match is claimed", async ({
  page,
}) => {
  await openSettings(page, "backup=stopped");
  await page.getByRole("button", { name: "Check Backup" }).click();
  await expect(page.getByText("stopped: a recording started")).toBeVisible();
  await expect(page.getByText("All files match")).toHaveCount(0);
});
