/**
 * Tests for backup and restore: nothing is lost on the way, keys never leave,
 * bad files change nothing, and a restore can be undone.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_PROFILE } from "@draftline/shared";
import { createApp } from "../src/app.js";
import { createStore } from "../src/store.js";

const HOST = { host: "127.0.0.1:8787" };
const PDF = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0, 255, 128]);

const appFor = (store: ReturnType<typeof createStore>) =>
  createApp({
    store,
    ai: { parseResume: vi.fn(), generate: vi.fn() as never },
    hasEnvClaudeKey: () => false,
  });

/** A database with something in every table. */
function filledStore() {
  const store = createStore(":memory:");
  store.saveProfile({
    ...EMPTY_PROFILE,
    contact: { ...EMPTY_PROFILE.contact, fullName: "Zoë Tester" },
  });
  store.saveResumeFile("zoe.pdf", PDF);
  store.saveGeneralResume({
    content: {
      template: "modern", target: "", headline: "Tester", summary: "", roles: [], projectIds: [], skills: [],
    },
    sources: [],
    note: "",
  });
  store.createAnswer({ question: "Editor?", answer: "Vim", category: "general" });
  const job = store.upsertJob({
    url: "https://jobs.example.com/1",
    title: "Engineer",
    company: "Acme, Inc.",
    location: "Remote",
    description: "Build things.",
  });
  store.saveJobAnalysis(
    job.id,
    { title: "", company: "", location: "" },
    { summary: "", mustHaves: [], niceToHaves: [], score: 81.5, verdict: "", strengths: [], gaps: [] },
  );
  store.updateTracking(job.id, { status: "applied", notes: 'Said "hi"\nTwice' });
  store.saveDocumentDraft(job.id, "cover_letter", { content: { body: "Hello" }, sources: [], note: "" });
  store.approveDocument(job.id, "cover_letter", "letter.pdf", PDF);
  store.saveDiscoveryPreferences({
    keywords: ["engineer"], exclude: [], locations: [], useAi: false, refreshMinutes: 60,
  });
  const source = store.addSource("lever", "acme", "https://jobs.lever.co/acme");
  store.upsertDiscovered(source.id, {
    url: "https://jobs.lever.co/acme/2", title: "Dev", company: "Acme", location: "",
    description: "", postedAt: null, ruleScore: 5, matchedSkills: ["SQL"],
  });
  store.setAiScore(store.listDiscovered()[0]!.id, 72.5, "Good match");
  const search = store.addSearch("Engineer", "Berlin");
  store.setSearchRun(search.id, "remotive");
  store.saveAiConfig({
    provider: "openai_compatible", baseUrl: "https://ai.example.com/v1", model: "m", apiKey: "ai-secret",
  });
  store.saveSearchSettings({
    remotive: true, arbeitnow: true,
    adzuna: { enabled: false, country: null, appId: "id-secret", appKey: "key-secret" },
    brave: { enabled: false, apiKey: "brave-secret" },
  });
  return store;
}

const tablesOf = (text: string) => JSON.parse(text).tables;

