/**
 * The resume layouts, drawn with pdfkit. A layout receives a ResumeView (plain
 * text, already chosen and ordered by pdf.ts) and decides only how it looks.
 *
 * Every template is real text in reading order with standard headings, no
 * images and no tables, so applicant tracking systems (ATS) can read it. All
 * but Sidebar also keep to one column, the layout those systems handle best.
 *
 * The built-in PDF fonts cover Western European characters only. printable()
 * swaps common symbols for close equivalents; anything else becomes "?" and is
 * reported by resume-check.ts.
 */
import PDFDocument from "pdfkit";
import type { ResumeTemplate } from "@draftline/shared";

export type ResumeEntry = {
  title: string;
  place: string;
  dates: string;
  bullets: string[];
  text: string;
  link: string;
};
export type ResumeSection = { title: string } & (
  | { kind: "entries"; entries: ResumeEntry[] }
  /** Bullets for a list; short words, like skills, share lines. */
  | { kind: "list" | "words"; items: string[] }
  | { kind: "text"; text: string }
);
export type ResumeView = {
  name: string;
  headline: string;
  contact: string[];
  sections: ResumeSection[];
};

type Doc = PDFKit.PDFDocument;

type Style = {
  regular: string;
  bold: string;
  margin: number;
  nameSize: number;
  /** Body text; other sizes follow from it. */
  size: number;
  lineGap: number;
  /** Space above each section and between entries, in lines. */
  sectionGap: number;
  entryGap: number;
  centered: boolean;
  /** Dates at the right of the title, instead of on the line below it. */
  datesRight: boolean;
  accent: string;
  rule: string;
};

const MUTED = "#555555";

const CLASSIC: Style = {
  regular: "Helvetica",
  bold: "Helvetica-Bold",
  margin: 50,
  nameSize: 20,
  size: 10,
  lineGap: 1.5,
  sectionGap: 0.9,
  entryGap: 0.6,
  centered: false,
  datesRight: false,
  accent: "black",
  rule: "#999999",
};

const STYLES: Record<ResumeTemplate, Style> = {
  classic: CLASSIC,
  traditional: {
    ...CLASSIC,
    regular: "Times-Roman",
    bold: "Times-Bold",
    margin: 56,
    nameSize: 22,
    size: 11,
    centered: true,
    datesRight: true,
    rule: "#333333",
  },
  modern: { ...CLASSIC, nameSize: 25, datesRight: true, accent: "#1f5673", rule: "#1f5673" },
  compact: {
    ...CLASSIC,
    margin: 38,
    nameSize: 17,
    size: 9,
    lineGap: 0.6,
    sectionGap: 0.6,
    entryGap: 0.35,
    datesRight: true,
  },
  sidebar: { ...CLASSIC, margin: 40, nameSize: 23, size: 9.5, accent: "#2f5d50", rule: "#b9c9c2" },
};

// --- Characters the built-in fonts can print ---

/** What the fonts' encoding (Windows-1252) has beyond Latin-1. */
const EXTRA = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";
const fontHas = (char: string) => /[\n\x20-\x7e\xa0-\xff]/.test(char) || EXTRA.includes(char);

const EQUIVALENTS: Record<string, string> = {
  "₹": "Rs ", "→": "->", "←": "<-", "⇒": "=>", "≥": ">=", "≤": "<=", "≈": "~", "−": "-",
  "‐": "-", "‑": "-", "●": "•", "▪": "•", "◦": "•", "✓": "", "✔": "", "★": "*",
  "ﬁ": "fi", "ﬂ": "fl", "ı": "i", "ł": "l", "Ł": "L", "đ": "d", "Đ": "D", "\t": " ",
  "\u2002": " ", "\u2003": " ", "\u2009": " ", "\u202f": " ",
  "\u200b": "", "\u200c": "", "\u200d": "", "\ufeff": "", "\u00ad": "", "\ufe0f": "",
};

/** The text as the PDF can show it, and any characters that were lost. */
export function printable(text: string): { text: string; lost: string[] } {
  const lost: string[] = [];
  const shown = [...text.normalize("NFC").replace(/\r\n?/g, "\n")].map((char) => {
    if (fontHas(char)) return char;
    const equivalent = EQUIVALENTS[char];
    if (equivalent !== undefined) return equivalent;
    const plain = char.normalize("NFD").replace(/\p{M}/gu, "");
    if (plain && [...plain].every(fontHas)) return plain;
    lost.push(char);
    return "?";
  });
  return { text: shown.join(""), lost };
}

