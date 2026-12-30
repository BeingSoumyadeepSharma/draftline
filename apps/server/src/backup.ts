/**
 * Backup and restore of everything the user has put into Draftline, merged
 * into the main store by store.ts, plus the applications list as CSV.
 *
 * A backup is a JSON file holding the rows of the tables in BACKUP_TABLES.
 * The AI and job search settings are left out because they hold API keys;
 * restoring leaves the ones on this computer as they are.
 *
 * Restoring replaces all of those tables in one transaction, so a failure
 * changes nothing. The data it replaces is kept in restore_undo, one row, so
 * the last restore can be undone.
 *
 * A backup file is untrusted input: every table, column, type and JSON value
 * is checked before anything is written.
 */
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { z } from "zod";
import {
  ANSWER_CATEGORIES,
  APPLICATION_STATUS_LABELS,
  APPLICATION_STATUSES,
  DiscoveryPreferencesSchema,
  DOCUMENT_KINDS,
  GeneralResumeSchema,
  ProfileSchema,
  type ApplicationStatus,
  type BackupInfo,
  type BackupSummary,
} from "@draftline/shared";

const FORMAT = "draftline-backup";
/** Raise this when older versions of Draftline couldn't restore the file. */
const VERSION = 1;

const BACKUP_TABLES = [
  "profile",
  "answers",
  "resume_file",
  "general_resume",
  "jobs",
  "documents",
  "job_events",
  "discovery_sources",
  "discovered_jobs",
  "position_searches",
  "search_runs",
  "discovery_settings",
] as const;
type TableName = (typeof BACKUP_TABLES)[number];

/** Tables that backups made by earlier versions don't have. They restore as empty. */
const ADDED_LATER: ReadonlySet<TableName> = new Set<TableName>(["general_resume"]);

/** Files (PDFs) are stored as base64 inside the JSON. */
const BlobSchema = z.strictObject({ base64: z.base64() });
const RowSchema = z.record(z.string(), z.union([z.string(), z.number(), z.null(), BlobSchema]));
type Row = z.infer<typeof RowSchema>;

const BackupSchema = z.object({
  format: z.literal(FORMAT),
  version: z.number().int(),
  createdAt: z.iso.datetime(),
  tables: z.record(z.string(), z.array(RowSchema)),
});
type Backup = Omit<z.infer<typeof BackupSchema>, "tables"> & { tables: Record<TableName, Row[]> };

/** A problem with the file itself, worded for the user. */
export class BackupError extends Error {}

const DAMAGED = "This backup file is damaged or was changed, so it can't be restored.";
const TOO_NEW =
  "This backup was made by a newer version of Draftline. Update Draftline, then try again.";

const parsesAs = (schema: z.ZodType) => (value: Row[string]) => {
  try {
    return schema.safeParse(JSON.parse(value as string)).success;
  } catch {
    return false;
  }
};
const isOneOf = (allowed: readonly string[]) => (value: Row[string]) =>
  allowed.includes(value as string);
const isWebAddress = (value: Row[string]) => /^https?:\/\//i.test(value as string);

/** Shapes only: AI drafts may be longer than the limits on the user's edits. */
const DocumentContentSchema = z.union([
  z.object({ body: z.string() }),
  z.object({
    summary: z.string(),
    roles: z.array(z.object({ roleId: z.string(), bulletIds: z.array(z.string()) })),
    projectIds: z.array(z.string()),
    skills: z.array(z.string()),
  }),
]);

