/**
 * The Resume tab: one general resume for any application.
 *
 * Flow: write it with AI (or start from the profile as it is), choose a
 * template, edit it, then download it or make it the resume the extension
 * attaches. Edits save by themselves, and the preview and checks follow.
 *
 * Names, employers, titles, dates and schools come from the profile, so they
 * are changed there. The tab reads the profile again each time it's opened.
 */
import { useEffect, useRef, useState } from "react";
import {
  RESUME_TEMPLATE_INFO,
  RESUME_TEMPLATES,
  type GeneralResume,
  type GeneralResumeView,
  type Profile,
  type ResumeBullet,
  type ResumeTemplate,
} from "@draftline/shared";
import { api } from "./api";

const SAVE_DELAY_MS = 700;

const move = <T,>(list: T[], index: number, by: number): T[] => {
  const next = [...list];
  const [item] = next.splice(index, 1);
  next.splice(index + by, 0, item!);
  return next;
};
const toggleIn = (list: string[], item: string) =>
  list.includes(item) ? list.filter((x) => x !== item) : [...list, item];

/** A small sketch of each template's layout. */
function TemplateSketch({ template }: { template: ResumeTemplate }) {
  const accent = { modern: "#1f5673", sidebar: "#2f5d50" }[template as string] ?? "#333";
  const compact = template === "compact";
  const left = template === "sidebar" ? 32 : compact ? 5 : 9;
  const width = 80 - left - (compact ? 5 : 9);
  const centered = template === "traditional";
  const step = compact ? 4 : 5;
  const rows = Array.from({ length: Math.floor(78 / step) }, (_, i) => i);
  return (
    <svg className="sketch" viewBox="0 0 80 110" aria-hidden="true">
      <rect width="80" height="110" fill="#fff" />
      {template === "sidebar" && (
        <>
          <rect width="26" height="110" fill="#dfe9e4" />
          {[14, 18, 22, 34, 38, 42, 46].map((y) => (
            <rect key={y} x="5" y={y} width="15" height="1.4" fill="#8a9c94" />
          ))}
        </>
      )}
      <rect x={centered ? 22 : left} y="10" width={centered ? 36 : 32} height="5" fill={accent} />
      <rect x={centered ? 14 : left} y="18" width={centered ? 52 : width * 0.8} height="1.4" fill="#aaa" />
      {rows.map((i) => {
        const y = 26 + i * step;
        return i % 5 === 0 ? (
          <g key={i} fill={accent}>
            <rect x={left} y={y - 1} width="18" height="2.2" />
            <rect x={left} y={y + 2} width={width} height="0.5" />
          </g>
        ) : (
          <rect key={i} x={left} y={y} width={width * (i % 5 === 4 ? 0.6 : 0.95)} height="1.4" fill="#bbb" />
        );
      })}
    </svg>
  );
}

function TemplatePicker({
  value,
  onChange,
}: {
  value: ResumeTemplate;
  onChange: (template: ResumeTemplate) => void;
}) {
  return (
    <fieldset className="templates">
      <legend className="sr-only">Template</legend>
      {RESUME_TEMPLATES.map((id) => {
        const { name, description, atsFriendly } = RESUME_TEMPLATE_INFO[id];
        return (
          <label className="template" key={id}>
            <input
              type="radio"
              name="resume-template"
              checked={value === id}
              onChange={() => onChange(id)}
            />
            <TemplateSketch template={id} />
            <span className="template-name">{name}</span>
            <span className={atsFriendly ? "pill approved" : "pill"}>
              {atsFriendly ? "ATS-friendly" : "Not for ATS"}
            </span>
            <span className="muted small-text">{description}</span>
          </label>
        );
      })}
    </fieldset>
  );
}

