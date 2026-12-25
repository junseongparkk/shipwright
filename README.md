# Shipwright

**Release readiness for Jira, with receipts.** A Forge app for Codegeist 2026 (category: Apps for Software Teams; bonus prizes: Best app with Atlassian MCP, Best Agents for Rovo/Assignable agents).

A release slips when a blocker stays open, a dependency sits in another project, an issue is due after the release date, or a pull request is still in review. Jira records all of it across separate screens. Shipwright reads the release once, runs ten deterministic checks, and answers one question: *can this ship?* Every finding links to the issue it came from, and the verdict carries a hash of the exact inputs behind it.

```
verdict: BLOCKED · readiness 35/100 · 45 issues in scope
2 open blockers and 4 unresolved dependencies stand between this release and a green light.
```

## What it does

| Check | Weight | Question it answers |
|---|---|---|
| Blockers cleared | 25 (required) | Is anything flagged as a release blocker still open? |
| Dependencies unblocked | 15 (required) | Is work still waiting on an unresolved issue, including one in another project? |
| Work has an owner | 15 | Is in-flight work assigned to a person? |
| Work is moving | 10 | Has in-flight work been touched in 14 days? |
| Acceptance criteria present | 10 | Does the work say what "done" means? (heuristic) |
| Estimates present | 10 | Do we know how big the remaining work is? |
| Scope stayed inside the plan | 10 | Was work added after the version started? |
| Due dates fit the release | 5 | Is any work promised for after the release date? |
| Subtasks finished | 5 | Are subtasks under release work still open? |
| Pull requests merged | 10 | Is code still sitting in review? ¹ |

¹ Jira's development-information endpoint is **not part of the published REST API** and a Forge app may be refused it (401, "scope does not match"). Shipwright treats that as *unavailable* and skips the check with the reason shown. It never reads the absence as "no open pull requests". See `docs/scope-audit.md`.

The score is computed in `src/core/checks.js` as `round(100 × earned ÷ weightTotal)`: a **pass** earns the check's full weight, a **warning** earns half, a **fail** earns nothing, and **Skipped** checks are left out of both sides of the fraction, never guessed. The weights in the table sum to **115**, so `weightTotal` is the sum of the weights of the checks that actually ran: **115** when all ten run, **105** when *Pull requests merged* (10) is skipped, and lower still when *Scope stayed inside the plan* (10) or *Due dates fit the release* (5) is skipped as well. The `35/100` above is a full ten-check read: 40 earned out of 115 (34.8%), rounded to 35.

Two checks are **required**: while a blocker or an unresolved dependency exists, the verdict stays `BLOCKED` regardless of the score. A check that cannot run (no start date, no release date, no development information) is shown as **Skipped** and left out of the score, never guessed.

## What is new in v5 (2.2.1, this build)

v4 reported a due date as rounded up from a timestamp difference, so a release-day due date could be flagged as late. v5 compares the calendar date written in each value (`checkDueSweep`, `calendarDayIndex`), so a release-day due date passes and the day count is exact (21 / 27 days in the sample). `npm run build` reads the recorded session from `session/mcp-session.ndjson` and regenerates `preview/mcp-live.html`; `npm run mcp:session` records a fresh session. The recording ships in the repository, so a fresh clone runs the same 67 tests and rebuilds the trace page. Tests grew from 66 to 67.

## What is new in v4 (2.2.0)

v3 claimed the attestation hash named exactly the inputs the verdict came from. A cross-check found three inputs a check reads that were not in the hash: the version start date (scope check), the development panel's eligible count and availability (the partial-read cap), and the time of day (the movement check compared timestamps, not calendar days). v4 adds all three to the payload and counts the movement check in UTC calendar days from `asOf`, so a given hash maps to one score and one verdict. The MCP server also moves `instructions` to the top level of `InitializeResult`, where the MCP 2025-06-18 schema defines it (2.1.0 nested it inside `serverInfo`). Tests grew from 61 to 66.

## What was new in v3

1. **A real MCP server, not a function demo.** `tools/mcp-server.mjs` speaks newline-delimited JSON-RPC 2.0 over stdio (`initialize`, `tools/list`, `tools/call`, `ping`, error codes), and `tools/mcp-client.mjs` drives it as a client and records the session. The demo video and the trace page are rendered from that recording.
2. **The hash now means "the same inputs", not "the same second".** The attestation covers the canonical inputs and the calendar day (`asOf`); the exact read time is reported but not hashed. Two reviewers an hour apart get the same hash; a changed release changes it.
3. **An agent gets the same answer as a person.** The tools resolve a version's dates from Jira instead of trusting the caller, so the scope and due-date checks no longer skip into a better score (this was a real 40 vs 35 divergence).
4. **A `rovo:skill`.** `skills/release-readiness/SKILL.md` packages when and how an agent should use the three tools, and the manifest declares it with `dependencies.tools` pointing at the same actions.
5. **Argument validation before any Jira call:** an unknown field (`project` instead of `projectKey`) is refused with the accepted list; a bad version id is refused; an unknown tool is a JSON-RPC error.
6. **A payload guard.** A Forge action result may not exceed 5 MB; answers are measured, trimmed (brief first, then receipts) and say they were trimmed.
7. **Development information is treated as possibly absent:** named reasons (`development-information-not-available-to-apps`, `development-panel-endpoint-missing`, `development-panel-timeout`) and a skipped check with an explanation.
8. **No tenant data in module scope.** Each invocation builds its own gateway; the story-points field cache lives and dies with it. Jira reads fall back from `asUser()` to `asApp()` when an automation runs the tool with no user (read-only either way).

