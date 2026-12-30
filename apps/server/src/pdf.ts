/**
 * Builds the resume and cover letter PDFs with pdfkit (pure JavaScript, no
 * browser needed). Pages are A4 and use PDF's built-in fonts. This file decides
 * what a resume says; resume-templates.ts decides how it looks.
 *
 * A tailored resume's text comes from the profile itself, chosen by ids, so the
 * PDF can only contain what the user wrote or approved. The general resume
 * takes its facts from the profile too, with bullets the user may have reworded.
 *
 * Limitation: the built-in fonts cover Western European characters only.
 * Other scripts would need an embedded font.
 */
import PDFDocument from "pdfkit";
import type { CoverLetter, GeneralResume, Profile, TailoredResume } from "@draftline/shared";
import {
  drawResume,
  toBuffer,
  type ResumeEntry,
  type ResumeSection,
  type ResumeView,
} from "./resume-templates.js";

const MARGIN = 50;
const MUTED = "#555555";

function newDocument(title: string, author: string): PDFKit.PDFDocument {
  return new PDFDocument({
    size: "A4",
    margin: MARGIN,
    info: { Title: title, Author: author },
  });
}

const contactDetails = ({ contact }: Profile): string[] =>
  [contact.location, contact.email, contact.phone, ...contact.links.map((link) => link.url)].filter(
    Boolean,
  );

/** Name in large type, then location, email, phone and links on one line. */
function writeHeader(doc: PDFKit.PDFDocument, profile: Profile): void {
  const { contact } = profile;
  doc.font("Helvetica-Bold").fontSize(20).fillColor("black").text(contact.fullName || " ");
  const details = contactDetails(profile);
  if (details.length > 0) {
    doc.moveDown(0.2).font("Helvetica").fontSize(9.5).fillColor(MUTED).text(details.join("  ·  "));
  }
  doc.fillColor("black");
}

const dateRange = (start: string, end: string) =>
  [start, end].filter(Boolean).join(" – ");

/** What to print from the profile, with the wording already decided. */
type ResumeChoice = {
  headline: string;
  summary: string;
  roles: Array<{ roleId: string; bullets: string[] }>;
  projectIds: string[];
  skills: string[];
};

/** Turns the profile and a choice from it into sections for a template. */
function resumeView(profile: Profile, choice: ResumeChoice): ResumeView {
  const entry = (values: Partial<ResumeEntry>): ResumeEntry => ({
    title: "", place: "", dates: "", text: "", link: "", bullets: [], ...values,
  });
  const roles = choice.roles.flatMap(({ roleId, bullets }) => {
    const role = profile.experience.find((r) => r.id === roleId);
    if (!role) return [];
    return entry({
      title: [role.title, role.company].filter(Boolean).join(", "),
      place: role.location,
      dates: dateRange(role.startDate, role.endDate),
      bullets: bullets.map((b) => b.trim()).filter(Boolean),
    });
  });
  const projects = choice.projectIds.flatMap((id) => {
    const project = profile.projects.find((p) => p.id === id);
    return project
      ? [entry({ title: project.name, text: project.description, link: project.url })]
      : [];
  });
  const schools = profile.education.map((school) =>
    entry({
      title: [[school.degree, school.field].filter(Boolean).join(", "), school.school]
        .filter(Boolean)
        .join(" — "),
      dates: dateRange(school.startDate, school.endDate),
      text: school.details,
    }),
  );
  const sections: ResumeSection[] = [
    { title: "Summary", kind: "text", text: choice.summary },
    { title: "Experience", kind: "entries", entries: roles },
    { title: "Projects", kind: "entries", entries: projects },
    { title: "Education", kind: "entries", entries: schools },
    {
      title: "Certifications",
      kind: "list",
      items: profile.certifications.map((c) => [c.name, c.issuer, c.date].filter(Boolean).join(", ")),
    },
    { title: "Skills", kind: "words", items: choice.skills },
  ];
  return {
    name: profile.contact.fullName,
    headline: choice.headline,
    contact: contactDetails(profile),
    sections: sections.filter((section) => {
      if (section.kind === "text") return section.text !== "";
      return (section.kind === "entries" ? section.entries : section.items).length > 0;
    }),
  };
}

/** A resume tailored to one job, always in the Classic template. */
export async function renderResume(profile: Profile, spec: TailoredResume): Promise<Buffer> {
  const roles = spec.roles.map(({ roleId, bulletIds }) => {
    const role = profile.experience.find((r) => r.id === roleId);
    return {
      roleId,
      bullets: bulletIds.flatMap((id) => role?.bullets.find((b) => b.id === id)?.text ?? []),
    };
  });
  return drawResume(resumeView(profile, { ...spec, headline: "", roles }), "classic");
}

/** The general resume's text, before a template lays it out. */
export const generalResumeView = (profile: Profile, resume: GeneralResume): ResumeView =>
  resumeView(profile, {
    ...resume,
    roles: resume.roles.map(({ roleId, bullets }) => ({
      roleId,
      bullets: bullets.map((b) => b.text),
    })),
  });

export const renderGeneralResume = (profile: Profile, resume: GeneralResume): Promise<Buffer> =>
  drawResume(generalResumeView(profile, resume), resume.template);

export async function renderCoverLetter(
  profile: Profile,
  company: string,
  letter: CoverLetter,
  date = new Date(),
): Promise<Buffer> {
  const name = profile.contact.fullName;
  const doc = newDocument(`${name} cover letter`, name);
  writeHeader(doc, profile);

  doc
    .moveDown(1.5)
    .font("Helvetica")
    .fontSize(10.5)
    .text(date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }));
  doc.moveDown(1).text(company ? `Dear Hiring Team at ${company},` : "Dear Hiring Team,");

  for (const paragraph of letter.body.split(/\n\s*\n/)) {
    if (!paragraph.trim()) continue;
    doc.moveDown(0.8).text(paragraph.trim().replace(/\s*\n\s*/g, " "), { lineGap: 2, align: "left" });
  }

  doc.moveDown(1.2).text("Sincerely,").moveDown(0.3).text(name);
  return toBuffer(doc);
}

/** A file name like "Ada Lovelace - Resume - Acme.pdf", safe on any system. */
export function documentFileName(name: string, kind: "Resume" | "Cover letter", company: string): string {
  const safe = (text: string) =>
    text.replace(/[^\p{L}\p{N} .,&'-]+/gu, " ").replace(/\s+/g, " ").trim();
  return `${[safe(name) || "Draftline", kind, safe(company)].filter(Boolean).join(" - ")}.pdf`;
}