/** One role's bullets: which to show, in what order, and their wording. */
function RoleEditor({
  role,
  bullets,
  onChange,
}: {
  role: Profile["experience"][number];
  bullets: ResumeBullet[];
  onChange: (bullets: ResumeBullet[]) => void;
}) {
  const hidden = role.bullets.filter((b) => b.text.trim() && !bullets.some((s) => s.id === b.id));
  const setText = (id: string, text: string) =>
    onChange(bullets.map((b) => (b.id === id ? { ...b, text } : b)));

  return (
    <div className="doc-role">
      <div className="doc-role-title">{[role.title, role.company].filter(Boolean).join(", ")}</div>
      {bullets.map((bullet, index) => (
        <div className="choice" key={bullet.id}>
          <input
            type="checkbox"
            checked
            aria-label={`Hide: ${bullet.text}`}
            onChange={() => onChange(bullets.filter((b) => b.id !== bullet.id))}
          />
          <span>
            <textarea
              className="bullet-text"
              rows={2}
              maxLength={2000}
              aria-label={`Bullet ${index + 1}`}
              value={bullet.text}
              onChange={(e) => setText(bullet.id, e.target.value)}
            />
            {bullet.text !== bullet.from && (
              <span className="muted small-text original">
                In your profile: {bullet.from}{" "}
                <button className="ghost small" onClick={() => setText(bullet.id, bullet.from)}>
                  Use this
                </button>
              </span>
            )}
          </span>
          <span className="order">
            <button
              className="ghost small"
              aria-label="Move up"
              disabled={index === 0}
              onClick={() => onChange(move(bullets, index, -1))}
            >
              ↑
            </button>
            <button
              className="ghost small"
              aria-label="Move down"
              disabled={index === bullets.length - 1}
              onClick={() => onChange(move(bullets, index, 1))}
            >
              ↓
            </button>
          </span>
        </div>
      ))}
      {hidden.map((bullet) => (
        <div className="choice off" key={bullet.id}>
          <input
            type="checkbox"
            checked={false}
            aria-label={`Show: ${bullet.text}`}
            onChange={() =>
              onChange([...bullets, { id: bullet.id, text: bullet.text, from: bullet.text }])
            }
          />
          <span>{bullet.text}</span>
        </div>
      ))}
    </div>
  );
}

