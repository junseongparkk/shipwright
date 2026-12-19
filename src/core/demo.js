/**
 * Demo workspace for Shipwright.
 *
 * A deliberately imperfect release: enough blockers, idle work and late scope
 * to show what the product does on an empty Jira site. All names are fictional.
 */

const ISSUES = [
  // key, summary, status, category, assignee, priority, type, created, updated, labels, points, parent, links, subtasks, ac, prs
  ['PAY-101', 'Checkout v3 rollout flag and kill switch', 'Done', 'done', 'Mina Park', 'High', 'Story', '2026-10-02', '2026-12-09', [], 3, 'PAY-90', [], [], true],
  ['PAY-102', 'Stripe payment intent creation behind adapter', 'Done', 'done', 'Jae Kim', 'High', 'Story', '2026-10-03', '2026-12-04', [], 5, 'PAY-90', [], [], true],
  ['PAY-103', 'Idempotency keys for retried charges', 'Done', 'done', 'Jae Kim', 'High', 'Story', '2026-10-04', '2026-12-05', [], 5, 'PAY-90', [], [], true],
  ['PAY-104', 'Currency rounding table for KRW/JPY', 'Done', 'done', 'Sora Lee', 'Medium', 'Story', '2026-10-05', '2026-12-01', [], 2, 'PAY-91', [], [], true],
  ['PAY-105', 'Tax service contract tests', 'Done', 'done', 'Evan Cho', 'Medium', 'Task', '2026-10-06', '2026-12-02', [], 2, 'PAY-91', [], [], true],
  ['PAY-106', '3-D Secure challenge flow (KR cards)', 'In Progress', 'indeterminate', 'Mina Park', 'High', 'Story', '2026-10-09', '2026-12-11', [], 8, 'PAY-90', [], [], true,
    [{ id: '4821', title: 'feat: 3ds2 challenge window', status: 'OPEN', url: 'https://bitbucket.org/example/payments/pull-requests/4821' }]],
  ['PAY-107', 'Apple Pay domain verification', 'In Progress', 'indeterminate', 'Sora Lee', 'Medium', 'Task', '2026-10-10', '2026-12-10', [], 3, 'PAY-92', [], [], true],
  ['PAY-108', 'Refund partial-amount API', 'In Progress', 'indeterminate', 'Jae Kim', 'Medium', 'Story', '2026-10-11', '2026-12-08', [], 5, 'PAY-92', [], [], true,
    [{ id: '4830', title: 'feat: partial refunds', status: 'OPEN', url: 'https://bitbucket.org/example/payments/pull-requests/4830' }]],
  ['PAY-109', 'Webhook signature rotation', 'To Do', 'new', 'Evan Cho', 'Medium', 'Task', '2026-10-12', '2026-11-28', [], 2, 'PAY-92', [], [], false],
  ['PAY-110', 'Checkout error copy — Korean and English', 'Done', 'done', 'Dana Seo', 'Low', 'Task', '2026-10-12', '2026-12-03', [], 1, 'PAY-93', [], [], true],
  ['PAY-111', 'Address validation for APAC', 'In Progress', 'indeterminate', 'Dana Seo', 'Medium', 'Story', '2026-10-13', '2026-12-09', [], 5, 'PAY-93', [], [], false],
  ['PAY-112', 'Decline-code mapping table', 'Done', 'done', 'Evan Cho', 'Medium', 'Task', '2026-10-14', '2026-12-06', [], 2, 'PAY-93', [], [], true],
  ['PAY-113', 'Payment method ordering per market', 'To Do', 'new', 'Sora Lee', 'Low', 'Story', '2026-10-15', '2026-11-30', [], 3, 'PAY-94', [], [], false],
  ['PAY-114', 'Fraud rules regression pack', 'In Progress', 'indeterminate', 'Mina Park', 'High', 'Story', '2026-10-16', '2026-12-12', [], 5, 'PAY-94', [], [], true],
  ['PAY-115', 'Receipt template v3', 'To Do', 'new', 'Dana Seo', 'Low', 'Task', '2026-10-16', '2026-12-01', [], 1, 'PAY-95', [], [], false],
  ['PAY-116', 'Merchant dashboard: settlement date', 'Done', 'done', 'Jae Kim', 'Medium', 'Story', '2026-10-17', '2026-12-07', [], 3, 'PAY-95', [], [], true],
  ['PAY-117', 'Batch payout retry policy', 'In Progress', 'indeterminate', 'Evan Cho', 'High', 'Story', '2026-10-18', '2026-12-12', [], 8, 'PAY-96', [], [], true],
  ['PAY-118', 'Ledger export — CSV schema freeze', 'To Do', 'new', 'Sora Lee', 'Medium', 'Task', '2026-10-18', '2026-12-02', [], 2, 'PAY-96', [], [], true],
  ['PAY-119', 'Sandbox seed data for partners', 'To Do', 'new', 'Dana Seo', 'Low', 'Task', '2026-10-19', '2026-12-03', [], 2, 'PAY-97', [], [], false],
  ['PAY-120', 'Rate-limit headers on public API', 'In Progress', 'indeterminate', 'Jae Kim', 'Medium', 'Task', '2026-10-20', '2026-12-11', [], 3, 'PAY-97', [], [], true],
  ['PAY-121', 'PCI evidence pack for Q4', 'To Do', 'new', 'Mina Park', 'High', 'Task', '2026-10-20', '2026-12-04', ['compliance'], 5, 'PAY-98', [], [], false],
  ['PAY-122', 'Refund notification email', 'To Do', 'new', 'Dana Seo', 'Low', 'Task', '2026-10-21', '2026-12-05', [], 1, 'PAY-98', [], [], true],
  ['PAY-123', 'Currency selector accessibility', 'Done', 'done', 'Dana Seo', 'Medium', 'Task', '2026-10-22', '2026-12-08', [], 2, 'PAY-99', [], [], true],
  ['PAY-124', 'Checkout latency budget alert', 'In Progress', 'indeterminate', 'Evan Cho', 'Medium', 'Task', '2026-10-23', '2026-12-10', [], 3, 'PAY-99', [], [], true],
  ['PAY-125', 'Partner API changelog', 'To Do', 'new', 'Sora Lee', 'Low', 'Task', '2026-10-23', '2026-12-06', [], 1, 'PAY-100', [], [], true],

  // A second wave created after the version started (late scope)
  ['PAY-201', 'Hotfix: duplicate capture on retry', 'To Do', 'new', 'Jae Kim', 'Blocker', 'Bug', '2026-11-27', '2026-12-12', ['release-blocker'], 3, null, [], [], false],
  ['PAY-202', 'Support escalation: refund stuck 7 days', 'In Progress', 'indeterminate', 'Mina Park', 'Highest', 'Bug', '2026-11-28', '2026-12-12', ['customer-escalation'], 2, null, [], [], false,
    [{ id: '4844', title: 'fix: refund state machine', status: 'OPEN', url: 'https://bitbucket.org/example/payments/pull-requests/4844' }]],
  ['PAY-203', 'Enable Naver Pay wallet in checkout', 'To Do', 'new', null, 'High', 'Story', '2026-11-29', '2026-12-01', [], 8, 'PAY-94', [], [], false],
  ['PAY-204', 'Add Indonesian language pack', 'To Do', 'new', 'Dana Seo', 'Low', 'Task', '2026-11-30', '2026-12-04', [], 2, 'PAY-93', [], [], false],
  ['PAY-205', 'Temporary banner for maintenance window', 'In Progress', 'indeterminate', null, 'Medium', 'Task', '2026-12-01', '2026-12-09', [], 1, null, [], [], true],
  ['PAY-206', 'Migrate legacy card tokens', 'To Do', 'new', 'Sora Lee', 'High', 'Story', '2026-12-02', '2026-12-07', [], null, 'PAY-91', [], [], false],
  ['PAY-207', 'Partner sandbox SSO', 'In Progress', 'indeterminate', 'Evan Cho', 'Medium', 'Story', '2026-10-20', '2026-11-20', [], 5, null, [], [], true],
  ['PAY-208', 'Fix currency label overflow in JA', 'Done', 'done', 'Dana Seo', 'Low', 'Bug', '2026-12-03', '2026-12-09', [], 1, 'PAY-93', [], [], true],

  // Blocked chain
  ['PAY-176', 'Tax engine upgrade to v5', 'In Progress', 'indeterminate', 'Evan Cho', 'High', 'Story', '2026-10-06', '2026-12-12', [], 8, 'PAY-91', [], [], true],
  ['PAY-188', 'Tax breakdown on receipt', 'To Do', 'new', 'Sora Lee', 'Medium', 'Task', '2026-11-19', '2026-12-05', [], 2, 'PAY-91', [{ type: 'is blocked by', key: 'PAY-176', summary: 'Tax engine upgrade to v5', status: 'In Progress', statusCategory: 'indeterminate' }], [], false],
  ['PAY-219', 'Partner webhook replay tool', 'In Progress', 'indeterminate', 'Jae Kim', 'Medium', 'Task', '2026-10-15', '2026-11-25', [], null, null, [], [], false],
  ['PAY-221', 'Webhook replay console', 'To Do', 'new', 'Jae Kim', 'Medium', 'Story', '2026-12-04', '2026-12-06', [], 3, 'PAY-97', [{ type: 'is blocked by', key: 'PAY-219', summary: 'Partner webhook replay tool', status: 'In Progress', statusCategory: 'indeterminate' }], [{ key: 'PAY-221-1', summary: 'Replay request form', status: 'Done', statusCategory: 'done' }, { key: 'PAY-221-2', summary: 'Replay audit log', status: 'To Do', statusCategory: 'new' }], false],
  ['PAY-230', 'Settlement report API v2', 'In Progress', 'indeterminate', 'Mina Park', 'High', 'Story', '2026-11-26', '2026-12-11', [], 5, 'PAY-96', [], [], true],
  ['PAY-232', 'Merchant settlement export v2', 'To Do', 'new', null, 'High', 'Story', '2026-12-05', '2026-12-08', [], 5, 'PAY-96', [{ type: 'is blocked by', key: 'PAY-230', summary: 'Settlement report API v2', status: 'In Progress', statusCategory: 'indeterminate' }, { type: 'is blocked by', key: 'OPS-88', summary: 'Settlement export gateway', status: 'In Progress', statusCategory: 'indeterminate' }], [], false],

  // Idle in-flight work
  ['PAY-150', 'Checkout A/B experiment wiring', 'In Progress', 'indeterminate', 'Dana Seo', 'Medium', 'Story', '2026-10-02', '2026-11-24', [], 3, 'PAY-99', [], [{ key: 'PAY-150-1', summary: 'Experiment flag', status: 'Done', statusCategory: 'done' }, { key: 'PAY-150-2', summary: 'Metrics dashboard', status: 'To Do', statusCategory: 'new' }], true],
  ['PAY-151', 'Legacy redirect for old checkout URL', 'In Progress', 'indeterminate', 'Jae Kim', 'Low', 'Task', '2026-10-04', '2026-11-25', [], 2, null, [], [], false],

  // Clean, well-formed work
  ['PAY-160', 'Checkout smoke tests in CI', 'Done', 'done', 'Evan Cho', 'Medium', 'Task', '2026-10-08', '2026-12-09', [], 2, 'PAY-98', [], [], true],
  ['PAY-161', 'Merchant-facing release notes', 'In Progress', 'indeterminate', 'Sora Lee', 'Low', 'Task', '2026-10-15', '2026-12-12', [], 1, 'PAY-100', [], [], true],
  ['PAY-162', 'Load test: 2x peak traffic', 'Done', 'done', 'Mina Park', 'Medium', 'Task', '2026-10-16', '2026-12-10', [], 3, 'PAY-98', [], [], true],
  ['PAY-163', 'Rollback runbook review', 'To Do', 'new', 'Evan Cho', 'Medium', 'Task', '2026-11-20', '2026-12-09', ['runbook'], 1, 'PAY-98', [], [], true],
];