/** Values the app relies on beyond their column type. Empty (null) ones are skipped. */
const VALUE_CHECKS: Partial<Record<TableName, Record<string, (value: Row[string]) => boolean>>> = {
  profile: { data: parsesAs(ProfileSchema) },
  answers: { category: isOneOf(ANSWER_CATEGORIES) },
  jobs: {
    url: isWebAddress,
    status: isOneOf(APPLICATION_STATUSES),
    analysis: parsesAs(
      z.object({
        score: z.number(),
        verdict: z.string(),
        strengths: z.array(z.object({ point: z.string(), sources: z.array(z.unknown()) })),
        gaps: z.array(z.string()),
      }),
    ),
  },
  documents: {
    kind: isOneOf(DOCUMENT_KINDS),
    status: isOneOf(["draft", "approved"]),
    content: parsesAs(DocumentContentSchema),
    sources: parsesAs(z.array(z.object({ label: z.string() }))),
  },
  general_resume: {
    content: parsesAs(GeneralResumeSchema),
    sources: parsesAs(z.array(z.object({ label: z.string() }))),
  },
  discovery_sources: { url: isWebAddress },
  discovered_jobs: {
    url: isWebAddress,
    status: isOneOf(["new", "saved", "dismissed"]),
    matched_skills: parsesAs(z.array(z.string())),
  },
  discovery_settings: { preferences: parsesAs(DiscoveryPreferencesSchema.partial()) },
};

type Column = { name: string; type: string; notnull: number; dflt_value: string | null; pk: number };

const fitsColumn = (value: Row[string], column: Column) => {
  if (value === null) return column.notnull === 0 && column.pk === 0;
  if (column.type === "BLOB") return typeof value === "object";
  // SQLite keeps fractions in INTEGER columns, and AI scores can have them.
  if (column.type === "INTEGER") return typeof value === "number";
  return typeof value === "string";
};

function summarize({ createdAt, tables }: Pick<Backup, "createdAt" | "tables">): BackupSummary {
  const profile = tables.profile[0];
  return {
    createdAt,
    name: profile ? ProfileSchema.parse(JSON.parse(profile.data as string)).contact.fullName : "",
    resume: (tables.resume_file[0]?.name as string | undefined) ?? null,
    generalResume: tables.general_resume.length > 0,
    answers: tables.answers.filter((row) => (row.answer as string).trim()).length,
    applications: tables.jobs.length,
    documents: tables.documents.length,
    searches: tables.discovery_sources.length + tables.position_searches.length,
  };
}

