/**
 * Tests for the general resume: what the AI may and may not change, how it
 * follows the profile, that every template's PDF can be read back, and the
 * write, edit and attach flow through the API. Uses a fake AI.
 */
import { extractText } from "unpdf";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_PROFILE, RESUME_TEMPLATES, type Profile } from "@draftline/shared";
import { createApp } from "../src/app.js";
import { cleanGeneralResume, resumeFromProfile, writeGeneralResume } from "../src/general-resume.js";
import { renderGeneralResume } from "../src/pdf.js";
import { checkResume } from "../src/resume-check.js";
import { printable } from "../src/resume-templates.js";
import { createStore } from "../src/store.js";

const profile: Profile = {
  ...EMPTY_PROFILE,
  contact: {
    fullName: "Ada Lovelace",
    email: "ada@example.com",
    phone: "+39 000",
    location: "Milano",
    links: [{ label: "Site", url: "https://ada.example.com/a-long-address/that-should-not-break" }],
  },
  experience: [
    {
      id: "r1", company: "Acme", title: "Engineer", location: "Milano", startDate: "2020", endDate: "Present",
      bullets: [
        { id: "b1", text: "Was responsible for a platform with 1,200 users" },
        { id: "b2", text: "Cut costs by 30%" },
      ],
    },
    {
      id: "r2", company: "Initech", title: "Intern", location: "", startDate: "2019", endDate: "2020",
      bullets: [{ id: "b3", text: "Wrote internal tools" }],
    },
  ],
  projects: [{ id: "p1", name: "Ledger", url: "", description: "Accounting" }],
  education: [
    { id: "e1", school: "Politecnico", degree: "MSc", field: "CS", startDate: "2017", endDate: "2019", details: "" },
  ],
  certifications: [{ id: "c1", name: "Cloud Architect", issuer: "AWS", date: "2023" }],
  skills: ["TypeScript", "Postgres"],
};

const request = { template: "classic", target: "" } as const;
const output = {
  headline: "Software Engineer",
  summary: "Engineer who builds platforms.",
  summarySourceIds: ["b1"],
  roles: [
    { roleId: "r1", bullets: [{ id: "b2", text: "Reduced costs 30%" }, { id: "b1", text: "Ran a platform for 1200 users" }] },
    { roleId: "r2", bullets: [{ id: "b3", text: "Built internal tools" }] },
  ],
  projectIds: ["p1", "nope"],
  skills: ["postgres", "Rust"],
  note: "Add results.",
};
const write = (reply: unknown, input: Parameters<typeof writeGeneralResume>[2] = request) => {
  const generate = vi.fn(async () => reply);
  return { generate, result: writeGeneralResume(generate as never, profile, input) };
};

describe("writing with AI", () => {
  it("keeps rewordings with their originals, and only real projects and skills", async () => {
    const { content, sources, note } = await write(output).result;
    expect(content.roles[0]!.bullets).toEqual([
      { id: "b2", text: "Reduced costs 30%", from: "Cut costs by 30%" },
      { id: "b1", text: "Ran a platform for 1200 users", from: "Was responsible for a platform with 1,200 users" },
    ]);
    expect(content.projectIds).toEqual(["p1"]);
    expect(content.skills).toEqual(["Postgres"]);
    expect(sources.map((s) => s.id)).toEqual(["b1"]);
    expect(note).toBe("Add results.");
  });

  it("keeps the user's wording when the AI adds a number, and says so", async () => {
    const { content, note } = await write({
      ...output,
      summary: "Engineer with 15 years of experience.",
      roles: [{ roleId: "r1", bullets: [{ id: "b2", text: "Cut costs by 45%" }, { id: "fake", text: "Won a prize" }] }],
    }).result;
    expect(content.roles[0]!.bullets.map((b) => b.text)).toEqual(["Cut costs by 30%"]);
    // A role the AI left out stays, in the profile's words.
    expect(content.roles[1]!.bullets.map((b) => b.text)).toEqual(["Wrote internal tools"]);
    expect(note).toContain("1 bullet,");
    expect(note).toContain("15 isn't in your profile");
  });

  it("sends the target role but not the email or phone number", async () => {
    const { generate, result } = write(output, { ...request, target: "Payments" });
    await result;
    const { user } = (generate.mock.calls[0] as unknown as [{ user: string }])[0];
    expect(user).toContain("Payments");
    expect(user).not.toContain("ada@example.com");
    expect(user).not.toContain("+39 000");
  });
});

describe("following the profile", () => {
  it("drops a rewording when its original changes, and adds new roles", () => {
    const saved = resumeFromProfile({ ...profile, experience: [profile.experience[0]!] }, request);
    saved.roles[0]!.bullets = [
      { id: "b1", text: "Ran a platform", from: "An older wording" },
      { id: "b2", text: "Saved 30%", from: "Cut costs by 30%" },
      { id: "gone", text: "Removed", from: "Removed" },
    ];
    const { roles } = cleanGeneralResume(profile, saved);
    expect(roles[0]!.bullets.map((b) => b.text)).toEqual([
      "Was responsible for a platform with 1,200 users",
      "Saved 30%",
    ]);
    expect(roles[1]!.bullets.map((b) => b.id)).toEqual(["b3"]);
  });
});