describe("backup and restore", () => {
  let source: ReturnType<typeof createStore>;
  let text: string;
  beforeEach(() => {
    source = filledStore();
    text = source.createBackup();
  });

  it("covers every table and leaves out all keys", () => {
    for (const [table, rows] of Object.entries(tablesOf(text))) {
      expect(rows, table).not.toHaveLength(0);
    }
    expect(text).not.toContain("secret");
  });

  it("restores everything exactly, and keeps this computer's own keys", () => {
    const target = createStore(":memory:");
    target.saveAiConfig({ provider: "anthropic", baseUrl: "", model: "", apiKey: "mine" });
    target.restoreBackup(text);
    expect(tablesOf(target.createBackup())).toEqual(tablesOf(text));
    expect(Buffer.from(target.getResumeFile()!.data)).toEqual(PDF);
    expect(target.getAiConfig()).toMatchObject({ provider: "anthropic", apiKey: "mine" });
    // New rows still work after ids were restored.
    target.updateTracking(target.listJobs()[0]!.id, { status: "interviewing" });
    expect(target.listEvents(target.listJobs()[0]!.id)[0]!.text).toContain("Interviewing");
  });

  it("undoes a restore, and can undo that again", () => {
    const target = createStore(":memory:");
    target.createAnswer({ question: "Mine?", answer: "Yes", category: "general" });
    const before = tablesOf(target.createBackup());
    expect(target.undoRestore()).toBe(false);
    target.restoreBackup(text);
    expect(target.getBackupInfo().restoredAt).not.toBeNull();
    expect(target.undoRestore()).toBe(true);
    expect(tablesOf(target.createBackup())).toEqual(before);
    target.undoRestore();
    expect(tablesOf(target.createBackup())).toEqual(tablesOf(text));
  });

  it("fills in columns that didn't exist when the backup was made", () => {
    const old = JSON.parse(text);
    delete old.tables.jobs[0].notes;
    const target = createStore(":memory:");
    target.restoreBackup(JSON.stringify(old));
    expect(target.listJobs()[0]!.notes).toBe("");
  });

  it("restores backups made before the Resume tab existed", () => {
    const old = JSON.parse(text);
    delete old.tables.general_resume;
    const target = createStore(":memory:");
    target.restoreBackup(JSON.stringify(old));
    expect(target.getGeneralResume()).toBeNull();
    expect(target.getProfile().contact.fullName).toBe("Zoë Tester");
  });

  type Editable = { version: number; tables: Record<string, Array<Record<string, unknown>>> };
  it.each<[string, RegExp, (backup: Editable) => void]>([
    ["a newer version", /newer version/, (b) => (b.version = 99)],
    ["an unknown table", /newer version/, (b) => (b.tables.ai_settings = [])],
    ["an unknown column", /newer version/, (b) => (b.tables.jobs![0]!["x) --"] = 1)],
    ["a missing table", /damaged/, (b) => delete b.tables.jobs],
    ["a missing value", /damaged/, (b) => delete b.tables.jobs![0]!.title],
    ["a wrong type", /damaged/, (b) => (b.tables.answers![0]!.answer = 5)],
    ["a broken profile", /damaged/, (b) => (b.tables.profile![0]!.data = "{}")],
    ["an unknown status", /damaged/, (b) => (b.tables.jobs![0]!.status = "hired")],
    ["a script address", /damaged/, (b) => (b.tables.jobs![0]!.url = "javascript:alert(1)")],
    ["a repeated row", /damaged/, (b) => b.tables.jobs!.push(b.tables.jobs![0]!)],
  ])("refuses %s and changes nothing", (_name, message, edit) => {
    const backup = JSON.parse(text);
    edit(backup);
    const target = createStore(":memory:");
    const before = tablesOf(target.createBackup());
    expect(() => target.restoreBackup(JSON.stringify(backup))).toThrow(message);
    expect(tablesOf(target.createBackup())).toEqual(before);
    expect(target.getBackupInfo().restoredAt).toBeNull();
  });

  it("works through the API: download, check, restore, undo", async () => {
    const res = await appFor(source).request("/api/backup", { headers: HOST });
    expect(res.headers.get("content-disposition")).toMatch(/attachment; filename="draftline-backup-.*\.json"/);
    const file = await res.text();

    const target = createStore(":memory:");
    const app = appFor(target);
    const post = (path: string, body?: string) =>
      app.request(`/api/backup/${path}`, { method: "POST", headers: HOST, body });

    expect(await (await post("check", file)).json()).toMatchObject({
      name: "Zoë Tester", resume: "zoe.pdf", answers: 1, applications: 1, documents: 1, searches: 2,
    });
    expect(target.listJobs()).toHaveLength(0);
    expect((await post("undo")).status).toBe(404);
    expect((await post("restore", "hello")).status).toBe(400);
    expect((await post("restore", file)).status).toBe(200);
    expect(target.listJobs()).toHaveLength(1);
    expect((await (await post("undo")).json()).current.applications).toBe(0);
  });
});

describe("applications CSV", () => {
  it("quotes cells and stops websites' text running as formulas", async () => {
    const store = filledStore();
    store.upsertJob({
      url: "https://x.example.com/2", title: '=HYPERLINK("http://evil")', company: "@x", location: "", description: "d",
    });
    const res = await appFor(store).request("/api/applications.csv", { headers: HOST });
    const csv = Buffer.from(await res.arrayBuffer()).toString("utf8");
    expect(csv.startsWith("\uFEFFCompany,Job title,")).toBe(true);
    expect(csv).toContain('"Acme, Inc.",Engineer,Remote,Applied,');
    expect(csv).toContain('81.5,"Said ""hi""\nTwice",https://jobs.example.com/1,');
    expect(csv).toContain(`'@x,"'=HYPERLINK(""http://evil"")"`);
  });
});
