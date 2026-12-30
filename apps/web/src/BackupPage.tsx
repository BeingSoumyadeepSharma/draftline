/**
 * The Backup tab: download everything as one file, restore from such a file,
 * undo the last restore, and export applications for a spreadsheet.
 *
 * Restoring replaces the data under every other tab, so the page reloads
 * afterwards. Otherwise a tab still showing old data could save it back.
 */
import { useEffect, useRef, useState } from "react";
import type { BackupInfo, BackupSummary } from "@draftline/shared";
import { api } from "./api";

const ROWS: Array<[string, (summary: BackupSummary) => string | number]> = [
  ["Name", (s) => s.name || "None"],
  ["Resume", (s) => s.resume ?? "None"],
  ["General resume", (s) => (s.generalResume ? "Yes" : "None")],
  ["Saved answers", (s) => s.answers],
  ["Applications", (s) => s.applications],
  ["Tailored documents", (s) => s.documents],
  ["Companies and searches", (s) => s.searches],
];

const dateTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function BackupPage({ active }: { active: boolean }) {
  const [info, setInfo] = useState<BackupInfo | null>(null);
  const [chosen, setChosen] = useState<{ file: File; summary: BackupSummary } | null>(null);
  const [busy, setBusy] = useState<"checking" | "restoring" | "undoing" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (active) api.backupInfo().then(setInfo, (e: Error) => setError(e.message));
  }, [active]);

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

  const check = (file: File) =>
    run("checking", async () => {
      setChosen(null);
      const summary = await api.checkBackup(file);
      setInfo(await api.backupInfo());
      setChosen({ file, summary });
    });

  const restore = (file: File) =>
    run("restoring", async () => {
      await api.restoreBackup(file);
      window.location.reload();
    });

  function undo() {
    if (!confirm("Go back to the data you had before the last restore?")) return;
    void run("undoing", async () => {
      await api.undoRestore();
      window.location.reload();
    });
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Backup</h1>
          <p className="muted">Your data exists only on this computer. Keep a copy somewhere safe.</p>
        </div>
      </div>

      {error && (
        <p className="banner error" role="alert">
          {error}
        </p>
      )}

      <section className="card">
        <h2>Download a backup</h2>
        <p>
          One file with your profile, resume, saved answers, applications, tailored documents and
          job searches.
        </p>
        <p className="muted note">
          The file isn't encrypted and includes any salary or demographic answers you saved, so
          keep it private. API keys, AI settings and search source settings are left out.
        </p>
        <div className="actions backup-actions">
          <a className="primary button-link" href={api.backupUrl} download>
            Download backup
          </a>
        </div>
      </section>

      <section className="card">
        <h2>Restore a backup</h2>
        <p>You'll see what's in the file before anything is replaced.</p>
        <input
          ref={picker}
          type="file"
          accept=".json,application/json"
          aria-label="Backup file"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void check(file);
          }}
        />

        {chosen && info && (
          <>
            <table className="compare">
              <thead>
                <tr>
                  <td />
                  <th scope="col">Now</th>
                  <th scope="col">Backup from {dateTime(chosen.summary.createdAt)}</th>
                </tr>
              </thead>
              <tbody>
                {ROWS.map(([label, read]) => (
                  <tr key={label}>
                    <th scope="row">{label}</th>
                    <td>{read(info.current)}</td>
                    <td>{read(chosen.summary)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted note">
              Restoring replaces everything under Now, including unsaved edits in other tabs. You
              can undo it afterwards, except for unsaved edits.
            </p>
          </>
        )}

        <div className="actions backup-actions">
          {chosen ? (
            <>
              <button
                className="primary"
                disabled={busy !== null}
                onClick={() => void restore(chosen.file)}
              >
                {busy === "restoring" ? "Restoring…" : "Replace my data"}
              </button>
              <button className="ghost" disabled={busy !== null} onClick={() => setChosen(null)}>
                Cancel
              </button>
            </>
          ) : (
            <button
              className="ghost"
              disabled={busy !== null}
              onClick={() => picker.current?.click()}
            >
              {busy === "checking" ? "Checking…" : "Choose a backup file"}
            </button>
          )}
        </div>

        {info?.restoredAt && !chosen && (
          <div className="actions backup-actions">
            <span className="muted">Data last replaced on {dateTime(info.restoredAt)}.</span>
            <button className="ghost" disabled={busy !== null} onClick={undo}>
              {busy === "undoing" ? "Undoing…" : "Undo"}
            </button>
          </div>
        )}
      </section>

      <section className="card">
        <h2>Export applications</h2>
        <p>A CSV file for Excel or Google Sheets. It can't be restored into Draftline.</p>
        <div className="actions backup-actions">
          <a className="ghost button-link" href={api.applicationsCsvUrl} download>
            Export as CSV
          </a>
        </div>
      </section>
    </>
  );
}
