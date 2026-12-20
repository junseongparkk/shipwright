import test from 'node:test';
import assert from 'node:assert/strict';
import { createJiraGateway, JiraError, routeValue } from '../src/gateway.js';

function response(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    json: async () => data,
  };
}

function fakeJira(routes) {
  const calls = [];
  async function request(routeObject, init = {}) {
    const path = routeValue(routeObject);
    calls.push({ path, init });
    for (const [matcher, handler] of routes) {
      if (typeof matcher === 'string' ? path.includes(matcher) : matcher.test(path)) {
        return handler(path, init);
      }
    }
    return response({ errorMessages: ['not mocked: ' + path] }, 404);
  }
  request.calls = calls;
  return request;
}

test('projects paginate until isLast and sort by name', async () => {
  const request = fakeJira([
    [
      '/rest/api/3/project/search',
      (path) =>
        path.includes('startAt=0')
          ? response({ values: [{ key: 'Z', name: 'Zeta' }], isLast: false })
          : response({ values: [{ key: 'A', name: 'Alpha' }], isLast: true }),
    ],
  ]);
  const gateway = createJiraGateway({ request });
  const projects = await gateway.listProjects();
  assert.deepEqual(projects.map((p) => p.key), ['A', 'Z']);
  assert.equal(request.calls.length, 2);
});

test('versions drop released and archived ones and sort by release date', async () => {
  const request = fakeJira([
    [
      '/versions',
      () =>
        response([
          { id: 3, name: 'Later', released: false, releaseDate: '2027-02-01' },
          { id: 1, name: 'Soon', released: false, releaseDate: '2026-12-19' },
          { id: 2, name: 'Old', released: true, releaseDate: '2026-01-01' },
          { id: 4, name: 'Archived', released: false, archived: true },
        ]),
    ],
  ]);
  const gateway = createJiraGateway({ request });
  const versions = await gateway.listVersions('PAY');
  assert.deepEqual(versions.map((v) => v.id), ['1', '3']);
});

test('snapshot uses the version id in JQL, the discovered points field and the project name', async () => {
  const request = fakeJira([
    ['/rest/api/3/field', () => response([{ id: 'customfield_10016', name: 'Story Points', schema: { type: 'number' } }])],
    [
      '/rest/api/3/search/jql',
      () =>
        response({
          issues: [
            {
              id: '10',
              key: 'PAY-10',
              fields: {
                summary: 'Card flow',
                status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
                assignee: { displayName: 'Mina Park' },
                priority: { name: 'High' },
                issuetype: { name: 'Story' },
                created: '2026-11-20T00:00:00.000Z',
                updated: '2026-12-10T00:00:00.000Z',
                labels: [],
                issuelinks: [],
                subtasks: [],
                description: null,
                customfield_10016: 5,
              },
            },
          ],
          isLast: true,
        }),
    ],
    [
      '/rest/dev-status',
      () =>
        response({
          detail: [
            {
              pullRequests: [
                { id: '77', name: 'feat: card flow', status: 'OPEN', url: 'https://example/pr/77' },
              ],
            },
          ],
        }),
    ],
    [/\/rest\/api\/3\/project\/PAY$/, () => response({ key: 'PAY', name: 'Payments Platform' })],
  ]);

  const gateway = createJiraGateway({ request });
  const snapshot = await gateway.buildSnapshot({
    projectKey: 'PAY',
    version: { id: '10420', name: 'Checkout v3' },
  });

  const search = request.calls.find((c) => c.path === '/rest/api/3/search/jql');
  const body = JSON.parse(search.init.body);
  assert.match(body.jql, /fixVersion = 10420/);
  assert.ok(body.fields.includes('customfield_10016'));

  assert.equal(snapshot.project.name, 'Payments Platform');
  assert.equal(snapshot.issues[0].points, 5);
  assert.equal(snapshot.issues[0].prs[0].status, 'OPEN');
  assert.equal(snapshot.integrations.devStatus.available, true);
  assert.equal(snapshot.integrations.devStatus.checked, 1);
});