/** Applies a change to every piece of text in a view. */
export function mapView(view: ResumeView, change: (text: string) => string): ResumeView {
  return {
    name: change(view.name),
    headline: change(view.headline),
    contact: view.contact.map(change),
    sections: view.sections.map((section) => {
      if (section.kind === "text") return { ...section, text: change(section.text) };
      if (section.kind !== "entries") return { ...section, items: section.items.map(change) };
      return {
        ...section,
        entries: section.entries.map((entry) => ({
          title: change(entry.title),
          place: change(entry.place),
          dates: change(entry.dates),
          text: change(entry.text),
          link: change(entry.link),
          bullets: entry.bullets.map(change),
        })),
      };
    }),
  };
}

// --- Drawing ---

/** Collects pdfkit's output stream into one buffer. */
export function toBuffer(doc: Doc): Promise<Buffer> {
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  return new Promise((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.end();
  });
}

const contentWidth = (doc: Doc) =>
  doc.page.width - doc.page.margins.left - doc.page.margins.right;

/** Starts a new page when less than this height is left, so titles aren't stranded. */
function keepTogether(doc: Doc, height: number): void {
  if (doc.y + height > doc.page.height - doc.page.margins.bottom) doc.addPage();
}

function drawSectionTitle(doc: Doc, style: Style, title: string): void {
  doc.moveDown(style.sectionGap);
  keepTogether(doc, style.size * 6);
  doc.font(style.bold).fontSize(style.size + 1).fillColor(style.accent).text(title.toUpperCase());
  const left = doc.page.margins.left;
  const y = doc.y + 2;
  doc.moveTo(left, y).lineTo(left + contentWidth(doc), y).lineWidth(0.5).strokeColor(style.rule).stroke();
  doc.y = y + style.size * 0.5;
  doc.fillColor("black");
}

function drawBullets(doc: Doc, style: Style, items: string[]): void {
  doc.font(style.regular).fontSize(style.size).fillColor("black");
  doc.list(items, { bulletRadius: 1.5, textIndent: 10, lineGap: style.lineGap });
}

function drawEntry(doc: Doc, style: Style, entry: ResumeEntry): void {
  keepTogether(doc, style.size * 4);
  const left = doc.page.margins.left;
  const width = contentWidth(doc);
  doc.font(style.bold).fontSize(style.size + 0.5).fillColor("black");
  if (style.datesRight && entry.dates) {
    const top = doc.y;
    doc.font(style.regular).fontSize(style.size - 0.5);
    const datesWidth = doc.widthOfString(entry.dates) + 2;
    doc.font(style.bold).fontSize(style.size + 0.5);
    doc.text(entry.title || " ", left, top, { width: Math.max(width - datesWidth - 12, width / 2) });
    const below = doc.y;
    doc.font(style.regular).fontSize(style.size - 0.5).fillColor(MUTED);
    doc.text(entry.dates, left + width / 2, top + 1, { width: width / 2, align: "right" });
    doc.x = left;
    doc.y = Math.max(below, doc.y);
  } else if (entry.title) {
    doc.text(entry.title);
  }
  const meta = [entry.place, style.datesRight ? "" : entry.dates].filter(Boolean).join("  ·  ");
  if (meta) doc.font(style.regular).fontSize(style.size - 0.5).fillColor(MUTED).text(meta);
  if (entry.text) {
    doc.font(style.regular).fontSize(style.size).fillColor("black");
    doc.text(entry.text, { lineGap: style.lineGap });
  }
  if (entry.bullets.length > 0) {
    doc.moveDown(0.2);
    drawBullets(doc, style, entry.bullets);
  }
  if (entry.link) {
    doc.font(style.regular).fontSize(style.size - 0.5).fillColor(MUTED).text(entry.link);
  }
  doc.fillColor("black");
}

function drawSection(doc: Doc, style: Style, section: ResumeSection): void {
  drawSectionTitle(doc, style, section.title);
  if (section.kind === "text") {
    doc.font(style.regular).fontSize(style.size).text(section.text, { lineGap: style.lineGap });
  } else if (section.kind === "entries") {
    section.entries.forEach((entry, index) => {
      if (index > 0) doc.moveDown(style.entryGap);
      drawEntry(doc, style, entry);
    });
  } else if (section.kind === "words") {
    doc.font(style.regular).fontSize(style.size).text(section.items.join(", "), { lineGap: style.lineGap });
  } else {
    drawBullets(doc, style, section.items);
  }
}

function drawName(doc: Doc, style: Style, view: ResumeView): void {
  const align = style.centered ? "center" : "left";
  doc.font(style.bold).fontSize(style.nameSize).fillColor(style.accent).text(view.name || " ", { align });
  if (view.headline) {
    doc.font(style.regular).fontSize(style.size + 2).fillColor("black").text(view.headline, { align });
  }
}

