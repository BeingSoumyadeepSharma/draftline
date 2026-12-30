/**
 * Shared types and validation schemas, used by the server, the web app and the
 * Chrome extension so all three agree on the shape of the data.
 *
 * The zod schemas do two jobs:
 *   - The server validates every incoming request against them.
 *   - Some are handed to the AI provider as the exact JSON shape it must reply
 *     with (ResumeExtractionSchema, JobAnalysisOutputSchema,
 *     AnswerDraftOutputSchema). They avoid min/max limits on purpose, because
 *     AI structured-output modes don't accept them.
 *
 * Sections: profile, saved answers, AI provider settings, API payloads,
 * jobs and AI drafts.
 */
import { z } from "zod";

// --- Profile ---
const LinkSchema = z.object({ label: z.string(), url: z.string() });

const ContactSchema = z.object({
  fullName: z.string(),
  email: z.string(),
  phone: z.string(),
  location: z.string(),
  links: z.array(LinkSchema),
});

/**
 * What Claude extracts from a resume. Missing values are empty strings so the
 * model has no reason to guess. Stored records add ids (see ProfileSchema),
 * which later phases use to trace generated text back to a source fact.
 */
export const ResumeExtractionSchema = z.object({
  contact: ContactSchema,
  summary: z.string(),
  experience: z.array(
    z.object({
      company: z.string(),
      title: z.string(),
      location: z.string(),
      startDate: z.string(),
      endDate: z.string(),
      bullets: z.array(z.string()),
    }),
  ),
  education: z.array(
    z.object({
      school: z.string(),
      degree: z.string(),
      field: z.string(),
      startDate: z.string(),
      endDate: z.string(),
      details: z.string(),
    }),
  ),
  projects: z.array(
    z.object({
      name: z.string(),
      url: z.string(),
      description: z.string(),
    }),
  ),
  certifications: z.array(
    z.object({ name: z.string(), issuer: z.string(), date: z.string() }),
  ),
  skills: z.array(z.string()),
});
export type ResumeExtraction = z.infer<typeof ResumeExtractionSchema>;

const BulletSchema = z.object({ id: z.string(), text: z.string() });

export const ProfileSchema = z.object({
  contact: ContactSchema,
  summary: z.string(),
  experience: z.array(
    z.object({
      id: z.string(),
      company: z.string(),
      title: z.string(),
      location: z.string(),
      startDate: z.string(),
      endDate: z.string(),
      bullets: z.array(BulletSchema),
    }),
  ),
  education: z.array(
    z.object({
      id: z.string(),
      school: z.string(),
      degree: z.string(),
      field: z.string(),
      startDate: z.string(),
      endDate: z.string(),
      details: z.string(),
    }),
  ),
  projects: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      url: z.string(),
      description: z.string(),
    }),
  ),
  certifications: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      issuer: z.string(),
      date: z.string(),
    }),
  ),
  skills: z.array(z.string()),
});
export type Profile = z.infer<typeof ProfileSchema>;

export const EMPTY_PROFILE: Profile = {
  contact: { fullName: "", email: "", phone: "", location: "", links: [] },
  summary: "",
  experience: [],
  education: [],
  projects: [],
  certifications: [],
  skills: [],
};

// --- Saved answers ---
export const ANSWER_CATEGORIES = [
  "work_authorization",
  "compensation",
  "demographics",
  "logistics",
  "general",
] as const;

export const AnswerCategorySchema = z.enum(ANSWER_CATEGORIES);
export type AnswerCategory = z.infer<typeof AnswerCategorySchema>;

/** Answers in these categories must only ever come from what the user saved. */
export const SENSITIVE_CATEGORIES: readonly AnswerCategory[] = [
  "work_authorization",
  "compensation",
  "demographics",
];

export const AnswerInputSchema = z.object({
  question: z.string().trim().min(1),
  answer: z.string(),
  category: AnswerCategorySchema,
});
export type AnswerInput = z.infer<typeof AnswerInputSchema>;
export type Answer = AnswerInput & { id: string };

// --- AI provider settings ---
export const AI_PROVIDERS = ["anthropic", "openai_compatible"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

/** API keys may only travel over HTTPS, unless the model runs on this machine. */
function isSafeBaseUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol === "https:") return true;
    return (
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    );
  } catch {
    return false;
  }
}

