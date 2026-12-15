# judgekit

The judging tool for the CHI 2027 Digital Experience Competition, shown to
users as "CHI Digital Experience Judging" at judge.chidigitalexperience.org.
"judgekit" is the codename for the repo, packages and Firebase project.

Chairs upload the Microsoft Forms export of submissions. The tool snapshots
and audits each entry, assigns judges, gives each judging task its own link,
collects the reviews and adds up the scores. After the decisions, each team
gets a no-login results page, and the tool feeds the app showcase
([chidigitalexperience/appstore](https://github.com/chidigitalexperience/appstore)).

No submission data is kept in this repository. It lives in Firestore and
Storage. The export fixture used by some tests is git-ignored, and those
tests skip when it is absent.

## Layout

| Folder | What it is |
| --- | --- |
| `web/` | Vite + React app: chairs' admin pages (`/admin/*`), judge task pages (`/t/<token>`), team results pages (`/r/<token>`) |
| `functions/` | Cloud Functions (2nd gen, TypeScript): intake checks, audit ingest, assignment, judge API, results, showcase status |
| `snapshot/` | Repository snapshot run by the `snapshot` workflow |
| `audit/` | Scanners, live-app check, AI audit pass (CLI and a local MCP server for Claude desktop, see `audit/DESKTOP.md`), showcase monitor, video copies |
| `scripts/` | Chair scripts: `set-icons.mjs` (set entry icons by hand), `demo-results.mjs` (local demo data) |
| `tests/` | Firestore rules tests and end-to-end tests against the Firebase emulators |
| `.github/workflows/` | `snapshot`, `scan`, `video` (started by hand or by the app) and `monitor` (every 30 minutes during CHI) |

`firestore.rules` and `storage.rules` hold the access rules.

## Develop

Node 22. Install with `npm install` in the root, `functions/`, `web/` and
`audit/`. `cd web && npm run dev` runs the admin app against the local
emulators. [CLAUDE.md](CLAUDE.md) lists every test and tool command, with
what each one needs (Java for the emulators, Docker for the scanners).

The build brief (spec, rubric, design reference) is kept outside this
repository.

## Licence

MIT, see [LICENSE](LICENSE).
