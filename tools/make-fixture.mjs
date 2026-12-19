/**
 * Record a Jira Cloud response set for one release, so the gateway, the
 * readiness engine and the MCP server can be exercised without a Jira site.
 *
 * The recording is generated from the same sample release the preview uses
 * (src/core/demo.js), then written out as the exact JSON bodies Jira Cloud
 * REST v3 returns: paginated /rest/api/3/search/jql pages, /rest/api/3/field
 * with a decoy "Original estimate" numeric field, one /rest/dev-status call
 * per in-flight issue, and the project record.
 *
 *   node tools/make-fixture.mjs            # writes tools/fixtures/PAY/*.json
 *
 * The fixture is committable input, not test output: tests/mcp.test.mjs reads
 * the recorded files, so the recorded bytes are what an MCP tool call answers.
 */

import { mkdir, writeFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { demoSnapshot } from '../src/core/demo.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tools', 'fixtures', 'PAY');

const POINTS_FIELD = 'customfield_10016';
const DECOY_TIME_FIELD = 'customfield_10017';
const PAGE_SIZE = 40;

function adf(text) {
  return {
    type: 'doc',
    version: 1,
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

function rawIssue(issue, index) {
  const links = (issue.links || []).map((link) => {
    // The normalizer classifies from the relationship, so the recorded body
    // carries both labels exactly as Jira sends them.
    const type = { id: '10000', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' };
    const target = {
      key: link.key,
      fields: {
        summary: link.summary,
        status: { name: link.status, statusCategory: { key: link.statusCategory } },
      },
    };
    return link.direction === 'outward'
      ? { id: String(20000 + index), type, outwardIssue: target }
      : { id: String(20000 + index), type, inwardIssue: target };
  });

  const fields = {
    summary: issue.summary,
    status: { name: issue.status, statusCategory: { key: issue.statusCategory } },
    assignee: issue.assignee ? { displayName: issue.assignee, avatarUrls: {} } : null,
    priority: issue.priority ? { name: issue.priority } : null,
    issuetype: { name: issue.type },
    created: issue.created,
    updated: issue.updated,
    duedate: issue.dueDate ? issue.dueDate.slice(0, 10) : null,
    labels: issue.labels || [],
    parent: issue.parentKey ? { key: issue.parentKey } : undefined,
    issuelinks: links,
    subtasks: (issue.subtasks || []).map((s) => ({
      key: s.key,
      fields: {
        summary: s.summary,
        status: { name: s.status, statusCategory: { key: s.statusCategory } },
      },
    })),
    description: adf(issue.hasAcceptanceCriteria ? 'Acceptance criteria: described in the ticket.' : 'Context, screenshots and links only.'),
  };
  if (typeof issue.points === 'number') {
    fields[POINTS_FIELD] = issue.points;
    // Hours in a second numeric field: if the app ever picked a numeric field
    // by schema instead of by name, these numbers would become story points.
    fields[DECOY_TIME_FIELD] = issue.points * 4;
  } else {
    fields[DECOY_TIME_FIELD] = 6;
  }

  return { id: String(30000 + index), key: issue.key, fields };
}

const snapshot = demoSnapshot();
const issues = snapshot.issues.map(rawIssue);

const pages = [];
for (let i = 0; i < issues.length; i += PAGE_SIZE) {
  const chunk = issues.slice(i, i + PAGE_SIZE);
  const isLast = i + PAGE_SIZE >= issues.length;
  pages.push({
    isLast,
    ...(isLast ? {} : { nextPageToken: `page-${pages.length + 2}` }),
    issues: chunk,
  });
}

const devStatus = {};
for (const [index, issue] of snapshot.issues.entries()) {
  const rawId = String(30000 + index);
  const detail = (issue.prs || []).length
    ? [
        {
          instance: { name: 'bitbucket.org', typeName: 'Bitbucket' },
          pullRequests: (issue.prs || []).map((pr) => ({
            id: pr.id,
            name: pr.title,
            status: pr.status,
            url: pr.url,
            lastUpdate: issue.updated,
          })),
        },
      ]
    : [];
  devStatus[rawId] = { detail };
}

const fields = [
  { id: 'summary', name: 'Summary', schema: { type: 'string' } },
  { id: 'status', name: 'Status', schema: { type: 'status' } },
  { id: 'assignee', name: 'Assignee', schema: { type: 'user' } },
  { id: 'priority', name: 'Priority', schema: { type: 'priority' } },
  { id: 'issuetype', name: 'Issue Type', schema: { type: 'issuetype' } },
  { id: 'created', name: 'Created', schema: { type: 'datetime' } },
  { id: 'updated', name: 'Updated', schema: { type: 'datetime' } },
  { id: 'duedate', name: 'Due date', schema: { type: 'date' } },
  { id: 'labels', name: 'Labels', schema: { type: 'array', items: 'string' } },
  { id: 'parent', name: 'Parent', schema: { type: 'issuelink' } },
  { id: 'issuelinks', name: 'Issue Links', schema: { type: 'array', items: 'issuelinks' } },
  { id: 'subtasks', name: 'Sub-Tasks', schema: { type: 'array', items: 'issuelinks' } },
  { id: 'description', name: 'Description', schema: { type: 'doc' } },
  { id: POINTS_FIELD, name: 'Story Points', schema: { type: 'number' } },
  {
    id: DECOY_TIME_FIELD,
    name: 'Original estimate',
    schema: { type: 'number', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:float' },
  },
];

const project = {
  key: 'PAY',
  name: 'Payments Platform',
  avatarUrls: { '24x24': 'https://example.atlassian.net/avatar/PAY' },
};

const projectSearch = {
  isLast: true,
  values: [project],
  maxResults: 50,
  startAt: 0,
  total: 1,
};

const versionList = [
  {
    id: '10420',
    name: 'Checkout v3 — 2026.12',
    startDate: snapshot.version.startDate,
    releaseDate: snapshot.version.releaseDate,
    released: false,
    archived: false,
  },
];

await rm(outDir, { recursive: true, force: true });
await mkdir(path.join(outDir, 'dev-status'), { recursive: true });

async function write(name, value) {
  await writeFile(path.join(outDir, name), `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

await write('field.json', fields);
await write('field-page.json', { isLast: true, startAt: 0, maxResults: 5000, total: fields.length, fields });
await write('project.json', project);
await write('project-search.json', projectSearch);
await write('versions.json', versionList);
for (const [i, page] of pages.entries()) {
  await write(`search-page-${i + 1}.json`, page);
}
for (const [id, body] of Object.entries(devStatus)) {
  await write(path.join('dev-status', `${id}.json`), body);
}

await write('recording.json', {
  recordedFor: `${project.key} · ${snapshot.version.name}`,
  recordedAt: new Date().toISOString(),
  source: 'src/core/demo.js (fictional sample release)',
  note: 'Bodies follow the Jira Cloud REST v3 response shapes; no customer data.',
  paths: {
    field: '/rest/api/3/field',
    project: `/rest/api/3/project/${project.key}`,
    versions: `/rest/api/3/project/${project.key}/versions`,
    projectSearch: '/rest/api/3/project/search',
    search: '/rest/api/3/search/jql',
    devStatus: '/rest/dev-status/latest/issue/detail',
  },
  searchPages: pages.length,
  issues: issues.length,
  inFlight: snapshot.issues.filter((i) => i.statusCategory === 'indeterminate').length,
  pullRequests: snapshot.issues.reduce((sum, i) => sum + (i.prs || []).length, 0),
});

console.log(`fixture: ${issues.length} issues in ${pages.length} pages · ${Object.keys(devStatus).length} dev-status records · ${outDir}`);