describe("templates and checks", () => {
  const check = async (person: Profile, template: (typeof RESUME_TEMPLATES)[number]) => {
    const resume = { ...resumeFromProfile(person, request), template };
    const pdf = await renderGeneralResume(person, resume);
    return { pdf, failed: (await checkResume(person, resume, pdf)).filter((c) => !c.ok).map((c) => c.text) };
  };

  it.each(RESUME_TEMPLATES)("%s can be read back completely", async (template) => {
    const { pdf, failed } = await check(profile, template);
    const { text } = await extractText(new Uint8Array(pdf), { mergePages: true });
    for (const part of ["Ada Lovelace", "Engineer, Acme", "2020 – Present", "Cloud Architect", "SKILLS"]) {
      expect(text).toContain(part);
    }
    expect(failed).toEqual(template === "sidebar" ? [expect.stringContaining("two columns")] : []);
  });

  it.each(RESUME_TEMPLATES)("%s copes with a long history and many skills", async (template) => {
    const long: Profile = {
      ...profile,
      experience: Array.from({ length: 25 }, (_, i) => ({ ...profile.experience[0]!, id: `x${i}`, company: `Company ${i}` })),
      skills: Array.from({ length: 300 }, (_, i) => `Skill number ${i}`),
    };
    const { failed } = await check(long, template);
    expect(failed.filter((t) => t.includes("read back"))).toEqual([]);
    expect(failed.some((t) => t.includes("pages long"))).toBe(true);
  });

  it("reports missing details and characters the font can't print", async () => {
    const { failed } = await check(
      {
        ...profile,
        contact: { ...profile.contact, phone: "" },
        summary: "प्रिया",
        experience: [{ ...profile.experience[0]!, endDate: "", bullets: [] }],
      },
      "classic",
    );
    const all = failed.join("\n");
    expect(all).toContain("phone number");
    expect(all).toContain("start or end date: Acme");
    expect(all).toContain("No bullets shown for Acme");
    expect(all).toContain("can't be printed");
  });

  it("swaps common symbols for ones the fonts have", () => {
    expect(printable("₹40 → ≥5 Łódź “ok”")).toEqual({ text: "Rs 40 -> >=5 Lódz “ok”", lost: [] });
  });
});

describe("general resume API", () => {
  const HOST = { host: "127.0.0.1:8787" };
  let store: ReturnType<typeof createStore>;
  let app: ReturnType<typeof createApp>;
  beforeEach(() => {
    store = createStore(":memory:");
    store.saveProfile(profile);
    app = createApp({
      store,
      ai: { parseResume: vi.fn(), generate: vi.fn(async () => output) as never },
      hasEnvClaudeKey: () => true,
    });
  });
  const call = (path = "", method = "GET", body?: unknown) =>
    app.request(`/api/general-resume${path}`, {
      method,
      headers: { ...HOST, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });

  it("goes from AI draft to edited and attached, and notices later changes", async () => {
    expect(await (await call()).json()).toBeNull();
    const written = await (await call("/write", "POST", request)).json();
    expect(written).toMatchObject({ attached: "no", content: { headline: "Software Engineer" } });

    const edited = await (
      await call("", "PUT", { ...written.content, template: "modern", summary: "My words." })
    ).json();
    expect(edited.content).toMatchObject({ template: "modern", summary: "My words." });

    expect((await call("/attach", "POST")).status).toBe(200);
    const file = store.getResumeFile()!;
    expect(file.name).toBe("Ada Lovelace - Resume.pdf");
    const { text } = await extractText(new Uint8Array(file.data), { mergePages: true });
    expect(text).toContain("My words.");
    expect((await (await call()).json()).attached).toBe("current");

    await new Promise((resolve) => setTimeout(resolve, 5));
    await call("", "PUT", edited.content);
    expect((await (await call()).json()).attached).toBe("outdated");

    await new Promise((resolve) => setTimeout(resolve, 5));
    store.saveResumeFile("other.pdf", Buffer.from("%PDF-"));
    expect((await (await call()).json()).attached).toBe("no");
  });

  it("starts from the profile's own text without AI", async () => {
    const view = await (await call("/write?ai=0", "POST", request)).json();
    expect(view.content.roles[0].bullets[0].text).toContain("Was responsible");
    const pdf = await call("/pdf?download=1");
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(pdf.headers.get("content-disposition")).toContain("attachment");
  });

  it("needs a profile, and a resume before editing or attaching", async () => {
    expect((await call("", "PUT", resumeFromProfile(profile, request))).status).toBe(404);
    expect((await call("/attach", "POST")).status).toBe(404);
    expect((await call("/pdf")).status).toBe(404);
    expect((await call("/write", "POST", { template: "fancy", target: "" })).status).toBe(400);
    store.saveProfile(EMPTY_PROFILE);
    expect((await call("/write", "POST", request)).status).toBe(400);
  });
});
