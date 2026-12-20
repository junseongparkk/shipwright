import test from 'node:test';
import assert from 'node:assert/strict';
import { demoSnapshot } from '../src/core/demo.js';
import { evaluate, toMarkdownBrief, isBlocker } from '../src/core/checks.js';
import { adfToText, hasAcceptanceCriteria } from '../src/core/adf.js';
import { normalizeIssue, normalizeLinks } from '../src/core/normalize.js';

const fixedNow = '2026-12-13T10:20:00.000Z';

function snapshot(overrides = {}) {
  return {
    generatedAt: fixedNow,
    project: { key: 'T', name: 'Test' },
    version: { id: '1', name: 'v1', startDate: '2026-11-01T00:00:00.000Z', releaseDate: '2026-12-01T00:00:00.000Z' },
    issues: [],
    integrations: { devStatus: { available: false, checked: 0 } },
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

test('demo release is blocked and names its blockers', () => {
  const result = evaluate(demoSnapshot());
  assert.equal(result.verdict, 'blocked');
  const blockers = result.checks.find((c) => c.id === 'blockers');
  assert.equal(blockers.status, 'fail');
  assert.equal(blockers.count, 2);
  assert.ok(result.score > 0 && result.score < 100);
  assert.ok(result.fixFirst.length > 0);
  assert.ok(result.headline.toLowerCase().includes('blocker'));
});

test('required blocker failure caps the verdict even when everything else passes', () => {
  const result = evaluate(
    snapshot({ issues: [issue({ priority: 'Blocker', key: 'T-9' }), issue({ key: 'T-10' })] })
  );
  assert.equal(result.verdict, 'blocked');
  assert.equal(result.checks.find((c) => c.id === 'blockers').status, 'fail');
});

test('clean release is ready and scores 100', () => {
  const result = evaluate(snapshot({ issues: [issue(), issue({ key: 'T-2' })] }));
  assert.equal(result.verdict, 'ready');
  assert.equal(result.score, 100);
});

test('skipped checks are excluded from the score and explained', () => {
  const noStart = snapshot({
    version: { id: '1', name: 'v1', startDate: null, releaseDate: null },
    issues: [issue()],
  });
  const result = evaluate(noStart);
  const scope = result.checks.find((c) => c.id === 'scope');
  assert.equal(scope.status, 'skipped');
  assert.equal(result.provenance.checksSkipped, 3); // scope + due dates + pull requests
  assert.equal(result.provenance.checksRun, 7);
  assert.equal(result.score, 100);
});

test('stale in-flight work is caught with its age', () => {
  const result = evaluate(
    snapshot({ issues: [issue({ statusCategory: 'indeterminate', status: 'In Progress', updated: '2026-11-01T00:00:00.000Z' })] })
  );
  const moving = result.checks.find((c) => c.id === 'movement');
  assert.equal(moving.status, 'fail');
  assert.match(moving.items[0].reason, /no update for \d+ days/);
});

test('unassigned in-flight work is a warning; three or more is a failure', () => {
  const one = evaluate(snapshot({ issues: [issue({ statusCategory: 'indeterminate', assignee: null })] }));
  assert.equal(one.checks.find((c) => c.id === 'owners').status, 'warn');

  const three = evaluate(
    snapshot({
      issues: [
        issue({ key: 'T-1', statusCategory: 'indeterminate', assignee: null }),
        issue({ key: 'T-2', statusCategory: 'indeterminate', assignee: null }),
        issue({ key: 'T-3', statusCategory: 'indeterminate', assignee: null }),
      ],
    })
  );
  assert.equal(three.checks.find((c) => c.id === 'owners').status, 'fail');
});

test('late scope uses the version start date, not a guess', () => {
  const result = evaluate(
    snapshot({
      issues: [
        issue({ key: 'T-1', created: '2026-10-01T00:00:00.000Z' }),
        issue({ key: 'T-2', created: '2026-11-20T00:00:00.000Z' }),
      ],
    })
  );
  const scope = result.checks.find((c) => c.id === 'scope');
  assert.equal(scope.count, 1);
  assert.equal(scope.items[0].key, 'T-2');
});

test('blocked-by links to open issues are dependencies', () => {
  const result = evaluate(
    snapshot({
      issues: [
        issue({
          key: 'T-3',
          links: [{ type: 'is blocked by', key: 'T-8', summary: 'upstream', status: 'In Progress', statusCategory: 'indeterminate' }],
        }),
      ],
    })
  );
  const deps = result.checks.find((c) => c.id === 'dependencies');
  assert.equal(deps.status, 'fail');
  assert.equal(deps.items[0].relatedKey, 'T-8');
});

test('open pull requests count only when the development panel answered', () => {
  const connected = evaluate(
    snapshot({
      integrations: { devStatus: { available: true, checked: 3 } },
      issues: [
        issue({
          statusCategory: 'indeterminate',
          prs: [{ id: '1', title: 'feat', status: 'OPEN', url: 'https://example/1' }],
        }),
      ],
    })
  );
  assert.equal(connected.checks.find((c) => c.id === 'pullrequests').status, 'warn');

  const disconnected = evaluate(snapshot({ issues: [issue()] }));
  assert.equal(disconnected.checks.find((c) => c.id === 'pullrequests').status, 'skipped');
});

test('blocker detection is explicit about priority and label', () => {
  assert.equal(isBlocker(issue({ priority: 'Highest' })), true);
  assert.equal(isBlocker(issue({ labels: ['release-blocker'] })), true);
  assert.equal(isBlocker(issue({ statusCategory: 'done', priority: 'Blocker' })), false);
  assert.equal(isBlocker(issue()), false);
});

test('markdown brief carries the verdict, checks and receipts', () => {
  const brief = toMarkdownBrief(evaluate(demoSnapshot()));
  assert.match(brief, /Verdict: BLOCKED/);
  assert.match(brief, /Blockers cleared/);
  assert.match(brief, /Fix first/);
  assert.ok(brief.length > 500);
});

test('ADF text and acceptance-criteria detection', () => {
  const doc = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Acceptance criteria:' }] },
      { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Charge succeeds' }] }] }] },
    ],
  };
  assert.match(adfToText(doc), /Acceptance criteria/);
  assert.match(adfToText(doc), /Charge succeeds/);
  assert.equal(hasAcceptanceCriteria(doc), true);
  assert.equal(hasAcceptanceCriteria({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Just context' }] }] }), false);
  assert.equal(
    hasAcceptanceCriteria({ type: 'doc', content: [{ type: 'taskList', content: [{ type: 'taskItem', content: [] }] }] }),
    true
  );
});

test('normalisation keeps Jira fields and both link directions', () => {
  const normalized = normalizeIssue(
    {
      id: 42,
      key: 'T-42',
      fields: {
        summary: 'Do a thing',
        status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
        assignee: { displayName: 'Mina Park' },
        priority: { name: 'High' },
        issuetype: { name: 'Story' },
        created: '2026-11-01T00:00:00.000Z',
        updated: '2026-12-01T00:00:00.000Z',
        labels: ['x'],
        parent: { key: 'T-1' },
        issuelinks: [
          { type: { inward: 'is blocked by', outward: 'blocks' }, inwardIssue: { key: 'T-9', fields: { summary: 'up', status: { name: 'To Do', statusCategory: { key: 'new' } } } } },
          { type: { inward: 'is blocked by', outward: 'blocks' }, outwardIssue: { key: 'T-10', fields: { summary: 'down', status: { name: 'Done', statusCategory: { key: 'done' } } } } },
        ],
        subtasks: [{ key: 'T-42-1', fields: { summary: 'sub', status: { name: 'Done', statusCategory: { key: 'done' } } } }],
        description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Acceptance criteria: it works' }] }] },
        customfield_10016: 5,
      },
    },
    'customfield_10016'
  );
  assert.equal(normalized.points, 5);
  assert.equal(normalized.parentKey, 'T-1');
  assert.equal(normalized.hasAcceptanceCriteria, true);
  assert.equal(normalized.links.length, 2);
  assert.equal(normalized.links[0].type, 'is blocked by');
  assert.equal(normalized.links[1].type, 'blocks');
  assert.equal(normalized.subtasks[0].statusCategory, 'done');
});

test('link normalisation tolerates empty data', () => {
  assert.deepEqual(normalizeLinks(undefined), []);
  assert.deepEqual(normalizeLinks([]), []);
});
