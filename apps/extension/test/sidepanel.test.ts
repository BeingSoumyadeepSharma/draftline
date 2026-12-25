// @vitest-environment jsdom
/**
 * Drives the real side panel with a fake page and a fake local server, to
 * check that saving an answer stores it and makes the question fillable.
 */
import { beforeAll, expect, it, vi } from "vitest";
import { EMPTY_PROFILE, type Answer } from "@draftline/shared";
import type { FieldDescriptor } from "../src/types";

const field = (label: string, extra: Partial<FieldDescriptor> = {}): FieldDescriptor => ({
  key: label,
  label,
  kind: "text",
  required: false,
  options: [],
  currentValue: "",
  ...extra,
});

let fields = [field("Favourite editor?"), field("When can you start?"), field("Best team?")];
let answers: Answer[] = [
  { id: "notice", question: "Notice period", answer: "", category: "logistics" },
];
const writes: Array<{ method: string; path: string; body: Record<string, string> }> = [];

const button = (text: string, within: ParentNode = document) =>
  [...within.querySelectorAll("button")].find((b) => b.textContent === text);
const row = (label: string) =>
  [...document.querySelectorAll<HTMLElement>(".row")].find((r) => r.textContent!.includes(label))!;

function type(box: HTMLTextAreaElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, value);
  box.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeAll(async () => {
  document.body.innerHTML = '<div id="root"></div>';
  const listener = { addListener: () => {}, removeListener: () => {} };
  vi.stubGlobal("chrome", {
    tabs: {
      query: async () => [{ id: 1 }],
      sendMessage: async () => ({
        site: "Lever",
        fields,
        job: { url: "https://jobs.lever.co/acme/1", title: "Dev", company: "Acme", location: "", description: "" },
      }),
      onActivated: listener,
      onUpdated: listener,
    },
    runtime: { onMessage: listener },
  });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const path = url.split("/api")[1]!;
    const method = init.method ?? "GET";
    if (path.startsWith("/answers") && method !== "GET") {
      const body = JSON.parse(init.body as string);
      writes.push({ method, path, body });
      const saved = { ...body, id: method === "PUT" ? path.split("/")[2] : `new${writes.length}` };
      answers =
        method === "PUT" ? answers.map((a) => (a.id === saved.id ? saved : a)) : [...answers, saved];
      return Response.json(saved);
    }
    if (path === "/answers") return Response.json(answers);
    if (path === "/profile") return Response.json(EMPTY_PROFILE);
    if (path === "/status") return Response.json({ aiConfigured: false });
    return Response.json(null);
  });
  await import("../src/sidepanel/main");
  await vi.waitFor(() => expect(row("Favourite editor?")).toBeTruthy());
});

it("saves what the user typed on the page as a new answer", async () => {
  // Typed after the panel scanned the page.
  fields = fields.map((f) => (f.label === "Favourite editor?" ? { ...f, currentValue: "Vim" } : f));
  button("Save an answer", row("Favourite editor?"))!.click();
  await vi.waitFor(() =>
    expect(row("Favourite editor?").querySelector("textarea")!.value).toBe("Vim"),
  );
  button("Save for next time", row("Favourite editor?"))!.click();
  await vi.waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({
    method: "POST",
    path: "/answers",
    body: { question: "Favourite editor?", answer: "Vim", category: "general" },
  });
});

it("fills in the blank entry on the same topic and ticks the question", async () => {
  button("Save an answer", row("When can you start?"))!.click();
  await vi.waitFor(() => expect(row("When can you start?").querySelector("textarea")).toBeTruthy());
  type(row("When can you start?").querySelector("textarea")!, "In a month");
  await vi.waitFor(() =>
    expect(button("Save for next time", row("When can you start?"))!.disabled).toBe(false),
  );
  button("Save for next time", row("When can you start?"))!.click();
  await vi.waitFor(() =>
    expect(row("When can you start?").querySelector<HTMLInputElement>("input")?.checked).toBe(true),
  );
  expect(writes[1]).toMatchObject({
    method: "PUT",
    path: "/answers/notice",
    body: { question: "Notice period", answer: "In a month" },
  });
});

it("asks before saving an answer that names the company", async () => {
  const ask = vi.fn(() => false);
  vi.stubGlobal("confirm", ask);
  button("Save an answer", row("Best team?"))!.click();
  await vi.waitFor(() => expect(row("Best team?").querySelector("textarea")).toBeTruthy());
  type(row("Best team?").querySelector("textarea")!, "The one at Acme");
  await vi.waitFor(() =>
    expect(button("Save for next time", row("Best team?"))!.disabled).toBe(false),
  );
  button("Save for next time", row("Best team?"))!.click();
  expect(ask).toHaveBeenCalledOnce();
  expect(writes).toHaveLength(2);
});

it("lists unsaved answers already on the page, and never overwrites another saved one", async () => {
  fields = [field("Hobby?", { currentValue: "Chess" })];
  button("Rescan")!.click();
  await vi.waitFor(() => expect(document.body.textContent).toContain("Answered on the page, not saved (1)"));
  // Meanwhile the same question is answered in the web app.
  answers = [...answers, { id: "h", question: "Hobby?", answer: "Go", category: "general" }];
  button("Save an answer", row("Hobby?"))!.click();
  await vi.waitFor(() => expect(button("Save for next time", row("Hobby?"))).toBeTruthy());
  button("Save for next time", row("Hobby?"))!.click();
  await vi.waitFor(() =>
    expect(document.querySelector('[role="alert"]')!.textContent).toContain("different saved answer"),
  );
  expect(writes).toHaveLength(2);
});