/**
 * Due dates are set on a few issues only: two after the release date and one
 * on the day before it. That is enough to show the due-date sweep without
 * turning the sample into a wall of red.
 */
const DUE_DATES = {
  'PAY-204': '2027-01-09',
  'PAY-232': '2027-01-15',
  'PAY-163': '2026-12-18',
};

/**
 * @returns {Object} a snapshot accepted by evaluate()
 */
export function demoSnapshot() {
  const issues = ISSUES.map((row) => {
    const [
      key, summary, status, statusCategory, assignee, priority, type,
      created, updated, labels, points, parent, links, subtasks, ac, prs,
    ] = row;
    return {
      key,
      summary,
      status,
      statusCategory,
      assignee: assignee || null,
      priority,
      type,
      created: `${created}T09:00:00.000+0900`,
      updated: `${updated}T18:00:00.000+0900`,
      dueDate: DUE_DATES[key] ? `${DUE_DATES[key]}T18:00:00.000+0900` : null,
      labels: labels || [],
      points: typeof points === 'number' ? points : null,
      parentKey: parent || null,
      links: (links || []).map((link) => ({
        ...link,
        typeName: 'Blocks',
        direction: 'inward',
        blockedBy: /blocked\s*by/i.test(String(link.type)),
        blocks: /^blocks$/i.test(String(link.type)),
      })),
      subtasks: subtasks || [],
      descriptionText: ac ? 'Acceptance criteria: described in the ticket.' : 'Context only. No acceptance criteria yet.',
      hasAcceptanceCriteria: Boolean(ac),
      prs: prs || [],
    };
  });

  return {
    generatedAt: '2026-12-13T10:20:00.000Z',
    project: { key: 'PAY', name: 'Payments Platform' },
    version: {
      id: '10420',
      name: 'Checkout v3 — 2026.12',
      startDate: '2026-11-16T00:00:00.000+0900',
      releaseDate: '2026-12-19T00:00:00.000+0900',
      released: false,
    },
    issues,
    integrations: {
      devStatus: { available: true, checked: 17, eligible: 17, reason: null },
      fields: { points: { name: 'Story Points', exact: true } },
    },
    completeness: { issuesCap: 300, truncated: false },
    demo: true,
  };
}