export const AiSettingsInputSchema = z
  .object({
    provider: z.enum(AI_PROVIDERS),
    baseUrl: z.string().trim(),
    model: z.string().trim(),
    /** Blank keeps the saved key, as long as the destination hasn't changed. */
    apiKey: z.string().trim(),
  })
  .superRefine((value, ctx) => {
    if (value.provider !== "openai_compatible") return;
    if (!isSafeBaseUrl(value.baseUrl)) {
      ctx.addIssue({
        code: "custom",
        path: ["baseUrl"],
        message: "Base URL must use https, or http on localhost",
      });
    }
    if (!value.model) {
      ctx.addIssue({
        code: "custom",
        path: ["model"],
        message: "Enter a model name",
      });
    }
  });
export type AiSettingsInput = z.infer<typeof AiSettingsInputSchema>;

/** What the browser may see. The API key itself never leaves the server. */
export type AiSettingsView = {
  provider: AiProvider;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  configured: boolean;
};

// --- Extension and API payloads ---
/** Derived from the public key in apps/extension/manifest.json. */
export const EXTENSION_ID = "nlonealbggknmcmnccjjbgndhmfnoipm";

export type ResumeFileMeta = { name: string; uploadedAt: string };
export type ResumeFilePayload = { name: string; base64: string };

export type Status = { aiConfigured: boolean };
export type ResumeParseResult = { profile: Profile };
export type ApiError = { error: string };

// --- Backup and restore ---
/** What a backup file, or the data saved now, contains. */
export type BackupSummary = {
  createdAt: string;
  /** The name on the profile. */
  name: string;
  /** The saved resume's file name. */
  resume: string | null;
  /** Whether there's a general resume from the Resume tab. */
  generalResume: boolean;
  /** Saved answers that aren't blank. */
  answers: number;
  applications: number;
  /** Tailored resumes and cover letters. */
  documents: number;
  /** Followed companies and position searches. */
  searches: number;
};
export type BackupInfo = {
  current: BackupSummary;
  /** When a backup was last restored, if that can still be undone. */
  restoredAt: string | null;
};

// --- Jobs and AI drafts (Phase 3) ---