function ContentEditor({
  draft,
  profile,
  sources,
  onChange,
}: {
  draft: GeneralResume;
  profile: Profile;
  sources: string;
  onChange: (change: Partial<GeneralResume>) => void;
}) {
  return (
    <section className="card">
      <h2>Edit the text</h2>
      <p className="muted note">
        Changes here don't alter your profile. To fix names, employers, dates, education or
        certifications, edit your profile.
      </p>
      <label className="field wide">
        <span>Headline under your name (optional)</span>
        <input
          maxLength={200}
          value={draft.headline}
          onChange={(e) => onChange({ headline: e.target.value })}
        />
      </label>
      <label className="field wide">
        <span>Summary</span>
        <textarea
          rows={4}
          maxLength={3000}
          value={draft.summary}
          onChange={(e) => onChange({ summary: e.target.value })}
        />
      </label>
      {sources && <p className="muted note">Based on: {sources}</p>}

      {profile.experience.length > 0 && <h3 className="doc-heading">Experience</h3>}
      {profile.experience.map((role) => (
        <RoleEditor
          key={role.id}
          role={role}
          bullets={draft.roles.find((r) => r.roleId === role.id)?.bullets ?? []}
          onChange={(bullets) =>
            onChange({
              roles: draft.roles.map((r) => (r.roleId === role.id ? { ...r, bullets } : r)),
            })
          }
        />
      ))}

      {profile.projects.length > 0 && <h3 className="doc-heading">Projects</h3>}
      {profile.projects.map((project) => {
        const shown = draft.projectIds.includes(project.id);
        return (
          <label className={shown ? "choice" : "choice off"} key={project.id}>
            <input
              type="checkbox"
              checked={shown}
              onChange={() => onChange({ projectIds: toggleIn(draft.projectIds, project.id) })}
            />
            <span>{project.name}</span>
          </label>
        );
      })}

      {profile.skills.length > 0 && (
        <>
          <h3 className="doc-heading">Skills</h3>
          <p className="muted note">Selected skills appear in the order you pick them.</p>
          <div className="chips">
            {[...new Set([...draft.skills, ...profile.skills])].map((skill) => (
              <button
                key={skill}
                className="chip"
                aria-pressed={draft.skills.includes(skill)}
                onClick={() => onChange({ skills: toggleIn(draft.skills, skill) })}
              >
                {skill}
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

export function ResumePage({ active, onAttached }: { active: boolean; onAttached: () => void }) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [aiConfigured, setAiConfigured] = useState(false);
  const [view, setViewState] = useState<GeneralResumeView | null>(null);
  /** Changes with every reply, since a profile edit changes the PDF too. */
  const [pdfVersion, setPdfVersion] = useState(0);
  const [draft, setDraft] = useState<GeneralResume | null>(null);
  const [target, setTarget] = useState("");
  const [template, setTemplate] = useState<ResumeTemplate>("classic");
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<"writing" | "attaching" | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Edits not yet saved. A ref too, so late replies can see newer edits. */
  const [unsaved, setUnsaved] = useState(false);
  const latest = useRef<GeneralResume | null>(null);
  const pending = useRef(false);

  const setView = (next: GeneralResumeView | null) => {
    setViewState(next);
    setPdfVersion(Date.now());
  };

  const show = (next: GeneralResumeView | null) => {
    pending.current = false;
    latest.current = next?.content ?? null;
    setUnsaved(false);
    setView(next);
    setDraft(next?.content ?? null);
    if (next) {
      setTarget(next.content.target);
      setTemplate(next.content.template);
    }
  };

  useEffect(() => {
    if (!active) return;
    let current = true;
    Promise.all([api.getProfile(), api.status(), api.getGeneralResume()])
      .then(([loadedProfile, status, resume]) => {
        if (!current) return;
        setProfile(loadedProfile);
        setAiConfigured(status.aiConfigured);
        if (!pending.current) show(resume);
        setLoaded(true);
        setError(null);
      })
      .catch((e: Error) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [active]);

  /** Saves the latest edits. Throws if that fails; the edits stay on screen. */
  async function save() {
    const content = latest.current;
    if (!pending.current || !content) return;
    const saved = await api.saveGeneralResume(content);
    // Keep anything typed while this was on its way; it saves next.
    if (latest.current !== content) return;
    pending.current = false;
    setUnsaved(false);
    setView(saved);
  }

  useEffect(() => {
    if (!unsaved || busy) return;
    const timer = setTimeout(() => {
      save().then(
        () => setError(null),
        (e: Error) => setError(e.message),
      );
    }, SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [draft, unsaved, busy]);

  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  function edit(change: Partial<GeneralResume>) {
    if (!latest.current) return;
    latest.current = { ...latest.current, ...change };
    pending.current = true;
    setDraft(latest.current);
    setUnsaved(true);
  }

  async function run(step: NonNullable<typeof busy>, work: () => Promise<void>) {
    setBusy(step);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  function write(useAi: boolean) {
    if (
      draft &&
      !window.confirm(
        useAi
          ? "Replace this resume with a new AI draft? Your edits here will be lost."
          : "Replace this resume with your profile's own text? Your edits here will be lost.",
      )
    ) {
      return;
    }
    void run("writing", async () => show(await api.writeGeneralResume({ template, target }, useAi)));
  }

  function attach() {
    void run("attaching", async () => {
      await save();
      const file = await api.resumeMeta();
      if (
        file &&
        view?.attached === "no" &&
        !window.confirm(
          `Replace ${file.name} as the resume the extension attaches? Draftline keeps only one, so make sure you have a copy of that file if you need it.`,
        )
      ) {
        return;
      }
      await api.attachGeneralResume();
      onAttached();
      setView(await api.getGeneralResume());
    });
  }

  if (!loaded || !profile) {
    return error ? (
      <p className="banner error" role="alert">
        {error}
      </p>
    ) : null;
  }

  const attached = unsaved && view?.attached === "current" ? "outdated" : view?.attached;
  const sources = [...new Set(view?.sources.map((s) => s.label))].join("; ");

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Resume</h1>
          <p className="muted">
            One general resume for any application. To fit it to one job, use Applications.
          </p>
        </div>
        {draft && (
          <span className="muted" role="status">
            {!unsaved ? "Saved" : error ? "Not saved" : "Saving…"}
          </span>
        )}
      </div>

      {error && (
        <p className="banner error" role="alert">
          {error}
        </p>
      )}

      <section className="card">
        <h2>{draft ? "Write it again" : "Write your resume"}</h2>
        <p className="muted">
          {aiConfigured
            ? "AI picks your strongest points, tightens the wording and writes a summary. It works only from your profile, which is sent to your AI provider without your email and phone number."
            : "To have AI write it, set up a provider in AI settings. You can also start from your profile's own text."}
        </p>
        <label className="field wide write-target">
          <span>Kind of role you want (optional)</span>
          <input
            maxLength={200}
            placeholder="Backend engineer in fintech"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
          />
        </label>
        <div className="doc-actions">
          <button
            className="primary"
            disabled={!aiConfigured || busy !== null}
            onClick={() => write(true)}
          >
            {busy === "writing" ? "Writing…" : "Write with AI"}
          </button>
          <button className="ghost" disabled={busy !== null} onClick={() => write(false)}>
            Use my profile's text
          </button>
        </div>
      </section>

      <section className="card">
        <h2>Template</h2>
        <p className="muted">
          Many companies use an applicant tracking system (ATS) to read resumes. ATS-friendly
          templates are laid out for that.
        </p>
        <TemplatePicker
          value={template}
          onChange={(next) => {
            setTemplate(next);
            edit({ template: next });
          }}
        />
      </section>

      {draft && view && (
        <div className="resume-layout">
          {/* Locked while the AI writes, since the result replaces it all. */}
          <fieldset className="plain" disabled={busy === "writing"}>
            {view.note && <p className="banner">{view.note}</p>}
            <ContentEditor draft={draft} profile={profile} sources={sources} onChange={edit} />
          </fieldset>

          <div className="resume-side">
            <section className="card">
              <div className="card-head">
                <h2>Preview</h2>
                <a
                  className="ghost"
                  href={api.generalResumePdfUrl(pdfVersion)}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open in a new tab
                </a>
              </div>
              <iframe
                className="resume-preview"
                title="Resume preview"
                src={`${api.generalResumePdfUrl(pdfVersion)}#toolbar=0&navpanes=0&view=FitH`}
              />
              <div className="doc-actions">
                <button
                  className="primary"
                  disabled={busy !== null || attached === "current"}
                  onClick={attach}
                >
                  {attached === "current"
                    ? "Attached to applications"
                    : attached === "outdated"
                      ? "Update the attached resume"
                      : "Attach to applications"}
                </button>
                {unsaved ? (
                  <button className="ghost" disabled>
                    Download PDF
                  </button>
                ) : (
                  <a className="ghost" href={api.generalResumeDownloadUrl} download>
                    Download PDF
                  </a>
                )}
              </div>
              {attached === "outdated" && (
                <p className="muted note">
                  The extension still attaches the version from before your latest changes.
                </p>
              )}
            </section>

            <section className="card">
              <h2>ATS check</h2>
              <p className="muted">
                Draftline reads your PDF back the way these systems do. They all differ, so this
                can't promise a result.
              </p>
              <ul className="checks">
                {view.checks.map(({ ok, text }) => (
                  <li key={text} className={ok ? "" : "check-bad"}>
                    <span aria-hidden="true">{ok ? "✓" : "!"}</span>
                    <span>
                      <span className="sr-only">{ok ? "Passed: " : "Fix: "}</span>
                      {text}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </div>
      )}
    </>
  );
}
