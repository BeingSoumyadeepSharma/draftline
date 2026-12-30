/**
 * Checks a finished resume PDF for the problems that trip up applicant tracking
 * systems (ATS). It reads the text back out of the PDF, as those systems do,
 * instead of trusting the layout.
 *
 * Every ATS is different, so passing these checks isn't a guarantee, and the
 * wording shown to the user must not claim one.
 */
import { extractText } from "unpdf";
import {
  RESUME_TEMPLATE_INFO,
  type GeneralResume,
  type Profile,
  type ResumeCheck,
} from "@draftline/shared";
import { generalResumeView } from "./pdf.js";
import { mapView, printable } from "./resume-templates.js";

const MAX_PAGES = 2;

/** Line breaks fall anywhere in a PDF, so compare without spaces. */
const squash = (text: string) => text.replace(/\s+/g, "").toLowerCase();

const list = (items: string[]) => [...new Set(items)].join(", ");

export async function checkResume(
  profile: Profile,
  resume: GeneralResume,
  pdf: Buffer,
): Promise<ResumeCheck[]> {
  const { text, totalPages } = await extractText(new Uint8Array(pdf), { mergePages: true });
  const found = squash(text);
  const lost: string[] = [];
  const view = mapView(generalResumeView(profile, resume), (value) => {
    const result = printable(value);
    lost.push(...result.lost);
    return result.text;
  });

  const expected = [
    view.name,
    ...view.contact,
    ...view.sections.flatMap((section) => {
      if (section.kind === "text") return [section.title, section.text];
      if (section.kind !== "entries") return [section.title, ...section.items];
      return [
        section.title,
        ...section.entries.flatMap((e) => [e.title, e.dates, e.text, ...e.bullets]),
      ];
    }),
  ].filter((value) => value.trim());
  const unread = expected.filter((value) => !found.includes(squash(value)));

  const { contact, experience } = profile;
  const missingContact = [
    ["email", contact.email],
    ["phone number", contact.phone],
    ["location", contact.location],
  ].flatMap(([label, value]) => (value!.trim() ? [] : [label!]));
  const undated = experience.filter((r) => !r.startDate.trim() || !r.endDate.trim());
  const nameOf = (role: Profile["experience"][number]) =>
    role.company || role.title || "an unnamed role";
  const empty = experience.filter(
    (role) =>
      !resume.roles.find((r) => r.roleId === role.id)?.bullets.some((b) => b.text.trim()),
  );

  const check = (ok: boolean, good: string, bad: string): ResumeCheck => ({
    ok,
    text: ok ? good : bad,
  });
  return [
    check(
      unread.length === 0,
      "All the text can be read from the PDF, under standard headings.",
      `Some text can't be read back from the PDF, starting with "${(unread[0] ?? "").slice(0, 60)}".`,
    ),
    check(
      RESUME_TEMPLATE_INFO[resume.template].atsFriendly,
      "The layout is a single column.",
      "This template has two columns, which some systems read in the wrong order. Use another template for online applications.",
    ),
    check(
      missingContact.length === 0,
      "Email, phone and location are there.",
      `Missing from your profile: ${list(missingContact)}.`,
    ),
    check(
      totalPages <= MAX_PAGES,
      totalPages === 1 ? "It fits on 1 page." : `It's ${totalPages} pages long.`,
      `It's ${totalPages} pages long. Hide some bullets or try Compact to reach ${MAX_PAGES}.`,
    ),
    ...(experience.length > 0
      ? [
          check(
            undated.length === 0,
            "Every role has start and end dates.",
            `Missing a start or end date: ${list(undated.map(nameOf))}.`,
          ),
          check(
            empty.length === 0,
            "Every role has at least one bullet.",
            `No bullets shown for ${list(empty.map(nameOf))}.`,
          ),
        ]
      : []),
    ...(resume.skills.length === 0
      ? [{ ok: false, text: "No skills are listed. Many systems search for them." }]
      : []),
    ...(lost.length > 0
      ? [{ ok: false, text: `These characters can't be printed and show as "?": ${[...new Set(lost)].join(" ")}` }]
      : []),
  ];
}