Kept from v2: the partial-read guard (a read that cannot be complete is capped at ALMOST READY), cross-project dependencies, due dates after the release, story points found by name with time tracking excluded, link classification by relationship (localized Jira sites), and the what-if projection computed by re-running the engine.

## Run it locally

```bash
npm ci                       # or npm install
npm test                     # 67 tests, node:test
npm run mcp:session          # record a real MCP session into session/mcp-session.ndjson
npm run build                # static/build + preview pages + the MCP trace page from that session
node tools/make-fixture.mjs  # regenerate the recorded Jira response set
node tools/mcp-client.mjs --out session/mcp-session.ndjson   # a real MCP session, recorded
node tools/render-mcp-trace.mjs --session session/mcp-session.ndjson --out preview/mcp-live.html
python3 tools/ui_test.py     # 38 browser assertions (needs Playwright with Chromium)
python3 tools/capture_shots.py --out docs/shots   # refresh the repository screenshots
```

The repository ships the recorded session (`session/mcp-session.ndjson` and its summary, recorded 2026-12-19 against engine 2.2.1), so `npm test` and `npm run build` work on a fresh clone without recording one first.

Open in a browser (no Atlassian frame, no network):

- `preview/index.html`: the product UI on a labelled sample release (`BLOCKED · 35/100`).
- `preview/mcp-live.html`: the recorded MCP session as a page; `?step=N` replays it exchange by exchange.
- `preview/partial.html`: the partial-read guard (100/100, still only ALMOST READY).

## Deploy to Forge

```bash
npm install -g @forge/cli
forge login
forge register shipwright          # writes app.id into manifest.yml
forge deploy
forge install --site <your-site>.atlassian.net --product Jira
```

If you do not already have a Rovo-enabled site, `forge site provision` creates the free Codegeist development site (Jira, Confluence, Jira Service Management, Rovo Enterprise, Studio and seeded demo data, 90 days); a regular Atlassian Cloud trial may not include Rovo.

Then **Distribute → Sharing** in the developer console to get the installation link judges use. For the agent tools, either add the three actions to a Rovo Studio agent, or (admin) enable external MCP exposure in **Atlassian Administration → Apps → site → Connected apps** and point a client at `https://mcp.atlassian.com/forge/<appId>`.

Requirements: Node 20+, a free Atlassian developer account, `read:jira-work` only. The app never writes to Jira.

**Planned 2027-01-05 change (noted 2026-12-25):** Atlassian will require `app.rovo` metadata for apps that declare `rovo:mcp`. The current schema (`@forge/manifest@13.11.0`, 2026-12-17) rejects that property, so it is not in the manifest yet; add it at the first deploy on or after that date.

## Layout

```
manifest.yml              jira:globalPage + rovo:mcp + rovo:skill + 3 actions, scope read:jira-work
skills/release-readiness/ SKILL.md: when and how an agent should use the three tools
src/index.js              resolver (bootstrap, listVersions, runCheck) + MCP handlers, one gateway per invocation
src/jira.js               Forge wiring: route tag, asUser -> asApp fallback
src/gateway.js            Jira Cloud REST v3 gateway (pagination, field discovery, version dates, dev panel)
src/mcp.js                the three tools: argument validation, payload guard, trimming
src/mcp-schema.js         single source of truth for tool names, descriptions and input schemas
src/core/checks.js        the readiness engine (pure, deterministic), attestation, projection
src/core/normalize.js     issue/link normalization + link-relationship classification
src/core/adf.js           Atlassian Document Format to text, acceptance-criteria heuristic
src/core/canonical.js     canonical JSON
src/core/sha256.js        SHA-256, dependency free
src/core/demo.js          sample release used by the preview and tests
static/src/               Custom UI (no framework, one bundle)
tools/mcp-server.mjs      MCP server over stdio (JSON-RPC 2.0)
tools/mcp-client.mjs      MCP client session recorder -> NDJSON
tools/render-mcp-trace.mjs  renders the recorded session into preview/mcp-live.html
tools/make-fixture.mjs    generates the recorded Jira response set (tools/fixtures/PAY)
tools/fixtures/           recorded Jira Cloud bodies + the transport that serves them
session/mcp-session.ndjson  the recorded MCP session that the trace page and a test are built from
tools/validate-manifest.mjs  manifest.yml against @forge/manifest's JSON schema
tools/measure.mjs         measurements for this build (determinism, timing, projection, MCP, parity)
tools/ui_test.py          browser test of the preview pages (38 assertions)
tools/capture_shots.py    screenshots for the repository docs
```

## Measurements (this build)

| Claim | Number |
|---|---|
| Tests | 67, `node --test` |
| Browser assertions | 38 |
| Determinism | 50 runs of the same snapshot → 1 unique hash and 1 unique body |
| Same release, MCP vs page | identical score (35) and identical status for all ten checks |
| MCP session | 19 exchanges, 49.7 KB on the wire, 157 ms total in this recording (2026-12-19, hash `4ac477f0…`), readiness call 70 ms (66.64 ms tool elapsed) |
| Jira reads per readiness answer | 22 (1 field, 2 search pages, 1 version list, 17 development-panel, 1 project) |
| Tool payload | 5.4 KB against the 5 MB ceiling |
| Engine | 2.2.1 · ruleset `shipwright-readiness/2026.12` |

## License

MIT. See `LICENSE`.