export const JobInputSchema = z.object({
  url: z
    .string()
    .max(2000)
    .refine((url) => /^https?:\/\//.test(url), "Invalid job URL"),
  title: z.string().max(300),
  company: z.string().max(300),
  location: z.string().max(300),
  description: z.string().min(200).max(60_000),
});
export type JobInput = z.infer<typeof JobInputSchema>;

/** A fact from the profile or saved answers that AI output can cite. */
export type Source = { id: string; label: string; text: string };

export type JobAnalysis = {
  summary: string;
  mustHaves: string[];
  niceToHaves: string[];
  /** 0-100: how much of the must-haves the profile clearly covers. */
  score: number;
  verdict: string;
  strengths: Array<{ point: string; sources: Source[] }>;
  gaps: string[];
};

export type JobRecord = {
  id: string;
  url: string;
  title: string;
  company: string;
  location: string;
  analysis: JobAnalysis | null;
  analyzedAt: string | null;
} & Tracking;

export const QuestionInputSchema = z.object({
  key: z.string().min(1).max(500),
  label: z.string().min(1).max(1000),
  kind: z.enum(["text", "textarea", "select", "radio"]),
  options: z.array(z.string().max(500)).max(300),
  maxLength: z.number().int().positive().nullable(),
});
export type QuestionInput = z.infer<typeof QuestionInputSchema>;

export const DraftRequestSchema = z.object({
  questions: z.array(QuestionInputSchema).min(1).max(40),
});

export type AnswerDraft = {
  key: string;
  /** Empty when the profile doesn't support an answer. */
  answer: string;
  sources: Source[];
  note: string;
  /** Non-empty answer that cites no known fact. */
  unsupported: boolean;
  tooLong: boolean;
};

/** What the model returns for a job analysis, before ids are resolved. */
export const JobAnalysisOutputSchema = z.object({
  title: z.string(),
  company: z.string(),
  location: z.string(),
  summary: z.string(),
  mustHaves: z.array(z.string()),
  niceToHaves: z.array(z.string()),
  score: z.number(),
  verdict: z.string(),
  strengths: z.array(
    z.object({ point: z.string(), sourceIds: z.array(z.string()) }),
  ),
  gaps: z.array(z.string()),
});

/** What the model returns for answer drafts, before checks. */
export const AnswerDraftOutputSchema = z.object({
  answers: z.array(
    z.object({
      key: z.string(),
      answer: z.string(),
      sourceIds: z.array(z.string()),
      note: z.string(),
    }),
  ),
});

// --- Tailored documents (Phase 4) ---

export const DOCUMENT_KINDS = ["resume", "cover_letter"] as const;
export const DocumentKindSchema = z.enum(DOCUMENT_KINDS);
export type DocumentKind = z.infer<typeof DocumentKindSchema>;

/**
 * A tailored resume is a selection from the profile, stored as ids, never as
 * copied text: which roles, which of their bullets in what order, which
 * projects and skills, plus a summary written for this job. The PDF is built
 * from the profile's own wording, so nothing in it can be invented.
 */
export const TailoredResumeSchema = z.object({
  summary: z.string().max(3000),
  roles: z
    .array(z.object({ roleId: z.string(), bulletIds: z.array(z.string()).max(50) }))
    .max(50),
  projectIds: z.array(z.string()).max(50),
  skills: z.array(z.string().max(200)).max(200),
});
export type TailoredResume = z.infer<typeof TailoredResumeSchema>;

/** A cover letter body: paragraphs separated by blank lines. */
export const CoverLetterSchema = z.object({ body: z.string().max(12_000) });
export type CoverLetter = z.infer<typeof CoverLetterSchema>;

type DocumentState = {
  /** Approved documents have a stored PDF the extension can attach. */
  status: "draft" | "approved";
  /** Profile facts the AI said it used, for the summary or letter. */
  sources: Source[];
  note: string;
  updatedAt: string;
  approvedAt: string | null;
};
export type ResumeDocument = DocumentState & { content: TailoredResume };
export type CoverLetterDocument = DocumentState & { content: CoverLetter };
export type JobDocuments = {
  resume: ResumeDocument | null;
  coverLetter: CoverLetterDocument | null;
};

/** One row in the web app's list of applications. */
export type JobListItem = {
  id: string;
  url: string;
  title: string;
  company: string;
  score: number | null;
  resumeStatus: "draft" | "approved" | null;
  coverLetterStatus: "draft" | "approved" | null;
  updatedAt: string;
} & Tracking;

/** What the model returns when tailoring a resume, before checks. */
export const TailoredResumeOutputSchema = z.object({
  summary: z.string(),
  summarySourceIds: z.array(z.string()),
  roles: z.array(z.object({ roleId: z.string(), bulletIds: z.array(z.string()) })),
  projectIds: z.array(z.string()),
  skills: z.array(z.string()),
  note: z.string(),
});

/** What the model returns when drafting a cover letter, before checks. */
export const CoverLetterOutputSchema = z.object({
  paragraphs: z.array(z.string()),
  sourceIds: z.array(z.string()),
  note: z.string(),
});

// --- General resume (the Resume tab) ---

export const RESUME_TEMPLATES = ["classic", "traditional", "modern", "compact", "sidebar"] as const;
export type ResumeTemplate = (typeof RESUME_TEMPLATES)[number];

export const RESUME_TEMPLATE_INFO: Record<
  ResumeTemplate,
  { name: string; description: string; atsFriendly: boolean }
> = {
  classic: { name: "Classic", description: "Plain and clear. A safe choice for any job.", atsFriendly: true },
  traditional: { name: "Traditional", description: "Serif type and a centred name, for formal fields.", atsFriendly: true },
  modern: { name: "Modern", description: "A touch of colour, still one simple column.", atsFriendly: true },
  compact: { name: "Compact", description: "Smaller type and margins, for a long history.", atsFriendly: true },
  sidebar: {
    name: "Sidebar",
    description: "Two columns. Best for sending to a person, as some ATS mix up columns.",
    atsFriendly: false,
  },
};

/**
 * One bullet on the general resume. Unlike a tailored resume, its wording may
 * differ from the profile's. `from` is the profile's wording that `text` was
 * based on: if the profile changes later, the rewording no longer applies.
 */
const ResumeBulletSchema = z.object({
  id: z.string(),
  text: z.string().max(2000),
  from: z.string(),
});
export type ResumeBullet = z.infer<typeof ResumeBulletSchema>;

/** A resume for any application, not one job. Facts still come from the profile, by id. */
export const GeneralResumeSchema = z.object({
  template: z.enum(RESUME_TEMPLATES),
  /** The kind of role to aim at. Only guides the AI; never printed. */
  target: z.string().max(200),
  /** The line under the name, like "Backend Engineer". */
  headline: z.string().max(200),
  summary: z.string().max(3000),
  roles: z
    .array(z.object({ roleId: z.string(), bullets: z.array(ResumeBulletSchema).max(100) }))
    .max(100),
  projectIds: z.array(z.string()).max(100),
  skills: z.array(z.string().max(500)).max(500),
});
export type GeneralResume = z.infer<typeof GeneralResumeSchema>;

export const WriteResumeSchema = GeneralResumeSchema.pick({ template: true, target: true });
export type WriteResume = z.infer<typeof WriteResumeSchema>;

/** One result of reading the finished PDF back the way an ATS does. */
export type ResumeCheck = { ok: boolean; text: string };

export type GeneralResumeView = {
  content: GeneralResume;
  /** Profile facts the AI said the summary uses. */
  sources: Source[];
  note: string;
  updatedAt: string;
  /** Whether the extension attaches this resume, and if that copy is up to date. */
  attached: "no" | "current" | "outdated";
  checks: ResumeCheck[];
};

/** What the model returns when writing a general resume, before checks. */
export const GeneralResumeOutputSchema = z.object({
  headline: z.string(),
  summary: z.string(),
  summarySourceIds: z.array(z.string()),
  roles: z.array(
    z.object({
      roleId: z.string(),
      bullets: z.array(z.object({ id: z.string(), text: z.string() })),
    }),
  ),
  projectIds: z.array(z.string()),
  skills: z.array(z.string()),
  note: z.string(),
});

// --- Application tracking (Phase 6) ---

export const APPLICATION_STATUSES = [
  "saved",
  "applied",
  "interviewing",
  "offer",
  "rejected",
  "withdrawn",
] as const;
export const ApplicationStatusSchema = z.enum(APPLICATION_STATUSES);
export type ApplicationStatus = z.infer<typeof ApplicationStatusSchema>;

export const APPLICATION_STATUS_LABELS: Record<ApplicationStatus, string> = {
  saved: "Saved",
  applied: "Applied",
  interviewing: "Interviewing",
  offer: "Offer",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
};

/** Statuses that still need a nudge, so their follow-up dates count. */
export const ACTIVE_STATUSES: readonly ApplicationStatus[] = ["applied", "interviewing"];

/** A date with no time, like "2026-11-18". */
const DateOnlySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-11-18");

/** Changes from the tracker. Leaving a field out keeps it as it is. */
export const TrackingUpdateSchema = z.object({
  status: ApplicationStatusSchema.optional(),
  followUpAt: DateOnlySchema.nullable().optional(),
  notes: z.string().max(10_000).optional(),
});
export type TrackingUpdate = z.infer<typeof TrackingUpdateSchema>;

/** Sent when the user marks a job applied, or the extension sees it happen. */
export const MarkAppliedSchema = z.object({
  url: z
    .string()
    .max(2000)
    .refine((url) => /^https?:\/\//.test(url), "Invalid job URL"),
  title: z.string().max(300).default(""),
  company: z.string().max(300).default(""),
  source: z.enum(["detected", "manual"]),
});
export type MarkApplied = z.infer<typeof MarkAppliedSchema>;

export type Tracking = {
  status: ApplicationStatus;
  appliedAt: string | null;
  followUpAt: string | null;
  notes: string;
};

/** One line in a job's timeline. */
export type JobEvent = { at: string; text: string };

// --- Job discovery (Phase 7) ---

export const BOARD_KINDS = ["greenhouse", "lever", "ashby"] as const;
export type BoardKind = (typeof BOARD_KINDS)[number];

/** A company job board Draftline checks for new jobs. */
export type DiscoverySource = {
  id: string;
  kind: BoardKind;
  slug: string;
  /** The company's name, from the board when it gives one. */
  label: string;
  url: string;
  lastFetchedAt: string | null;
  lastError: string | null;
  jobCount: number;
};

const termList = z.array(z.string().trim().min(1).max(100)).max(30);

/** Allowed check intervals in minutes. Five is the floor, to be polite to the boards. */
export const REFRESH_CHOICES = [5, 15, 30, 60, 1440] as const;

/** What to keep from each board. Empty lists don't filter anything. */
export const DiscoveryPreferencesSchema = z.object({
  /** At least one must appear in the job title. */
  keywords: termList,
  /** None may appear in the job title. */
  exclude: termList,
  /** At least one must appear in the job's location. */
  locations: termList,
  /** Whether to ask the AI to score the most promising new jobs. */
  useAi: z.boolean(),
  /** How often to check the boards, in minutes. */
  refreshMinutes: z
    .number()
    .refine((m) => (REFRESH_CHOICES as readonly number[]).includes(m), "Unsupported interval")
    .default(15),
});
export type DiscoveryPreferences = z.infer<typeof DiscoveryPreferencesSchema>;

export const AddSourceSchema = z.object({ url: z.string().trim().min(1).max(500) });

export type DiscoveredJob = {
  id: string;
  sourceId: string;
  url: string;
  title: string;
  company: string;
  location: string;
  postedAt: string | null;
  firstSeenAt: string;
  /** 0-100 from how many profile skills the posting mentions. No AI. */
  ruleScore: number;
  matchedSkills: string[];
  /** 0-100 AI fit estimate, for the jobs it was asked to rank. */
  aiScore: number | null;
  aiReason: string;
  status: "new" | "saved" | "dismissed";
  /** The tracker's job, once saved to Applications. */
  jobId: string | null;
  /**
   * Already listed when the board was added. These never trigger alerts,
   * so adding a board with many open jobs doesn't flood the user.
   */
  baseline: boolean;
  /** When the user first saw it in the Discover tab. */
  seenAt: string | null;
  /** Where it was found when it came from a position search, like "Adzuna". */
  via: string;
};

/** A new matching job, for a desktop notification. */
export type JobAlert = {
  id: string;
  title: string;
  company: string;
  location: string;
  url: string;
};
export type AlertsResponse = { jobs: JobAlert[]; now: string };

export type DiscoveryState = {
  preferences: DiscoveryPreferences;
  sources: DiscoverySource[];
  jobs: DiscoveredJob[];
  lastRunAt: string | null;
  lastRunSummary: string;
  running: boolean;
  /** When the next automatic check is due, if any boards are added. */
  nextRunAt: string | null;
  /** New jobs (found after their board was added) not yet seen. */
  unseenCount: number;
  searches: PositionSearch[];
  providers: SearchProvidersView;
};

/** What the model returns when ranking several jobs at once, before checks. */
export const AiRankingOutputSchema = z.object({
  scores: z.array(z.object({ id: z.string(), score: z.number(), reason: z.string() })),
});

// --- Position search (find jobs by role, across companies) ---

export const SEARCH_PROVIDERS = ["remotive", "arbeitnow", "adzuna", "brave"] as const;
export type SearchProvider = (typeof SEARCH_PROVIDERS)[number];

/** Countries Adzuna's job search covers. */
export const ADZUNA_COUNTRIES = [
  "at", "au", "be", "br", "ca", "ch", "de", "es", "fr", "gb",
  "in", "it", "mx", "nl", "nz", "pl", "sg", "us", "za",
] as const;

export const AddSearchSchema = z.object({
  position: z.string().trim().min(2).max(120),
  /** Optional: a city, country or "Remote". */
  location: z.string().trim().max(120),
});

/** A saved search for a role, run on every check like a job board. */
export type PositionSearch = {
  id: string;
  position: string;
  location: string;
  lastRunAt: string | null;
  lastError: string | null;
  jobCount: number;
};

/** Which search sources to use. A blank key keeps the saved one. */
export const SearchProvidersInputSchema = z
  .object({
    remotive: z.boolean(),
    arbeitnow: z.boolean(),
    adzuna: z.object({
      enabled: z.boolean(),
      country: z.enum(ADZUNA_COUNTRIES).nullable(),
      appId: z.string().trim().max(100),
      appKey: z.string().trim().max(200),
    }),
    brave: z.object({ enabled: z.boolean(), apiKey: z.string().trim().max(200) }),
  })
  .superRefine((value, ctx) => {
    if (value.adzuna.enabled && !value.adzuna.country) {
      ctx.addIssue({ code: "custom", path: ["adzuna", "country"], message: "Choose Adzuna's country" });
    }
  });
export type SearchProvidersInput = z.infer<typeof SearchProvidersInputSchema>;

/** Where a key in use comes from: saved in the app, or the server's .env file. */
export type KeySource = "saved" | "env" | null;

/** What the browser may see: never the keys, only whether there is one and where from. */
export type SearchProvidersView = {
  remotive: boolean;
  arbeitnow: boolean;
  adzuna: { enabled: boolean; country: string | null; hasKey: boolean; keyFrom: KeySource };
  brave: { enabled: boolean; hasKey: boolean; keyFrom: KeySource };
};