/** Contact details across as few lines as they fit, never splitting a link. */
function contactLines(doc: Doc, details: string[]): string[] {
  const lines: string[] = [];
  for (const detail of details) {
    const joined = lines.length > 0 ? `${lines.at(-1)}  ·  ${detail}` : detail;
    if (lines.length > 0 && doc.widthOfString(joined) <= contentWidth(doc)) {
      lines[lines.length - 1] = joined;
    } else {
      lines.push(detail);
    }
  }
  return lines;
}

function drawOneColumn(doc: Doc, style: Style, view: ResumeView): void {
  drawName(doc, style, view);
  if (view.contact.length > 0) {
    doc.moveDown(0.2).font(style.regular).fontSize(style.size - 0.5).fillColor(MUTED);
    for (const line of contactLines(doc, view.contact)) {
      doc.text(line, { align: style.centered ? "center" : "left" });
    }
  }
  doc.fillColor("black");
  for (const section of view.sections) drawSection(doc, style, section);
}

const SIDEBAR_WIDTH = 185;
const SIDEBAR_PADDING = 20;
const SIDEBAR_SECTIONS = ["Skills", "Certifications", "Education"];

/** The band behind the sidebar, repeated on every page. */
function drawBand(doc: Doc): void {
  doc.save().rect(0, 0, SIDEBAR_WIDTH, doc.page.height).fill("#eaf0ed").restore();
}

/**
 * Contact details and short sections in a band on the left. A section that
 * wouldn't fit on the first page goes in the main column instead, so the
 * sidebar never runs over.
 */
function drawSidebar(doc: Doc, style: Style, view: ResumeView): void {
  const width = SIDEBAR_WIDTH - SIDEBAR_PADDING * 2;
  const bottom = doc.page.height - style.margin;
  let y = style.margin + 6;

  const block = (title: string, lines: string[]): boolean => {
    const measure = (font: string, size: number, text: string) =>
      doc.font(font).fontSize(size).heightOfString(text, { width });
    const height =
      measure(style.bold, style.size, title) +
      5 +
      lines.reduce((sum, line) => sum + measure(style.regular, style.size - 0.5, line) + 3, 0);
    if (y + height > bottom) return false;
    doc.font(style.bold).fontSize(style.size).fillColor(style.accent);
    doc.text(title.toUpperCase(), SIDEBAR_PADDING, y, { width });
    y = doc.y + 5;
    doc.font(style.regular).fontSize(style.size - 0.5).fillColor("black");
    for (const line of lines) {
      doc.text(line, SIDEBAR_PADDING, y, { width });
      y = doc.y + 3;
    }
    y += 14;
    return true;
  };

  const linesOf = (section: ResumeSection): string[] => {
    if (section.kind === "text") return [section.text];
    // Long lists of skills read better, and fit better, as running text.
    if (section.kind === "words" && section.items.length > 14) return [section.items.join(", ")];
    if (section.kind !== "entries") return section.items;
    return section.entries.map((e) => [e.title, e.dates, e.text].filter(Boolean).join("\n"));
  };

  drawBand(doc);
  const contactFits = view.contact.length === 0 || block("Contact", view.contact);
  const placed = SIDEBAR_SECTIONS.filter((title) => {
    const section = view.sections.find((s) => s.title === title);
    return section && block(title, linesOf(section));
  });
  const main = view.sections.filter((section) => !placed.includes(section.title));

  doc.on("pageAdded", () => {
    drawBand(doc);
    doc.fillColor("black");
  });
  doc.x = doc.page.margins.left;
  doc.y = style.margin;
  drawName(doc, style, view);
  if (!contactFits) {
    doc.font(style.regular).fontSize(style.size).fillColor(MUTED).text(view.contact.join("  ·  "));
  }
  for (const section of main) drawSection(doc, style, section);
}

/** Draws a resume in the chosen template. */
export function drawResume(view: ResumeView, template: ResumeTemplate): Promise<Buffer> {
  const style = STYLES[template];
  const { margin } = style;
  const doc = new PDFDocument({
    size: "A4",
    margins: {
      top: margin,
      bottom: margin,
      right: margin,
      left: template === "sidebar" ? SIDEBAR_WIDTH + 28 : margin,
    },
    lang: "en",
    info: { Title: `${view.name} resume`, Author: view.name },
  });
  const shown = mapView(view, (text) => printable(text).text);
  if (template === "sidebar") drawSidebar(doc, style, shown);
  else drawOneColumn(doc, style, shown);
  return toBuffer(doc);
}