export function createBackupStore(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS restore_undo (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      restored_at TEXT NOT NULL,
      data TEXT NOT NULL
    );
  `);

  const columnsOf = (table: TableName) =>
    db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Column[];

  const readAll = (): Backup => {
    const tables = {} as Record<TableName, Row[]>;
    for (const table of BACKUP_TABLES) {
      tables[table] = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map((row) =>
        Object.fromEntries(
          Object.entries(row).map(([name, value]) => [
            name,
            value instanceof Uint8Array
              ? { base64: Buffer.from(value).toString("base64") }
              : (value as string | number | null),
          ]),
        ),
      );
    }
    return { format: FORMAT, version: VERSION, createdAt: new Date().toISOString(), tables };
  };

  /** Checks a backup file completely, or throws a BackupError. Changes nothing. */
  const parse = (text: string): Backup => {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new BackupError("This isn't a Draftline backup file.");
    }
    if ((json as { format?: unknown } | null)?.format !== FORMAT) {
      throw new BackupError("This isn't a Draftline backup file.");
    }
    const version = (json as { version?: unknown }).version;
    if (typeof version === "number" && version > VERSION) throw new BackupError(TOO_NEW);
    const parsed = BackupSchema.safeParse(json);
    if (!parsed.success) throw new BackupError(DAMAGED);

    const known = new Set<string>(BACKUP_TABLES);
    if (Object.keys(parsed.data.tables).some((table) => !known.has(table))) {
      throw new BackupError(TOO_NEW);
    }
    const tables = {} as Record<TableName, Row[]>;
    for (const table of BACKUP_TABLES) {
      const rows = parsed.data.tables[table] ?? (ADDED_LATER.has(table) ? [] : undefined);
      if (!rows) throw new BackupError(DAMAGED);
      const columns = columnsOf(table);
      const names = new Set(columns.map((column) => column.name));
      for (const row of rows) {
        if (Object.keys(row).some((name) => !names.has(name))) throw new BackupError(TOO_NEW);
        for (const column of columns) {
          const value = row[column.name];
          // Columns added since the backup was made get their default.
          const fits =
            value === undefined
              ? column.pk === 0 && (column.notnull === 0 || column.dflt_value !== null)
              : fitsColumn(value, column) &&
                (value === null || (VALUE_CHECKS[table]?.[column.name]?.(value) ?? true));
          if (!fits) throw new BackupError(DAMAGED);
        }
      }
      tables[table] = rows;
    }
    return { ...parsed.data, tables };
  };

  /** Swaps in the backup's data and keeps what was there for undo. */
  const replaceWith = (backup: Backup) => {
    const previous = JSON.stringify(readAll());
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const table of BACKUP_TABLES) {
        db.exec(`DELETE FROM ${table}`);
        for (const row of backup.tables[table]) {
          // Names were checked against the real columns in parse().
          const names = Object.keys(row);
          db.prepare(
            `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
          ).run(
            ...names.map((name): SQLInputValue => {
              const value = row[name]!;
              return typeof value === "object" && value !== null
                ? Buffer.from(value.base64, "base64")
                : value;
            }),
          );
        }
      }
      db.prepare(
        `INSERT INTO restore_undo (id, restored_at, data) VALUES (1, ?, ?)
         ON CONFLICT (id) DO UPDATE SET restored_at = excluded.restored_at, data = excluded.data`,
      ).run(new Date().toISOString(), previous);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      // Two rows with the same id or address: the file was edited.
      if (/constraint/i.test((error as Error).message)) throw new BackupError(DAMAGED);
      throw error;
    }
  };

  return {
    /** The backup file's text. */
    createBackup: (): string => JSON.stringify(readAll()),

    /** What a backup file holds. Throws a BackupError if it can't be restored. */
    checkBackup: (text: string): BackupSummary => summarize(parse(text)),

    restoreBackup: (text: string): void => replaceWith(parse(text)),

    /** What is saved now, and when the last restore that can be undone was. */
    getBackupInfo(): BackupInfo {
      const undo = db.prepare("SELECT restored_at AS at FROM restore_undo WHERE id = 1").get();
      return { current: summarize(readAll()), restoredAt: (undo?.at as string | undefined) ?? null };
    },

    /** Goes back to the data from before the last restore. False if there is none. */
    undoRestore(): boolean {
      const undo = db.prepare("SELECT data FROM restore_undo WHERE id = 1").get();
      if (!undo) return false;
      replaceWith(parse(undo.data as string));
      return true;
    },

    /** Every application as CSV, newest first, for a spreadsheet. */
    exportApplicationsCsv(): string {
      const rows = db
        .prepare(
          `SELECT company, title, location, status, applied_at, follow_up_at, analysis, notes, url,
             created_at FROM jobs ORDER BY created_at DESC`,
        )
        .all() as unknown as Array<Record<string, string | null>>;
      const lines = [
        ["Company", "Job title", "Location", "Status", "Applied", "Follow up", "Fit score", "Notes", "Link", "Added"],
        ...rows.map((row) => [
          row.company,
          row.title,
          row.location,
          APPLICATION_STATUS_LABELS[row.status as ApplicationStatus],
          row.applied_at?.slice(0, 10),
          row.follow_up_at,
          row.analysis ? String((JSON.parse(row.analysis) as { score: number }).score) : "",
          row.notes,
          row.url,
          row.created_at?.slice(0, 10),
        ]),
      ];
      // The mark at the start tells Excel the file is UTF-8.
      return `\uFEFF${lines.map((line) => line.map(csvCell).join(",")).join("\r\n")}\r\n`;
    },
  };
}

/**
 * Job details come from websites, and spreadsheets run cells starting with
 * these characters as formulas. A leading apostrophe makes them plain text.
 */
function csvCell(value: string | null | undefined): string {
  const text = value ?? "";
  const safe = /^\s*[=+\-@]|^[\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}
