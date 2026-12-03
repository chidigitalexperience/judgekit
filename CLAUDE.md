# judgekit app

The build brief lives in the sibling folder `../judgekit-brief` (spec, rubric, design reference, audit drafts, fixture). It is the source of truth:

@../judgekit-brief/CLAUDE.md

`fixtures/sample-export.xlsx` is a local copy of the brief's export for tests. It holds real data: `fixtures/` is git-ignored and must never be committed, pasted into issues or logged. Its tests skip when the file is absent.

## Notes for later

- **UI controls library for admin pages (agreed 2 Dec, not yet chosen).** Add one when admin needs outgrow plain elements: sortable/filterable tables (hurdle review, tracking, scores), dialogs (assignment dry run, reassignment), copy-to-clipboard drafts. Admin routes only: it must stay in the lazy-loaded admin chunk and never reach `/t/*`, which stays plain React + `styles.css` (China access, small bundle, design reference controls).

## Commands

- `npm test`: snapshot and audit runner unit tests
- `npm run test:rules`: Firestore rules tests in the emulator (needs Java)
- `npm run test:snapshot-e2e`: snapshot loop against the emulators (needs network to github.com)
- `npm run test:intake-e2e`: intake checks, packs and re-runs against the emulators (local stand-in sites; `functions/.env.local` is emulator-only)
- `npm run test:audit-e2e`: scanners, live-app check and AI pass (stand-in `claude`) against the emulators. Needs Docker with the licensee image built (`docker build -t judgekit-licensee:10.1.0 -f audit/docker/licensee.Dockerfile audit/docker`), or `SCAN_DOCKER=false` with the scanners on PATH; and `cd audit && npx playwright install chromium`
- `npm run audit`: the AI pass, run by a chair. Secret in `audit/.env` (git-ignored; copy `audit/.env.example`). Never add `--allowedTools` to its Claude call: pre-allowing Read lets it read anywhere on the machine; with none pre-allowed, dontAsk confines reads to the repo and inputs folders
- `cd functions && npm test`: intake and audit logic unit tests
- `cd web && npm test`: import logic tests
- `cd web && npm run dev`: admin app against the emulators (`.env.development`)
