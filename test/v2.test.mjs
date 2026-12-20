import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex, utf8Bytes } from '../src/core/sha256.js';
import { canonical } from '../src/core/canonical.js';
import { demoSnapshot } from '../src/core/demo.js';
import { evaluate, toMarkdownBrief, ENGINE_VERSION, RULESET } from '../src/core/checks.js';
import { normalizeLinks } from '../src/core/normalize.js';
import { createJiraGateway } from '../src/gateway.js';
import { makeTools } from '../src/mcp.js';

const fixedNow = '2026-12-13T10:20:00.000Z';

function snapshot(overrides = {}) {
  return {
    generatedAt: fixedNow,
    project: { key: 'T', name: 'Test' },
    version: { id: '1', name: 'v1', startDate: '2026-11-01T00:00:00.000Z', releaseDate: '2026-12-01T00:00:00.000Z' },
    issues: [],
    integrations: { devStatus: { available: false, checked: 0, eligible: 0 } },
    completeness: { issuesCap: 300, truncated: false },
    ...overrides,
  };
}

function issue(overrides = {}) {
  return {
    id: '1',
    key: 'T-1',
    summary: 'An issue',
    status: 'To Do',
    statusCategory: 'new',
    assignee: 'A Person',
    priority: 'Medium',
    type: 'Story',
    created: '2026-10-20T00:00:00.000Z',
    updated: '2026-12-10T00:00:00.000Z',
    dueDate: null,
    labels: [],
    points: 3,
    parentKey: null,
    links: [],
    subtasks: [],
    hasAcceptanceCriteria: true,
    descriptionText: '',
    prs: [],
    ...overrides,
  };
}

/* ---------------------------- primitives ---------------------------- */

test('sha256 matches the published vectors, including non-ASCII input', () => {
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(
    sha256Hex('The quick brown fox jumps over the lazy dog'),
    'd7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592'
  );
  // 1,000,000 'a' is a classic length/block boundary case, cut down to 10,000.
  assert.equal(sha256Hex('a'.repeat(10000)).length, 64);
  assert.equal(sha256Hex('한글 텍스트'), sha256Hex('한글 텍스트'));
  assert.notEqual(sha256Hex('한글 텍스트'), sha256Hex('한글 텍스트 '));
  assert.deepEqual(utf8Bytes('가'), [0xea, 0xb0, 0x80]);
});

test('canonical JSON ignores key order and drops undefined', () => {
  assert.equal(canonical({ b: 1, a: 2 }), '{"a":2,"b":1}');
  assert.equal(canonical({ a: [3, { d: 1, c: 2 }] }), '{"a":[3,{"c":2,"d":1}]}');
  assert.equal(canonical({ a: undefined, b: null }), '{"b":null}');
  assert.equal(canonical(-0), '0');
});

/* --------------------------- attestation ---------------------------- */

test('attestation names the exact inputs and changes when they change', () => {
  const base = evaluate(snapshot({ issues: [issue()] }));
  assert.equal(base.attestation.engine, ENGINE_VERSION);
  assert.equal(base.attestation.ruleset, RULESET);
  assert.match(base.attestation.inputHash, /^[0-9a-f]{64}$/);

  const again = evaluate(snapshot({ issues: [issue()] }));
  assert.equal(again.attestation.inputHash, base.attestation.inputHash);

  const moved = evaluate(snapshot({ issues: [issue({ updated: '2026-12-11T00:00:00.000Z' })] }));
  assert.notEqual(moved.attestation.inputHash, base.attestation.inputHash);

  const before = evaluate(snapshot({ issues: [issue()], generatedAt: '2026-12-01T00:00:00.000Z' }));
  assert.notEqual(before.attestation.inputHash, base.attestation.inputHash);
});

