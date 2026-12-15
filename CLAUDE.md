# judgekit app

The build brief lives in the sibling folder `../judgekit-brief` (spec, rubric, design reference, audit drafts, fixture). It is the source of truth:

@../judgekit-brief/CLAUDE.md

`fixtures/sample-export.xlsx` is a local copy of the brief's export for tests. It holds real data: `fixtures/` is git-ignored and must never be committed, pasted into issues or logged. Its tests skip when the file is absent.

## Notes for later

- **UI controls library for admin pages (agreed 2 Dec, not yet chosen).** Add one when admin needs outgrow plain elements: sortable/filterable tables (hurdle review, tracking, scores), dialogs (assignment dry run, reassignment), copy-to-clipboard drafts. Admin routes only: it must stay in the lazy-loaded admin chunk and never reach `/t/*`, which stays plain React + `styles.css` (China access, small bundle, design reference controls).

- **Judge page Firebase app** (`web/src/judge/firebase.ts`) is separate from the admin one, with in-memory auth: a chair opening a task link stays signed in to /admin, and no judge session is kept in the browser.

- **Team-typed URLs** (app, video, icon, repo) are only ever linked through `ExtLink` / `safeHref` (http/https only). This applies to the judge page too.

- **Showcase freeze and take-downs (decided 8 Dec).** During CHI, teams may change their app only to fix bugs, and only once a chair has approved it; an unapproved change hides the app from the showcase (apps.chidigitalexperience.org, repo `chidigitalexperience/appstore`). A chair starts the freeze on `/admin/showcase`; the monitor workflow (`audit/monitor.mjs`, every 30 minutes between the `MONITOR_FROM`/`MONITOR_TO` repo variables) fingerprints each accepted app and its repo HEAD; `functions/src/freezeLogic.ts` decides. Chairs can also take any accepted app down at any time, with a reason. Taking down, putting back and an automatic hide start a showcase deploy at once. The showcase builds its `status.json` from `showcaseStatus`. Before deploying functions, set two secrets: `SHOWCASE_SECRET` (also in the appstore repo as `STATUS_SECRET`, with `STATUS_URL` = the `showcaseStatus` URL) and `SHOWCASE_DEPLOY_TOKEN` (fine-grained token, Actions read/write on `chidigitalexperience/appstore` only; `none` disables the dispatch and the page tells chairs to run the deploy by hand). Known limits: only what the app loads on first open is fingerprinted; changes to the team's own server are not seen.

- **Team result pages (decided 8 Dec, milestone 6b).** One no-login link per decided entry at `/r/<token>` (`functions/src/results.ts`, `resultsLogic.ts`; `web/src/results/TeamPage.tsx`; chairs' side `/admin/results`). Replaces the accepted-stage Microsoft Form. Public fields (showcase content) become `results/{id}/changes/{field}` for a chair to approve onto `submissions/{id}`; internal answers (contacts, privacy, consent) save to `results/{id}.details`. Teams never touch Firestore; uploads go through `uploadImage` to Storage `team/{id}/` and are served at `/team-files/`. A page shows nothing until `config/results.released` and `results/{id}.published`. Store-only apps (`delivery: store`) are left out of the monitor (`isMonitored` in `freezeLogic.ts`). Consent text and privacy questions are placeholders until the chairs supply them. **Re-check (`recheckEntry`):** a chair button on an accepted entry keeps a copy of the prototype's audit in `results/{id}.recheck.prototype` (once), unpins the submission (old pin to `previousPins`) and asks for scan, AI and live again; then run Actions > snapshot (pending), Actions > scan and the AI pass. `compareRecheck` (`web/src/admin/results.ts`) badges each audit item on the checklist (still flagged / no longer flagged; hurdle and chair items stay with the chairs) and lists flags new since the prototype. Suggestion keys come from the finding's wording, so a reworded AI finding reads as gone.

## Commands

- `npm test`: snapshot and audit runner unit tests
- `npm run test:rules`: Firestore rules tests in the emulator (needs Java)
- `npm run test:snapshot-e2e`: snapshot loop against the emulators (needs network to github.com)
- `npm run test:intake-e2e`: intake checks, packs and re-runs against the emulators (local stand-in sites; `functions/.env.local` is emulator-only)
- `npm run test:audit-e2e`: scanners, live-app check and AI pass (stand-in `claude`) against the emulators. Needs Docker with the licensee image built (`docker build -t judgekit-licensee:10.1.0 -f audit/docker/licensee.Dockerfile audit/docker`), or `SCAN_DOCKER=false` with the scanners on PATH; and `cd audit && npx playwright install chromium`
- `npm run audit`: the AI pass, run by a chair. Secret in `audit/.env` (git-ignored; copy `audit/.env.example`). Never add `--allowedTools` to its Claude call: pre-allowing Read lets it read anywhere on the machine; with none pre-allowed, dontAsk confines reads to the repo and inputs folders
- AI pass in Claude desktop: `audit/mcp.mjs`, a local MCP server (no install). Claude reads the entry only through its read-only tools and posts with `submit_audit`; the secret stays in the server. Setup in `audit/DESKTOP.md`. Tests: `audit/mcp.test.mjs` (part of `npm test`)
- `npm run test:monitor-e2e`: showcase freeze against the emulators: freeze start, unapproved change hides and starts a deploy (stand-in GitHub API on port 5098), approval, fix window, take down / put back, status feed. Needs `SHOWCASE_SECRET=local-showcase-secret` and `SHOWCASE_DEPLOY_TOKEN=local-deploy-token` in `functions/.secret.local`, and Playwright's Chromium
- `npm run test:results-e2e`: team result pages against the emulators: links, release and publish, declined and accepted views (nothing confidential), internal saves, public changes sent back and approved, image uploads, team members, checklist items, freeze and update windows, store-only apps out of the monitor, chair preview, re-check on the latest commit
- `npm run demo:results`: work on the team page with no real entries: emulators, made-up entries (accepted web app with a checklist, accepted store app, declined), pages released, links printed; the web dev server reloads on edits. Ctrl-C stops it
- `npm run test:assign-e2e`: dry run, confirm (tasks + links), stale-pair re-check and cancel against the emulators
- `npm run test:judge-e2e`: judge flow against the emulators: openTask (only lastOpenedAt changes), custom-token sign-in, start, autosave under the rules, submit (total hidden from the judge), chair reopen, return, closed judging
- Video workflow (Actions > video): copies walkthrough videos hosted on Google Drive (file links only, not folders) for the judge page; `audit/video.mjs`, ffmpeg in a pinned container built from `audit/docker/ffmpeg.Dockerfile` (`SCAN_DOCKER=false` uses ffmpeg on PATH). Copies are served at `/videos/{id}/{sha}.mp4|.jpg`: Hosting does not pass `Range` to functions, so the function sends the whole file (≤ 30 MiB) and the Hosting CDN answers byte ranges
- `node scripts/set-icons.mjs <folder> [--dry-run]`: chair tool to set entry icons by hand (one image per entry, named by ID, e.g. `DX-019.png`) when a team's icon link was not an image. Uses gcloud application-default credentials and macOS `sips`
- `cd functions && npm test`: intake, audit and assignment logic unit tests
- `cd web && npm test`: import, hurdle, roster, email and score logic tests
- `cd web && npm run dev`: admin app against the emulators (`.env.development`)
