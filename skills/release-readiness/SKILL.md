---
name: release-readiness
description: Answer whether a Jira release can ship, with evidence. Use when someone asks if a version is ready to release, what is blocking a release, which issues to fix first before a ship date, or how a readiness check is measured. Reads Jira through three read-only Shipwright tools; never changes Jira.
compatibility: Atlassian Forge app Shipwright, Jira Cloud, scope read:jira-work. Works in Rovo Studio agents and in any MCP client connected to the app's MCP endpoint.
license: MIT
allowed-tools: check-release-readiness list-release-blockers explain-readiness-check
---

# Release readiness

A release question such as "can we ship 2026.12?" is answered here by a deterministic
engine, not by a model. Ten checks are scored, two of them are required, and every
finding names the issue it came from. Your job is to call the right tool, report
what it says, and keep the receipt.

## Which tool to call

| The person asks | Call | Returns |
|---|---|---|
| "Is this release ready?" / "Can we ship?" | `check-release-readiness` | verdict, score 0–100, one line per check, first fixes, input hash |
| "What is blocking it?" / "What should we fix first?" | `list-release-blockers` | only the failing and warning checks, each with issue keys and reasons |
| "How is this measured?" / "Why did it say that?" | `explain-readiness-check` | the question, weight and exact rule of one check (or all) |

Arguments: `projectKey` is required (the Jira project key, for example `PAY`).
`versionId` is optional; omit it to check all unresolved work in the project;
say so in the answer, because a project-wide check is not a release check.
`versionName` is only used as a label. Pass `checkId` to `explain-readiness-check`
to get one rule; omit it for the catalogue.

## How to read the answer

1. **Verdict first.** `BLOCKED`, `ALMOST READY`, `READY`, `NOT YET` (and `NO SCOPE` when nothing is in scope). Quote the
   verdict and the score before any detail. A person asking "can we ship" wants
   that sentence first.
2. **Two checks are required.** While `blockers` or `dependencies` fail, the
   verdict stays `BLOCKED` no matter the score. Do not soften that: a high score
   with a failing required check is still a no.
3. **`Skipped` is not `Pass`.** A check that could not run (no version start
   date, no release date, no development panel) is left out of the score. Say
   which checks were skipped and why. Never report a skipped check as green.
4. **`partial: true` caps the verdict** at `ALMOST READY`. That means the scan
   hit the 300-issue cap or the pull-request panel covered only some in-flight
   issues. Report the cap and how many issues were read; do not call a partial
   read ready.
5. **Cite the receipts.** When you name a blocker, give the issue key from
   `fixFirst` or `blockers[].issues[].key`. An issue key is what a person can
   open; a sentence without one cannot be acted on.
6. **Keep the `attestation.inputHash`.** It identifies the exact snapshot behind
   the answer, so two people can tell whether they are looking at the same
   release. The same release on the same day produces the same hash; when the
   hash changes, the inputs changed.
7. **Cross-project dependencies are real dependencies.** Entries with
   `external: true` are blocked by an issue in another Jira project. Say which
   project the key belongs to; a single board does not show it.

## Rules of the answer

- Do not estimate a score, a count, or a fix. Every number in your answer comes
  from a tool result. If a number is not in the result, call the tool or say it
  is not known.
- Do not suggest that Shipwright changed anything. It reads with the caller's
  permissions and writes nothing; any change (resolving an issue, moving scope,
  editing a due date) is the person's own action in Jira.
- Do not present the readiness score as a delivery date or a guarantee. It
  measures readiness of the work in scope, not quality of the code, and the
  acceptance-criteria check is a text heuristic; say that when it is the one
  failing.
- When the answer is `BLOCKED` with several causes, lead with the two required
  checks and the first fix, then the rest. Do not list ten checks as a wall.

## Errors you will see

| Error | Meaning | What to do |
|---|---|---|
| `bad-request` / `"projectKey" is required` | the project key was missing or malformed | ask for the project key exactly as it appears in Jira (letters, digits, underscore) |
| `unexpected-argument` | a field the tool does not take was sent (for example `project`) | resend with the fields in `error.allowed` |
| `"versionId" is a number` | the version id was a name instead of an id | call without `versionId`, or ask for the version's id from Jira's release page |
| `unknown-check` | the check id is not one of the ten | the error lists the valid ids; `explain-readiness-check` without an id returns the catalogue |
| `401` / `403` / `404` | the caller cannot read that project, or it does not exist | report the permission problem as it is; do not retry with another project on your own |
| `tool-error` | the tool failed while reading Jira | say the check could not be completed; do not fill the gap with a guess |

## A worked answer

> **Can `PAY` 2026.12 ship?** No: the verdict is `BLOCKED`, 35/100 across 45
> issues. Two required checks fail: two blockers are still open (`PAY-201`,
> `PAY-202`) and four dependencies are unresolved (`PAY-188`, `PAY-221`,
> `PAY-232`, one of them on `OPS-88` in another project). Start with `PAY-201`
> (priority Blocker, label `release-blocker`). The due-date check also fails:
> two issues are promised after the 2026-12-19 release. The read was complete,
> not partial. Snapshot hash `4ac477f0…`, engine 2.2.1.

Keep answers to that shape: verdict, score, the required checks with keys, the
first fix, and the receipt. Nothing else needs to be invented.