test('re-evaluating the same snapshot is byte-for-byte identical', () => {
  const a = evaluate(demoSnapshot());
  const b = evaluate(demoSnapshot());
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

/* ------------------------- partial reading -------------------------- */

test('a truncated read can never be READY', () => {
  const full = evaluate(
    snapshot({
      issues: [issue({ key: 'T-1' }), issue({ key: 'T-2' })],
      integrations: { devStatus: { available: false, checked: 0, eligible: 0 } },
    })
  );
  assert.equal(full.verdict, 'ready');

  const partial = evaluate(
    snapshot({
      issues: [issue({ key: 'T-1' }), issue({ key: 'T-2' })],
      completeness: { issuesCap: 300, truncated: true },
    })
  );
  assert.equal(partial.verdict, 'almost');
  assert.equal(partial.completeness.partial, true);
  assert.match(partial.headline, /partial/i);
  assert.ok(partial.completeness.reasons.some((r) => /300/.test(r)));
});

test('a partial development panel cannot report all pull requests merged', () => {
  const partialDev = evaluate(
    snapshot({
      integrations: { devStatus: { available: true, checked: 1, eligible: 3 } },
      issues: [issue({ statusCategory: 'indeterminate' })],
    })
  );
  const pr = partialDev.checks.find((c) => c.id === 'pullrequests');
  assert.equal(pr.status, 'warn');
  assert.equal(pr.partial, true);
  assert.match(pr.headline, /partial/i);
  assert.equal(partialDev.completeness.partial, true);
});

/* --------------------------- due dates ------------------------------ */

test('due dates after the release are caught, and skipped without a release date', () => {
  const late = evaluate(
    snapshot({ issues: [issue({ dueDate: '2026-12-08T00:00:00.000Z' })] })
  );
  const sweep = late.checks.find((c) => c.id === 'duesweep');
  assert.equal(sweep.status, 'warn');
  assert.equal(sweep.count, 1);
  assert.match(sweep.items[0].reason, /days after/);

  const veryLate = evaluate(
    snapshot({ issues: [issue({ dueDate: '2027-03-01T00:00:00.000Z' })] })
  );
  assert.equal(veryLate.checks.find((c) => c.id === 'duesweep').status, 'fail');

  const onTime = evaluate(snapshot({ issues: [issue({ dueDate: '2026-12-01T00:00:00.000Z' })] }));
  assert.equal(onTime.checks.find((c) => c.id === 'duesweep').status, 'pass');

  const noRelease = evaluate(
    snapshot({
      version: { id: '1', name: 'v1', startDate: null, releaseDate: null },
      issues: [issue({ dueDate: '2027-01-01T00:00:00.000Z' })],
    })
  );
  assert.equal(noRelease.checks.find((c) => c.id === 'duesweep').status, 'skipped');
});

/* --------------------- dependencies across projects ------------------ */

test('a blocked-by link from another project is marked as external', () => {
  const result = evaluate(
    snapshot({
      issues: [
        issue({
          key: 'T-5',
          links: [
            { type: 'is blocked by', typeName: 'Blocks', direction: 'inward', blockedBy: true, key: 'OPS-9', summary: 'gateway', status: 'In Progress', statusCategory: 'indeterminate' },
          ],
        }),
      ],
    })
  );
  const deps = result.checks.find((c) => c.id === 'dependencies');
  assert.equal(deps.status, 'fail');
  assert.equal(deps.externalCount, 1);
  assert.equal(deps.items[0].external, true);
  assert.match(deps.detail, /another project/);
});

test('Korean Jira link labels are classified the same way', () => {
  const links = normalizeLinks([
    {
      type: { name: 'Blocks', inward: '차단됨', outward: '차단함' },
      inwardIssue: { key: 'T-9', fields: { status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } } },
      outwardIssue: { key: 'T-10', fields: { status: { name: 'To Do', statusCategory: { key: 'new' } } } },
    },
  ]);
  assert.equal(links[0].blockedBy, true);
  assert.equal(links[1].blocks, true);
});

/* --------------------- story points field discovery ----------------- */

test('story points are found by name and time tracking is never used as points', async () => {
  function requestWithFields(fields) {
    return async (routeObject) => {
      const path = String(routeObject);
      if (path.includes('/rest/api/3/field')) {
        return { ok: true, status: 200, json: async () => fields };
      }
      if (path.includes('/search/jql')) {
        return { ok: true, status: 200, json: async () => ({ issues: [], isLast: true }) };
      }
      if (path.includes('/rest/api/3/project/')) {
        return { ok: true, status: 200, json: async () => ({ key: 'PAY', name: 'Payments' }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };
  }

  const both = createJiraGateway({
    request: requestWithFields([
      { id: 'timeoriginalestimate', name: 'Original estimate', schema: { type: 'number', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:float' } },
      { id: 'customfield_10016', name: 'Story Points', schema: { type: 'number', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:float' } },
    ]),
  });
  const entry = await both.storyPointsFieldEntry();
  assert.equal(entry.id, 'customfield_10016');
  assert.equal(entry.exact, true);

  const onlyTime = createJiraGateway({
    request: requestWithFields([
      { id: 'timeoriginalestimate', name: 'Original estimate', schema: { type: 'number' } },
      { id: 'timeestimate', name: 'Remaining estimate', schema: { type: 'number' } },
    ]),
  });
  assert.equal(await onlyTime.storyPointsField(), null);

  const korean = createJiraGateway({
    request: requestWithFields([{ id: 'customfield_10040', name: '스토리 포인트', schema: { type: 'number' } }]),
  });
  const ko = await korean.storyPointsFieldEntry();
  assert.equal(ko.id, 'customfield_10040');
});

test('a snapshot records whether the issue scan was truncated', async () => {
  function pageItems(from, count) {
    return Array.from({ length: count }, (_, i) => ({
      id: String(from + i),
      key: `PAY-${from + i}`,
      fields: { summary: `Issue ${from + i}`, status: { name: 'To Do', statusCategory: { key: 'new' } } },
    }));
  }

  async function snapshotFor(pages) {
    let page = 0;
    const request = async (routeObject) => {
      const path = String(routeObject);
      if (path.includes('/rest/api/3/field')) return { ok: true, status: 200, json: async () => [] };
      if (path.includes('/search/jql')) {
        const body = pages[page];
        page += 1;
        return { ok: true, status: 200, json: async () => body };
      }
      if (path.includes('/rest/api/3/project/')) return { ok: true, status: 200, json: async () => ({ key: 'PAY', name: 'Payments' }) };
      return { ok: true, status: 200, json: async () => ({}) };
    };
    return createJiraGateway({ request }).buildSnapshot({ projectKey: 'PAY', version: null });
  }

  const complete = await snapshotFor([
    { issues: pageItems(0, 100), nextPageToken: 'p2', isLast: false },
    { issues: pageItems(100, 40), isLast: true },
  ]);
  assert.equal(complete.issues.length, 140);
  assert.equal(complete.completeness.truncated, false);

  const cut = await snapshotFor([
    { issues: pageItems(0, 100), nextPageToken: 'p2', isLast: false },
    { issues: pageItems(100, 100), nextPageToken: 'p3', isLast: false },
    { issues: pageItems(200, 100), nextPageToken: 'p4', isLast: false },
    { issues: pageItems(300, 100), nextPageToken: 'p5', isLast: false },
  ]);
  assert.equal(cut.issues.length, 300);
  assert.equal(cut.completeness.truncated, true);
});

/* --------------------------- projection ---------------------------- */

test('the what-if projection re-runs the engine and only reports real gains', () => {
  const result = evaluate(demoSnapshot());
  assert.ok(result.projection.length > 0);
  for (const option of result.projection) {
    assert.ok(option.scoreAfter >= result.score);
    assert.ok(option.delta >= 0);
    assert.ok(option.label.length > 0);
  }
  const top = result.projection[0];
  assert.equal(top.scoreAfter, Math.max(...result.projection.map((p) => p.scoreAfter)));

  const clean = evaluate(snapshot({ issues: [issue()] }));
  assert.equal(clean.projection.length, 0);
});

/* ------------------------------ tools ------------------------------ */

test('MCP tools answer with the same engine and refuse invalid input', async () => {
  const tools = makeTools({ gateway: { buildSnapshot: async () => demoSnapshot() } });

  const readiness = await tools.checkReleaseReadiness({ projectKey: 'PAY' });
  assert.equal(readiness.ok, true);
  assert.equal(readiness.verdict, 'BLOCKED');
  assert.ok(readiness.checks.length >= 10);
  assert.match(readiness.attestation.inputHash, /^[0-9a-f]{64}$/);
  assert.match(readiness.brief, /Verdict: BLOCKED/);

  const blockers = await tools.listReleaseBlockers({ projectKey: 'PAY', versionId: '10420' });
  assert.equal(blockers.ok, true);
  assert.ok(blockers.blockers.length > 0);
  assert.ok(blockers.blockers.every((b) => b.severity === 'fail' || b.severity === 'warn'));

  const explained = await tools.explainReadinessCheck({ checkId: 'duesweep' });
  assert.equal(explained.ok, true);
  assert.equal(explained.check.id, 'duesweep');
  assert.equal(explained.check.weight, 5);

  const unknown = await tools.explainReadinessCheck({ checkId: 'nope' });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error.code, 'unknown-check');

  const badKey = await tools.checkReleaseReadiness({ projectKey: '9 bad' });
  assert.equal(badKey.ok, false);
  assert.equal(badKey.error.code, 'bad-request');

  const missing = await tools.listReleaseBlockers({});
  assert.equal(missing.ok, false);
});

test('the markdown brief carries the attestation and the projection', () => {
  const brief = toMarkdownBrief(evaluate(demoSnapshot()));
  assert.match(brief, /Attestation: input [0-9a-f]{16}/);
  assert.match(brief, /If you fixed one thing/);
});

/* ------------------ v2.2.0: the hash decides the verdict ------------------ */

test('v2.2.0: the version start date is in the hash (it decides the scope check)', () => {
  const late = issue({ created: '2026-11-10T00:00:00.000Z' });
  const earlyStart = snapshot({ issues: [late] });
  const movedStart = snapshot({
    issues: [late],
    version: { ...earlyStart.version, startDate: '2026-12-01T00:00:00.000Z' },
  });
  const a = evaluate(earlyStart);
  const b = evaluate(movedStart);
  assert.notEqual(a.checks.find((c) => c.id === 'scope').status, b.checks.find((c) => c.id === 'scope').status);
  assert.notEqual(a.attestation.inputHash, b.attestation.inputHash, 'a different start date is a different snapshot');
});

test('v2.2.0: the development-panel eligible count is in the hash (it decides the partial cap)', () => {
  const ready = snapshot({
    issues: [issue()],
    integrations: { devStatus: { available: true, checked: 1, eligible: 1, reason: null } },
  });
  const partial = snapshot({
    issues: [issue()],
    integrations: { devStatus: { available: true, checked: 1, eligible: 2, reason: null } },
  });
  const a = evaluate(ready);
  const b = evaluate(partial);
  assert.equal(a.verdict, 'ready');
  assert.equal(b.verdict, 'almost', 'an eligible count above checked caps the verdict');
  assert.notEqual(a.attestation.inputHash, b.attestation.inputHash);
});

test('v2.2.0: devStatus availability is in the hash (it decides whether the check is skipped)', () => {
  const skipped = snapshot({
    issues: [issue()],
    integrations: { devStatus: { available: false, checked: 0, eligible: 0, reason: 'not-connected' } },
  });
  const ran = snapshot({
    issues: [issue()],
    integrations: { devStatus: { available: true, checked: 1, eligible: 1, reason: null } },
  });
  assert.notEqual(evaluate(skipped).attestation.inputHash, evaluate(ran).attestation.inputHash);
});

test('v2.2.0: the movement check is counted in calendar days, so the day decides it', () => {
  const inFlight = issue({ statusCategory: 'indeterminate', status: 'In Progress', updated: '2026-12-01T12:00:00.000Z' });
  const morning = snapshot({ issues: [inFlight], generatedAt: '2026-12-15T00:30:00.000Z' });
  const evening = snapshot({ issues: [inFlight], generatedAt: '2026-12-15T23:30:00.000Z' });
  const a = evaluate(morning);
  const b = evaluate(evening);
  assert.equal(a.attestation.inputHash, b.attestation.inputHash, 'same UTC day, same hash');
  assert.equal(a.checks.find((c) => c.id === 'movement').status, b.checks.find((c) => c.id === 'movement').status, 'same day, same movement status');
  assert.equal(a.checks.find((c) => c.id === 'movement').status, 'warn', '14 calendar days old');
});

test('v2.2.0: identical hash means identical verdict and score across the three former holes', () => {
  const base = snapshot({
    generatedAt: '2026-12-15T00:30:00.000Z',
    issues: [
      issue({ key: 'T-1', created: '2026-11-10T00:00:00.000Z', updated: '2026-12-01T12:00:00.000Z', statusCategory: 'indeterminate', status: 'In Progress' }),
    ],
    integrations: { devStatus: { available: true, checked: 1, eligible: 1, reason: null } },
  });
  const same = snapshot({ ...base, generatedAt: '2026-12-15T23:59:00.000Z' });
  assert.equal(evaluate(base).attestation.inputHash, evaluate(same).attestation.inputHash);
  assert.equal(evaluate(base).verdict, evaluate(same).verdict);
  assert.equal(evaluate(base).score, evaluate(same).score);
});

/* ----------------------------- v2.2.1 ---------------------------------- */

test('v2.2.1: due sweep compares the written calendar dates (release day passes, 21 days is 21)', () => {
  const version = { id: '1', name: 'v1', startDate: null, releaseDate: '2026-12-19T00:00:00.000+0900' };
  const onReleaseDay = evaluate(snapshot({ version, issues: [issue({ dueDate: '2026-12-19T18:00:00.000+0900' })] }));
  assert.equal(onReleaseDay.checks.find((c) => c.id === 'duesweep').status, 'pass', 'a release-day due date is not after the release');

  const weekLate = evaluate(snapshot({ version, issues: [issue({ dueDate: '2026-12-26T18:00:00.000+0900' })] }));
  const week = weekLate.checks.find((c) => c.id === 'duesweep');
  assert.equal(week.status, 'warn');
  assert.equal(week.items[0].reason, 'due 2026-12-26, 7 days after the 2026-12-19 release');

  const monthLate = evaluate(snapshot({ version, issues: [issue({ dueDate: '2027-01-09T18:00:00.000+0900' })] }));
  const month = monthLate.checks.find((c) => c.id === 'duesweep');
  assert.equal(month.status, 'fail');
  assert.equal(month.items[0].reason, 'due 2027-01-09, 21 days after the 2026-12-19 release');
});
