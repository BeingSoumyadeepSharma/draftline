/**
 * The side panel UI. When it opens, and whenever the tab changes, it:
 *   1. loads the profile, saved answers and AI status from the local server
 *   2. asks the content script to scan the page
 *   3. runs match.ts on every field and lists them as Ready to fill,
 *      AI drafts or Needs you
 *   4. on Fill, sends the ticked values to the content script
 *   5. saves an answer for future applications when the user asks (save-answer.ts)
 *
 * AI work (fit check, drafts) goes through the local server, which holds the API
 * key; the panel never calls an AI provider directly.
 */
import { StrictMode, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type {
  Answer,
  AnswerDraft,
  ApiError,
  JobDocuments,
  JobRecord,
  Profile,
  QuestionInput,
  ResumeFileMeta,
  ResumeFilePayload,
  Status,
} from "@draftline/shared";
import { APPLICATION_STATUS_LABELS } from "@draftline/shared";
import { isSensitiveQuestion } from "@draftline/shared/questions";
import {
  COVER_LETTER_VALUE,
  matchField,
  RESUME_VALUE,
  type Decision,
  type MatchData,
} from "../match";
import { isUnsavedOnPage, mentionsCompany, planSave, savedEntryFor } from "../save-answer";
import type {
  ContentMessage,
  FieldDescriptor,
  FillResponse,
  FillResult,
  PageJob,
  ScanResponse,
} from "../types";
import "./sidepanel.css";

const API = "http://127.0.0.1:8787/api";
const WEB_APP = "http://127.0.0.1:5173";

type Row = { field: FieldDescriptor; decision: Decision };
type View =
  | { state: "loading" }
  | { state: "server_down" }
  | { state: "no_form"; reachable: boolean }
  | { state: "ready"; site: string; rows: Row[]; job: PageJob | null; data: MatchData };

/** An AI draft plus the user's edits to it. */
type Draft = AnswerDraft & { value: string };

async function readError(response: Response): Promise<Error> {
  const body = (await response.json().catch(() => null)) as ApiError | null;
  return new Error(body?.error ?? `Request failed (${response.status})`);
}

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(`${API}${path}`);
  if (!response.ok) throw await readError(response);
  return (await response.json()) as T;
}

async function deleteJson<T>(path: string): Promise<T> {
  const response = await fetch(`${API}${path}`, { method: "DELETE" });
  if (!response.ok) throw await readError(response);
  return (await response.json()) as T;
}

async function postJson<T>(path: string, body: unknown, method = "POST"): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw await readError(response);
  return (await response.json()) as T;
}

type PageReply<T> =
  | { kind: "ok"; data: T }
  /** Draftline runs on this page but found no application form. */
  | { kind: "no_form" }
  /** Draftline doesn't run here: another site, or a tab opened before install. */
  | { kind: "unreachable" };

async function sendToPage<T>(message: ContentMessage): Promise<PageReply<T>> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) return { kind: "unreachable" };
  const send = async (): Promise<PageReply<T>> => {
    const data = (await chrome.tabs.sendMessage(tab.id!, message)) as T | undefined;
    return data ? { kind: "ok", data } : { kind: "no_form" };
  };
  try {
    return await send();
  } catch {
    // Nothing on the page is listening. Usually the tab was open when the
    // extension was installed or reloaded, so its copy of Draftline is cut
    // off. Load a fresh copy and ask once more. Chrome only allows this on
    // the job sites listed in the manifest, so other sites still fail here.
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        files: ["content.js"],
      });
      return await send();
    } catch {
      return { kind: "unreachable" };
    }
  }
}

const DRAFTABLE_KINDS = new Set(["text", "textarea", "select", "radio", "buttons"]);

/** Only questions no rule or saved answer covers, and never sensitive ones. */
const canDraft = ({ field, decision }: Row) =>
  decision.status === "needs_you" &&
  decision.canDraft === true &&
  DRAFTABLE_KINDS.has(field.kind) &&
  !isSensitiveQuestion(field.label);

const sourceLabels = (sources: { label: string }[]) =>
  [...new Set(sources.map((s) => s.label))].join("; ");

