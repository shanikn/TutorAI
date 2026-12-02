# Agent helper scripts

Small scripts that make repeated or noisy agent workflows cheaper (one line per script: name — what it does). None may delete data, deploy, push, or touch secrets.

Prefer the npm scripts in the root `package.json` (`typecheck`, `test`, `eval`, `e2e`, `check`).
- `npm run screenshots` (scripts/readme-screenshots.mjs): regenerate README screenshots from a running `npm run preview` in demo mode.
- `scripts/agent/e2e-alt-port.sh` — run the E2E suite on port 4191 (or `PORT=…`) when 4173 is taken, served at `http://[::1]:PORT`; filters build noise.
- `scripts/agent/local-check.sh` — TutorAI Local: server unit tests, binary build, E2E against the binary (quiet output; `PROJECTS=` to pick browsers).
- Demo-mode UI check without touching real data: add a `.claude/launch.json` entry running `npm run dev -w @tutorai/web -- --port 4173 --strictPort` (4173 counts as plain web, separate browser storage); if it shows an old build, unregister its service worker once.
- `scripts/agent/overflow-scan.mjs` — find text that wraps or spills out of buttons/chips on the main screens (EN + HE, 1280/1024px, demo mode) against a running preview.
- `npx tsx scripts/agent/plan-stub.ts prompt|check` — try the study planner's prompt without a paid model call: `prompt [normal|crunch|noexams|oneexam]` prints the exact system prompt, request and JSON schema for a made-up course; give it to a stand-in model (a subagent), save its JSON, and `check <file> [scenario]` lists what the answer got wrong (unknown concepts, order, budgets) and the schedule built from it.
