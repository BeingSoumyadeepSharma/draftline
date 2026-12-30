# Draftline

A job application assistant that runs on your own machine. It keeps your profile and saved answers, fills job applications on Greenhouse, Lever, Ashby, Workday and LinkedIn Easy Apply from them, can use AI to write your resume, check your fit, draft answers and tailor your resume and cover letter, tracks every application with follow-up reminders, and finds new jobs on the company job boards you choose. You review everything and submit applications yourself.

## Run it

Requires Node 24 or later (the project uses 26; run `nvm use`) and pnpm.

```bash
pnpm install
pnpm dev
```

Open http://127.0.0.1:5173 and choose an AI provider under **AI settings**. Draftline works with Claude and any API that follows OpenAI's chat completions format, including OpenAI, Gemini, OpenRouter, Groq, and Ollama.

Your profile and API key are stored in `data/draftline.db`, which is ignored by git. Importing a resume sends it to the provider you chose: Claude receives the PDF, and other providers receive its text.

## Write your resume

The **Resume** tab makes one general resume from your profile, for any application:

- **Write it with AI**, or start from your profile's own text without AI. The AI picks your strongest points, rewords bullets and writes a headline and summary. Each reworded bullet shows your original beside it. If a rewording contains a number your original doesn't have, Draftline keeps your wording. Employers, titles, dates and schools always come from your profile.
- **Choose a template:** Classic, Traditional, Modern and Compact are single-column and ATS-friendly (easy for applicant tracking systems to read). Sidebar has two columns and is better for sending to a person.
- **Check it:** Draftline reads the finished PDF back as text and lists problems, such as missing contact details or dates. Every ATS is different, so passing isn't a guarantee.
- **Use it:** download the PDF, or choose **Attach to applications** to make it the resume the extension attaches. That replaces the PDF saved in your profile.

PDFs use A4 pages and fonts that cover Western European characters only. To tailor a resume to one job, use **Applications**.

## Back up your data

Your data exists only on your computer, so back it up now and then. The **Backup** tab can:

- **Download a backup:** one file with your profile, resumes, saved answers, applications, tailored documents and job searches. API keys, AI settings and search source settings are left out. The file isn't encrypted, so keep it somewhere private.
- **Restore a backup:** Draftline checks the file and shows what's in it before replacing anything. The last restore can be undone.
- **Export your applications** as a CSV file for Excel or Google Sheets.

## Run with Docker

To run Draftline on another computer without installing Node or pnpm, use Docker:

```bash
mkdir -p data
docker compose up -d --build
```

Then open http://127.0.0.1:5173. What to know:

- **Your data** stays in the project's `data/` folder (the same one `pnpm dev` uses), so it survives rebuilds. To move to another computer, copy the project folder including `data/`.
- **Keys** in `.env` are read if the file exists; keys saved in the app take priority.
- **Ports** are published on 127.0.0.1 only, so other devices on your network can't reach Draftline.
- **Ollama** on the same computer keeps working: inside the container, Draftline sends `localhost` addresses to the computer.
- **The Chrome extension** still runs in Chrome, not Docker: build it with `pnpm build:extension`, or download the zip from a GitHub release.
- **Linux**: on first start the container may take ownership of `data/` (as its user, ID 1000) so it can write the database. Run Draftline either in Docker or directly from that folder, or give it back with `sudo chown -R $USER data` before running `pnpm dev`.

`docker compose logs -f` shows the logs; `docker compose down` stops it.

## Install the Chrome extension

```bash
pnpm build:extension
```

In Chrome, open `chrome://extensions`, turn on Developer mode, choose **Load unpacked**, and select `apps/extension/dist`. Click the Draftline toolbar icon on a Greenhouse, Lever, Ashby, Workday or LinkedIn Easy Apply application to open the side panel. Pages that were already open work without a refresh: the side panel loads the page script into a tab that doesn't answer, which is what the `scripting` permission is for. This also covers reloading the extension, for example after a rebuild.

The side panel's **Documents** card has one row per document (resume and cover letter), each saying what filling will attach. From a row you can tailor the resume or write the cover letter with AI, review the draft, or discard it to go back to your saved resume.

When a question has no saved answer, choose **Save an answer** in the side panel to keep yours for future applications. It starts with whatever you've typed on the page. You can save an edited AI draft the same way, and change any of them later under **Saved answers**.

Draftline fills only the fields you leave ticked. It never submits an application, and on multi-step forms it never moves to the next step for you.

LinkedIn's terms forbid tools that automate activity on the site. Draftline acts only on the Easy Apply step you have open and only when you click Fill, which lowers the risk to your account but does not remove it.

## How the code fits together

```
Chrome extension (apps/extension)          Local server (apps/server, port 8787)
  side panel  ── fetch /api/... ──────────▶  app.ts      routes
     │                                       store.ts    SQLite database in data/
     │ messages                              ai.ts       picks the AI provider
     ▼                                       jobs.ts     fit check and drafts
  content script (inside the job page)       claude.ts / openai-compatible.ts
     detect.ts  reads the form and job              ▲
     fill.ts    fills the fields                     │ fetch /api/... (via Vite proxy)
                                             Web app (apps/web, port 5173)
                                               Profile, Resume, Saved answers, ...
```

- Rule-based filling (`apps/extension/src/match.ts`) runs without AI.
- AI calls always go through the local server, which holds the API key.
- Job discovery (`apps/server/src/discovery.ts`) finds jobs two ways on your chosen interval (every 15 minutes by default) while the server runs: searches by position across companies (`search.ts`: Remotive and Arbeitnow without keys, Adzuna and Brave web search with free keys), and the public job boards of companies you follow. The extension shows a desktop notification for each newly posted match.
- Backup and restore (`apps/server/src/backup.ts`) copies the tables listed in `BACKUP_TABLES`. Add any new table there, unless it holds keys.
- Resume PDFs: `apps/server/src/pdf.ts` decides what a resume says, `resume-templates.ts` how each template looks, and `resume-check.ts` reads the result back.
- Types and schemas shared by all three parts live in `packages/shared`.

Each source file starts with a comment explaining its job; start with
`apps/server/src/app.ts` and `apps/extension/src/content.ts`.

## Layout

- `apps/extension`: Chrome extension for Greenhouse, Lever, Ashby, Workday and LinkedIn Easy Apply
- `apps/web`: React app
- `apps/server`: local API, SQLite storage, Claude calls
- `packages/shared`: schemas and types used by both

## Checks

```bash
pnpm check
```

This runs the typecheck and every test, the same checks CI runs. `pnpm typecheck` and `pnpm test` run them separately.

## Continuous integration and releases

GitHub Actions (in `.github/`):

- **CI** (`workflows/ci.yml`) runs on every push to `main` and every pull request: it installs the locked dependencies, typechecks, runs all tests, and builds the web app and the extension. The built extension is kept for 14 days as a download on the run's page.
- **Release** (`workflows/release.yml`) runs when you push a version tag. Bump `version` in `apps/extension/manifest.json`, commit, then:

  ```bash
  git tag v0.2.0 && git push origin v0.2.0
  ```

  It checks the tag matches the manifest, runs the same checks as CI, and publishes a GitHub Release with the extension as a zip (unzip it, then **Load unpacked** in Chrome).
- **Dependabot** (`dependabot.yml`) opens weekly pull requests for dependency and action updates, with minor and patch updates grouped together.

No secrets are needed: the tests use fake AI providers and fake job boards.

## License

Draftline is released under the [MIT License](LICENSE).