/** The job at the top of the panel, with the fit check and its result. */
function JobCard({
  job,
  record,
  aiReady,
  analyzing,
  onAnalyze,
}: {
  job: PageJob;
  record: JobRecord | null;
  aiReady: boolean;
  analyzing: boolean;
  onAnalyze: (refresh: boolean) => void;
}) {
  const analysis = record?.analysis;
  const title = record?.title || job.title || "This job";
  const details = [record?.company || job.company, record?.location || job.location]
    .filter(Boolean)
    .join(" · ");

  return (
    <section className="job">
      <div className="job-head">
        <div>
          <div className="job-title">{title}</div>
          {details && <div className="row-note">{details}</div>}
        </div>
        {analysis && (
          <div className="score" title="AI estimate of how well your profile covers the must-haves">
            {analysis.score}
            <span>/100 fit</span>
          </div>
        )}
      </div>

      {!aiReady ? (
        <p className="row-note">
          Set up an AI provider in Draftline's AI settings to check fit and
          draft answers.
        </p>
      ) : analysis ? (
        <>
          <p className="verdict">{analysis.verdict}</p>
          <details>
            <summary>Strengths and gaps</summary>
            {analysis.strengths.length > 0 && (
              <>
                <h3>Strengths</h3>
                <ul>
                  {analysis.strengths.map((s, i) => (
                    <li key={i}>
                      {s.point}
                      <span className="row-note"> ({sourceLabels(s.sources)})</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {analysis.gaps.length > 0 && (
              <>
                <h3>Gaps</h3>
                <ul>
                  {analysis.gaps.map((gap, i) => (
                    <li key={i}>{gap}</li>
                  ))}
                </ul>
              </>
            )}
            <button
              className="ghost small"
              disabled={analyzing}
              onClick={() => onAnalyze(true)}
            >
              {analyzing ? "Checking…" : "Check again"}
            </button>
          </details>
        </>
      ) : (
        <button className="ghost" disabled={analyzing} onClick={() => onAnalyze(false)}>
          {analyzing ? "Checking fit…" : "Check fit with AI"}
        </button>
      )}
    </section>
  );
}

const shortDate = (iso: string) =>
  new Date(iso.length === 10 ? `${iso}T00:00:00` : iso).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
  });

/** Where this application stands in the tracker, with a manual "applied" button. */
function TrackingLine({
  record,
  marking,
  onMarkApplied,
}: {
  record: JobRecord;
  marking: boolean;
  onMarkApplied: () => void;
}) {
  const parts = [APPLICATION_STATUS_LABELS[record.status]];
  if (record.appliedAt) parts.push(`applied ${shortDate(record.appliedAt)}`);
  if (record.followUpAt) parts.push(`follow up ${shortDate(record.followUpAt)}`);
  return (
    <div className="tracking-line">
      <span className="row-note">Tracker: {parts.join(" · ")}</span>
      {record.status === "saved" && (
        <button className="ghost small" disabled={marking} onClick={onMarkApplied}>
          {marking ? "Saving…" : "Mark as applied"}
        </button>
      )}
    </div>
  );
}

type DocumentKind = "resume" | "cover_letter";

/**
 * This job's resume and cover letter, one row each. Each row says what will
 * be attached when filling and offers the next step: write it with AI,
 * review it in Draftline, or discard a draft to go back to the saved resume.
 */
function DocumentsCard({
  documents,
  savedResume,
  aiReady,
  busy,
  onCreate,
  onDiscard,
  onReview,
}: {
  documents: JobDocuments | null;
  /** File name of the resume saved in Draftline, if any. */
  savedResume: string | null;
  aiReady: boolean;
  /** The document being written or discarded right now, if any. */
  busy: DocumentKind | null;
  onCreate: (kind: DocumentKind) => void;
  onDiscard: (kind: DocumentKind) => void;
  onReview: () => void;
}) {
  // Without an approved tailored resume, filling attaches the saved one.
  const fallback = savedResume
    ? `your saved resume (${savedResume}) is attached`
    : "no resume is attached, as none is saved in Draftline";
  const rows = [
    { kind: "resume" as const, label: "Resume", doc: documents?.resume, action: "Tailor with AI" },
    {
      kind: "cover_letter" as const,
      label: "Cover letter",
      doc: documents?.coverLetter,
      action: "Write with AI",
    },
  ];
  /** What filling will attach for this row, in plain words. */
  const status = (row: (typeof rows)[number]) => {
    if (row.doc?.status === "approved") return "Tailored version approved. It's attached.";
    if (row.doc) {
      return row.kind === "resume"
        ? `Tailored draft waiting for your review. Until you approve it, ${fallback}.`
        : "Draft waiting for your review. It's attached once you approve it.";
    }
    if (row.kind === "resume") {
      return savedResume ? `Not tailored, so ${fallback}.` : "Not tailored, and none is saved in Draftline.";
    }
    return "None. Nothing is attached.";
  };
  return (
    <section className="job docs">
      <div className="job-title">Documents for this job</div>
      {rows.map((row) => (
        <div key={row.kind} className="doc-row">
          <div className="doc-label">{row.label}</div>
          <p className="row-note">{status(row)}</p>
          <div className="docs-actions">
            {row.doc ? (
              <>
                <button className="ghost small" onClick={onReview}>
                  {row.doc.status === "approved" ? "View" : "Review and approve"}
                </button>
                <button
                  className="ghost small"
                  disabled={busy !== null}
                  onClick={() => onDiscard(row.kind)}
                >
                  {busy === row.kind
                    ? "Discarding…"
                    : row.kind === "resume"
                      ? "Use saved resume"
                      : "Discard"}
                </button>
              </>
            ) : (
              aiReady && (
                <button
                  className="ghost small"
                  disabled={busy !== null}
                  onClick={() => onCreate(row.kind)}
                >
                  {busy === row.kind ? "Writing…" : row.action}
                </button>
              )
            )}
          </div>
        </div>
      ))}
    </section>
  );
}

/** A list for questions with known choices, otherwise a text box. */
function AnswerInput({
  field,
  value,
  placeholder,
  autoFocus,
  onChange,
}: {
  field: FieldDescriptor;
  value: string;
  placeholder: string;
  autoFocus?: boolean;
  onChange: (value: string) => void;
}) {
  if (field.options.length > 0) {
    return (
      <select
        aria-label={field.label}
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">Choose…</option>
        {field.options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    );
  }
  return (
    <textarea
      aria-label={field.label}
      autoFocus={autoFocus}
      rows={field.kind === "textarea" ? 6 : 2}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/** A question with nothing saved for it, and a way to save an answer. */
function UnsavedRow({
  field,
  note,
  canSave,
  editing,
  savedAs,
  saving,
  onEdit,
  onChange,
  onSave,
  onCancel,
}: {
  field: FieldDescriptor;
  note: string;
  canSave: boolean;
  /** The answer being written, or undefined while the editor is closed. */
  editing: string | undefined;
  /** The existing saved question this answer will be stored under, if any. */
  savedAs: string | null;
  saving: boolean;
  onEdit: () => void;
  onChange: (value: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="row manual">
      <div className="row-body">
        <span className="row-label">
          {field.label}
          {field.required && <span className="req"> required</span>}
        </span>
        <span className="row-note">{note}</span>
        {canSave && editing === undefined && (
          <div className="docs-actions">
            <button className="ghost small" onClick={onEdit}>
              Save an answer
            </button>
          </div>
        )}
        {editing !== undefined && (
          <>
            <AnswerInput
              field={field}
              value={editing}
              placeholder="Your answer"
              autoFocus
              onChange={onChange}
            />
            <span className="row-note">
              {savedAs && savedAs !== field.label
                ? `Saved as your answer to "${savedAs}" and used for similar questions.`
                : "Used whenever an application asks this question."}
            </span>
            <div className="docs-actions">
              <button
                className="ghost small"
                disabled={saving || !editing.trim()}
                onClick={onSave}
              >
                {saving ? "Saving…" : "Save for next time"}
              </button>
              <button className="ghost small" disabled={saving} onClick={onCancel}>
                Cancel
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * One AI draft: editable, unticked until the user chooses it, with its
 * sources and any warnings. Can't be ticked while empty or over the limit.
 */
function DraftRow({
  field,
  draft,
  checked,
  result,
  saved,
  saving,
  onToggle,
  onChange,
  onSave,
}: {
  field: FieldDescriptor;
  draft: Draft;
  checked: boolean;
  result?: FillResult;
  /** The text as it stands now is already a saved answer. */
  saved: boolean;
  saving: boolean;
  onToggle: () => void;
  onChange: (value: string) => void;
  onSave: () => void;
}) {
  const over = field.maxLength ? draft.value.length > field.maxLength : false;
  return (
    <div className="row draft">
      <input
        type="checkbox"
        aria-label={`Fill ${field.label}`}
        checked={checked}
        disabled={!draft.value.trim() || over}
        onChange={onToggle}
      />
      <div className="row-body">
        <span className="row-label">{field.label}</span>
        <AnswerInput
          field={field}
          value={draft.value}
          placeholder="No draft. Write your own answer."
          onChange={onChange}
        />
        {field.maxLength && (
          <span className={over ? "row-error" : "row-note"}>
            {draft.value.length} / {field.maxLength} characters
          </span>
        )}
        {draft.sources.length > 0 && (
          <span className="row-note">Based on: {sourceLabels(draft.sources)}</span>
        )}
        {draft.unsupported && (
          <span className="row-warn">
            This doesn't cite anything from your profile. Check it carefully.
          </span>
        )}
        {draft.note && <span className="row-note">{draft.note}</span>}
        {result && !result.ok && <span className="row-error">{result.reason}</span>}
        <div className="docs-actions">
          <button
            className="ghost small"
            disabled={saved || saving || !draft.value.trim()}
            onClick={onSave}
          >
            {saved ? "Saved for next time" : saving ? "Saving…" : "Save for next time"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Holds the panel's state and runs scan, fit check, drafting and fill. */
function App() {
  const [view, setView] = useState<View>({ state: "loading" });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [results, setResults] = useState<FillResult[] | null>(null);
  const [filling, setFilling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aiReady, setAiReady] = useState(false);
  const [jobRecord, setJobRecord] = useState<JobRecord | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [documents, setDocuments] = useState<JobDocuments | null>(null);
  const [creatingDoc, setCreatingDoc] = useState<DocumentKind | null>(null);
  const [savedResume, setSavedResume] = useState<string | null>(null);
  const [marking, setMarking] = useState(false);
  /** Answers being written to save, by field key. */
  const [editing, setEditing] = useState<Record<string, string>>({});
  /** What was saved from this panel, by field key. */
  const [savedValues, setSavedValues] = useState<Record<string, string>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const jobUrl = useRef<string | null>(null);

  const scan = useCallback(async () => {
    setResults(null);
    setError(null);

    let data;
    try {
      const [profile, answers, resume, status] = await Promise.all([
        getJson<Profile>("/profile"),
        getJson<Answer[]>("/answers"),
        getJson<ResumeFileMeta | null>("/resume/meta"),
        getJson<Status>("/status"),
      ]);
      data = { profile, answers, resumeName: resume?.name ?? null };
      setSavedResume(data.resumeName);
      setAiReady(status.aiConfigured);
    } catch {
      setView({ state: "server_down" });
      return;
    }

    const reply = await sendToPage<ScanResponse>({ type: "scan" });
    if (reply.kind !== "ok") {
      setView({ state: "no_form", reachable: reply.kind === "no_form" });
      return;
    }
    const page = reply.data;

    // The saved job and its documents decide which files get attached, so
    // they're loaded before matching.
    const url = page.job?.url ?? null;
    let record: JobRecord | null = null;
    let docs: JobDocuments | null = null;
    if (page.job && url) {
      // Saving the job here is what logs it in the tracker. A short or
      // unreadable description can't be saved, so fall back to a lookup.
      record = await postJson<JobRecord>("/jobs/analyze?save_only=1", page.job).catch(() =>
        getJson<JobRecord | null>(`/jobs/lookup?url=${encodeURIComponent(url)}`).catch(() => null),
      );
      if (record) {
        docs = await getJson<JobDocuments>(`/jobs/${record.id}/documents`).catch(() => null);
      }
    }
    const tailored = {
      resume: docs?.resume?.status === "approved" ? "Tailored resume (approved)" : null,
      coverLetter:
        docs?.coverLetter?.status === "approved" ? "Tailored cover letter (approved)" : null,
    };

    const matchData: MatchData = { ...data, tailored };
    const rows = page.fields.map((field) => ({
      field,
      decision: matchField(field, matchData),
    }));
    setView({ state: "ready", site: page.site, rows, job: page.job, data: matchData });
    setSelected(
      new Set(
        rows
          .filter((row) => row.decision.status === "ready")
          .map((row) => row.field.key),
      ),
    );

    // Answers being written and drafts belong to one job; keep them across rescans of it.
    if (url !== jobUrl.current) {
      jobUrl.current = url;
      setDrafts({});
      setEditing({});
      setSavedValues({});
    }
    setJobRecord(record);
    setDocuments(docs);
  }, []);

  useEffect(() => {
    void scan();
    const rescan = () => void scan();
    const onUpdated = (_id: number, info: { status?: string }) => {
      if (info.status === "complete") rescan();
    };
    // A multi-step form moved to a new step in the tab being shown.
    const onPageChanged = async (
      message: { type?: string },
      sender: chrome.runtime.MessageSender,
    ) => {
      if (message.type !== "page-changed") return;
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (sender.tab?.id === tab?.id) rescan();
    };
    chrome.tabs.onActivated.addListener(rescan);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.runtime.onMessage.addListener(onPageChanged);
    return () => {
      chrome.tabs.onActivated.removeListener(rescan);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.runtime.onMessage.removeListener(onPageChanged);
    };
  }, [scan]);

  async function analyze(refresh: boolean) {
    if (view.state !== "ready" || !view.job) return;
    setAnalyzing(true);
    setError(null);
    try {
      setJobRecord(
        await postJson<JobRecord>(
          `/jobs/analyze${refresh ? "?refresh=1" : ""}`,
          view.job,
        ),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAnalyzing(false);
    }
  }

  /** The saved job for this page, saving it first (no AI) if needed. */
  async function ensureJob(): Promise<JobRecord | null> {
    if (jobRecord) return jobRecord;
    if (view.state !== "ready" || !view.job) return null;
    const record = await postJson<JobRecord>("/jobs/analyze?save_only=1", view.job);
    setJobRecord(record);
    return record;
  }

  /** Throws away this job's tailored document; the saved resume is used again. */
  async function discardDocument(kind: DocumentKind) {
    if (!jobRecord) return;
    const name = kind === "resume" ? "tailored resume" : "cover letter";
    if (!confirm(`Discard the ${name} for this job? This can't be undone.`)) return;
    setCreatingDoc(kind);
    setError(null);
    try {
      setDocuments(await deleteJson<JobDocuments>(`/jobs/${jobRecord.id}/documents/${kind}`));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCreatingDoc(null);
    }
  }

  /** Asks the AI to write the one document the user chose. */
  async function createDocument(kind: DocumentKind) {
    setCreatingDoc(kind);
    setError(null);
    try {
      const record = await ensureJob();
      if (!record) return;
      setDocuments(await postJson<JobDocuments>(`/jobs/${record.id}/documents/${kind}/generate`, {}));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCreatingDoc(null);
    }
  }

  /** For when the site's confirmation page wasn't recognized, or applying elsewhere. */
  async function markApplied() {
    if (!jobRecord) return;
    setMarking(true);
    setError(null);
    try {
      setJobRecord(
        await postJson<JobRecord>("/jobs/applied", {
          url: jobRecord.url,
          title: jobRecord.title,
          company: jobRecord.company,
          source: "manual",
        }),
      );
      void chrome.runtime.sendMessage({ type: "refresh-badge" }).catch(() => {});
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setMarking(false);
    }
  }

  /** Opens this job's documents in the Draftline web app to edit and approve. */
  function openReview() {
    if (jobRecord) {
      void chrome.tabs.create({ url: `${WEB_APP}/#/applications/${jobRecord.id}` });
    }
  }

  async function draftAll() {
    if (view.state !== "ready" || !view.job) return;
    setDrafting(true);
    setError(null);
    try {
      // Drafting needs the job saved, but not a fit check.
      const record =
        jobRecord ??
        (await postJson<JobRecord>("/jobs/analyze?save_only=1", view.job));
      setJobRecord(record);
      const questions: QuestionInput[] = view.rows
        .filter((row) => canDraft(row) && !drafts[row.field.key])
        .map(({ field }) => ({
          key: field.key,
          label: field.label,
          // Yes/No buttons are offered to the AI as a radio question.
          kind: (field.kind === "buttons" ? "radio" : field.kind) as QuestionInput["kind"],
          options: field.options,
          maxLength: field.maxLength ?? null,
        }));
      const { answers } = await postJson<{ answers: AnswerDraft[] }>(
        `/jobs/${record.id}/answers`,
        { questions },
      );
      setDrafts((current) => ({
        ...current,
        ...Object.fromEntries(
          answers.map((answer) => [answer.key, { ...answer, value: answer.answer }]),
        ),
      }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDrafting(false);
    }
  }

  async function fill() {
    if (view.state !== "ready") return;
    setFilling(true);
    setError(null);
    try {
      const fields = view.rows.flatMap(({ field, decision }) => {
        if (!selected.has(field.key)) return [];
        const draft = drafts[field.key];
        if (draft) return draft.value.trim() ? [{ key: field.key, value: draft.value }] : [];
        return decision.status === "ready" || decision.status === "confirm"
          ? [{ key: field.key, value: decision.value }]
          : [];
      });
      // Fetch only the files this fill needs: the approved tailored resume
      // for this job if there is one, otherwise the default resume.
      const files: Record<string, ResumeFilePayload> = {};
      const uses = (value: string) => fields.some((f) => f.value === value);
      if (uses(RESUME_VALUE)) {
        files[RESUME_VALUE] =
          jobRecord && documents?.resume?.status === "approved"
            ? await getJson<ResumeFilePayload>(`/jobs/${jobRecord.id}/documents/resume/file`)
            : await getJson<ResumeFilePayload>("/resume/file");
      }
      if (uses(COVER_LETTER_VALUE) && jobRecord) {
        files[COVER_LETTER_VALUE] = await getJson<ResumeFilePayload>(
          `/jobs/${jobRecord.id}/documents/cover_letter/file`,
        );
      }
      const reply = await sendToPage<FillResponse>({
        type: "fill",
        fields,
        files,
      });
      if (reply.kind !== "ok") {
        throw new Error("Lost contact with the page. Reload it.");
      }
      setResults(reply.data.results);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setFilling(false);
    }
  }

  function closeEditor(key: string) {
    setEditing(({ [key]: _closed, ...rest }) => rest);
  }

  /** Opens the editor with whatever the user has typed on the page so far. */
  async function editAnswer(field: FieldDescriptor) {
    const reply = await sendToPage<ScanResponse>({ type: "scan" });
    const onPage =
      reply.kind === "ok" ? reply.data.fields.find((f) => f.key === field.key) : undefined;
    setEditing((current) => ({
      ...current,
      [field.key]: onPage?.currentValue ?? field.currentValue,
    }));
  }

  /** Saves an answer for future applications. The page itself isn't changed. */
  async function saveAnswer(field: FieldDescriptor, value: string) {
    if (view.state !== "ready") return;
    const company = jobRecord?.company || view.job?.company || "";
    if (
      mentionsCompany(value, company) &&
      !confirm(
        `This answer mentions ${company}, and will also be used at other companies. Save it anyway?`,
      )
    ) {
      return;
    }
    setSavingKey(field.key);
    setError(null);
    try {
      // Read again: answers may have been edited in the web app since the scan.
      const latest = await getJson<Answer[]>("/answers");
      const existing = savedEntryFor(field.label, latest)?.answer.trim();
      if (existing && existing !== savedValues[field.key] && existing !== value.trim()) {
        throw new Error(
          "You already have a different saved answer for this question. Edit it under Saved answers in Draftline.",
        );
      }
      const { id, input } = planSave(field.label, value, latest);
      const saved = id
        ? await postJson<Answer>(`/answers/${id}`, input, "PUT")
        : await postJson<Answer>("/answers", input);
      const answers = id ? latest.map((a) => (a.id === id ? saved : a)) : [...latest, saved];
      setSavedValues((current) => ({ ...current, [field.key]: saved.answer }));
      closeEditor(field.key);

      // Questions this answer now covers become ready to fill. Everything
      // else, including the user's ticks, stays as it was.
      const data = { ...view.data, answers };
      const covered = view.rows.flatMap((row) => {
        if (row.decision.status !== "needs_you" || !row.decision.canSave) return [];
        const decision = matchField(row.field, data);
        return decision.status === "needs_you" && decision.canSave ? [] : [{ ...row, decision }];
      });
      const byKey = new Map(covered.map((row) => [row.field.key, row]));
      setView((current) =>
        // A rescan may have replaced the view meanwhile; it has newer answers.
        current === view
          ? { ...view, data, rows: view.rows.map((row) => byKey.get(row.field.key) ?? row) }
          : current,
      );
      setSelected((current) => {
        const next = new Set(current);
        for (const row of covered) {
          // An AI draft is only ever ticked by the user.
          if (row.decision.status === "ready" && !drafts[row.field.key]) next.add(row.field.key);
        }
        return next;
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSavingKey(null);
    }
  }

  function toggle(key: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }

  function editDraft(key: string, value: string) {
    setDrafts((current) => ({ ...current, [key]: { ...current[key]!, value } }));
    // An emptied or over-long answer can't stay ticked.
    const limit =
      view.state === "ready"
        ? view.rows.find((r) => r.field.key === key)?.field.maxLength
        : undefined;
    if (!value.trim() || (limit && value.length > limit)) {
      setSelected((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  }

  if (view.state === "loading") return <p className="muted pad">Reading…</p>;

  if (view.state === "server_down") {
    return (
      <div className="pad">
        <h1>Draftline isn't running</h1>
        <p className="muted">Run pnpm dev in the project folder, then retry.</p>
        <button className="primary" onClick={() => void scan()}>
          Retry
        </button>
      </div>
    );
  }

  if (view.state === "no_form") {
    return (
      <div className="pad">
        <h1>No application form found</h1>
        <p className="muted">
          {view.reachable
            ? "Draftline is running on this page but can't see the form. If it's behind an Apply button, open it, then check again."
            : "Draftline can't run on this page. It works on Greenhouse, Lever, Ashby, Workday and LinkedIn Easy Apply. If this is one of them, reload the page, then check again."}
        </p>
        <button className="ghost" onClick={() => void scan()}>
          Check again
        </button>
      </div>
    );
  }

  const fillable = view.rows.filter(
    (r) =>
      !drafts[r.field.key] &&
      (r.decision.status === "ready" || r.decision.status === "confirm"),
  );
  const drafted = view.rows.filter((r) => drafts[r.field.key]);
  const manual = view.rows.filter(
    (r) => r.decision.status === "needs_you" && !drafts[r.field.key],
  );
  const draftable = manual.filter(canDraft);
  const skipped = view.rows.filter((r) => r.decision.status === "skip").length;
  const unsaved = view.rows.filter(
    (r) => !drafts[r.field.key] && isUnsavedOnPage(r.field, view.data),
  );
  const unsavedRow = (field: FieldDescriptor, note: string, canSave: boolean) => (
    <UnsavedRow
      key={field.key}
      field={field}
      note={note}
      canSave={canSave}
      editing={editing[field.key]}
      savedAs={savedEntryFor(field.label, view.data.answers)?.question ?? null}
      saving={savingKey === field.key}
      onEdit={() => void editAnswer(field)}
      onChange={(value) => setEditing((current) => ({ ...current, [field.key]: value }))}
      onSave={() => void saveAnswer(field, editing[field.key] ?? "")}
      onCancel={() => closeEditor(field.key)}
    />
  );
  const resultFor = (key: string) => results?.find((r) => r.key === key);
  const filledCount = results?.filter((r) => r.ok).length ?? 0;

  return (
    <div className="pad">
      <header className="head">
        <h1>{view.site} application</h1>
        <button className="ghost" onClick={() => void scan()}>
          Rescan
        </button>
      </header>

      {view.job ? (
        <JobCard
          job={view.job}
          record={jobRecord}
          aiReady={aiReady}
          analyzing={analyzing}
          onAnalyze={(refresh) => void analyze(refresh)}
        />
      ) : (
        <p className="row-note">
          Draftline couldn't read the job description on this page, so AI
          features are off here.
        </p>
      )}

      {jobRecord && (
        <TrackingLine record={jobRecord} marking={marking} onMarkApplied={() => void markApplied()} />
      )}

      {view.job && (aiReady || documents?.resume || documents?.coverLetter) && (
        <DocumentsCard
          documents={documents}
          savedResume={savedResume}
          aiReady={aiReady}
          busy={creatingDoc}
          onCreate={(kind) => void createDocument(kind)}
          onDiscard={(kind) => void discardDocument(kind)}
          onReview={openReview}
        />
      )}

      {results && (
        <p className="banner" role="status">
          Filled {filledCount} of {results.length}. Check the form on the page.
        </p>
      )}
      {error && (
        <p className="banner error" role="alert">
          {error}
        </p>
      )}

      {fillable.length > 0 && (
        <section>
          <h2>Ready to fill</h2>
          {fillable.map(({ field, decision }) => {
            if (decision.status !== "ready" && decision.status !== "confirm") {
              return null;
            }
            const result = resultFor(field.key);
            return (
              <label className="row" key={field.key}>
                <input
                  type="checkbox"
                  checked={selected.has(field.key)}
                  onChange={() => toggle(field.key)}
                />
                <span className="row-body">
                  <span className="row-label">{field.label}</span>
                  <span className="row-value">
                    {decision.value === RESUME_VALUE
                      ? decision.source
                      : decision.value}
                  </span>
                  {decision.note && (
                    <span className="row-note">{decision.note}</span>
                  )}
                  {result && !result.ok && (
                    <span className="row-error">{result.reason}</span>
                  )}
                </span>
              </label>
            );
          })}
        </section>
      )}

      {drafted.length > 0 && (
        <section>
          <h2>AI drafts ({drafted.length})</h2>
          <p className="row-note">
            Read and edit each one, then tick the ones you want filled.
          </p>
          {drafted.map(({ field }) => (
            <DraftRow
              key={field.key}
              field={field}
              draft={drafts[field.key]!}
              checked={selected.has(field.key)}
              result={resultFor(field.key)}
              onToggle={() => toggle(field.key)}
              onChange={(value) => editDraft(field.key, value)}
              saved={savedValues[field.key] === drafts[field.key]!.value.trim()}
              saving={savingKey === field.key}
              onSave={() => void saveAnswer(field, drafts[field.key]!.value)}
            />
          ))}
        </section>
      )}

      {manual.length > 0 && (
        <section>
          <div className="section-head">
            <h2>Needs you ({manual.length})</h2>
            {aiReady && view.job && draftable.length > 0 && (
              <button
                className="ghost small"
                disabled={drafting}
                onClick={() => void draftAll()}
              >
                {drafting ? "Drafting…" : `Draft ${draftable.length} with AI`}
              </button>
            )}
          </div>
          {manual.map(({ field, decision }) =>
            decision.status === "needs_you"
              ? unsavedRow(field, decision.reason, decision.canSave === true)
              : null,
          )}
        </section>
      )}

      {unsaved.length > 0 && (
        <section>
          <h2>Answered on the page, not saved ({unsaved.length})</h2>
          {unsaved.map(({ field }) => unsavedRow(field, field.currentValue, true))}
        </section>
      )}

      {skipped > 0 && <p className="muted">{skipped} already filled.</p>}

      <footer className="foot">
        <button
          className="primary"
          disabled={filling || selected.size === 0}
          onClick={() => void fill()}
        >
          {filling
            ? "Filling…"
            : `Fill ${selected.size} ${selected.size === 1 ? "field" : "fields"}`}
        </button>
        <p className="muted">
          Draftline never submits. Review the form and submit it yourself.
        </p>
      </footer>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