test('a failed development panel does not fail the release check', async () => {
  const request = fakeJira([
    ['/rest/api/3/field', () => response([])],
    [
      '/rest/api/3/search/jql',
      () =>
        response({
          issues: [
            {
              id: '11',
              key: 'PAY-11',
              fields: {
                summary: 'Thing',
                status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
                assignee: { displayName: 'A' },
                priority: { name: 'Medium' },
                issuetype: { name: 'Task' },
                created: '2026-11-20T00:00:00.000Z',
                updated: '2026-12-10T00:00:00.000Z',
                labels: [],
                issuelinks: [],
                subtasks: [],
                description: null,
              },
            },
          ],
          isLast: true,
        }),
    ],
    ['/rest/dev-status', () => response({ errorMessages: ['no dev info'] }, 404)],
    [/\/rest\/api\/3\/project\/PAY$/, () => response({ key: 'PAY', name: 'Payments Platform' })],
  ]);
  const gateway = createJiraGateway({ request });
  const snapshot = await gateway.buildSnapshot({ projectKey: 'PAY', version: null });
  assert.equal(snapshot.integrations.devStatus.available, false);
  assert.equal(snapshot.issues[0].prs.length, 0);
  // A 404 from the development panel means the site does not expose it; the
  // reason is a named state the UI can explain, not the raw upstream message.
  assert.equal(snapshot.integrations.devStatus.reason, 'development-panel-endpoint-missing');
});

test('Jira errors carry the status so the UI can explain them', async () => {
  const request = fakeJira([['/rest/api/3/project/search', () => response({ errorMessages: ['No permission'] }, 403)]]);
  const gateway = createJiraGateway({ request });
  await assert.rejects(
    () => gateway.listProjects(),
    (err) => err instanceof JiraError && err.status === 403 && err.message === 'No permission'
  );
});

test('a site that withholds development information yields a skipped check, not a pass', async () => {
  const { createJiraGateway } = await import('../src/gateway.js');
  // Jira answers the dev-status endpoint with 401 "scope does not match" for
  // Forge apps: it is not part of the published API. That must read as
  // "unavailable", never as "no open pull requests".
  const request = async (path) => {
    const url = String(path);
    if (url.startsWith('/rest/api/3/search/jql')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          isLast: true,
          issues: [
            {
              id: '1',
              key: 'PAY-1',
              fields: {
                summary: 'In-flight work',
                status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
                issuetype: { name: 'Task' },
                created: '2026-11-01T00:00:00.000+0900',
                updated: '2026-12-10T00:00:00.000+0900',
                description: { type: 'doc', version: 1, content: [] },
              },
            },
          ],
        }),
      };
    }
    if (url.startsWith('/rest/dev-status')) {
      return { ok: false, status: 401, statusText: 'Unauthorized', json: async () => ({ code: 401, message: 'Unauthorized; scope does not match' }) };
    }
    if (url === '/rest/api/3/field') return { ok: true, status: 200, json: async () => [] };
    if (url === '/rest/api/3/project/PAY') return { ok: true, status: 200, json: async () => ({ key: 'PAY', name: 'Payments' }) };
    return { ok: false, status: 404, statusText: 'Not Found', json: async () => ({}) };
  };
  const gateway = createJiraGateway({ request, route: (s, ...v) => s.reduce((a, p, i) => a + p + (i < v.length ? v[i] : ''), '') });
  const snapshot = await gateway.buildSnapshot({ projectKey: 'PAY', version: null });
  assert.equal(snapshot.integrations.devStatus.available, false);
  assert.equal(snapshot.integrations.devStatus.reason, 'development-information-not-available-to-apps');
  const { evaluate } = await import('../src/core/checks.js');
  const result = evaluate(snapshot);
  const check = result.checks.find((c) => c.id === 'pullrequests');
  assert.equal(check.status, 'skipped');
  assert.match(check.detail, /does not give apps development information/);
  assert.match(check.how, /not part of the published Jira REST API/);
});
