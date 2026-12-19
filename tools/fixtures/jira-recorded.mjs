/**
 * A recorded Jira Cloud transport for the MCP server and tests.
 *
 * It answers the same paths the Forge gateway builds (with Forge's route tag,
 * so pagination and query encoding are the ones production uses) from the JSON
 * bodies recorded by tools/make-fixture.mjs. Every call is logged, so a tool
 * answer can show which Jira requests produced it.
 */

import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { defaultRoute } from '../../src/gateway.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, 'PAY');

// A recording is one Jira read, captured at a fixed moment. The readiness
// engine's "work is moving" check counts idle days from the snapshot's
// `generatedAt`, so replaying these bodies on the wall clock would age the
// recorded issues past the verdict they were recorded with. The replay clock
// is the fixture's own recordedAt, so the same recorded bytes evaluate to the
// same finding on any day the tests run.
const RECORDED_AT = JSON.parse(readFileSync(path.join(root, 'recording.json'), 'utf8')).recordedAt;

const cache = new Map();

async function body(name) {
  if (!cache.has(name)) {
    cache.set(name, JSON.parse(await readFile(path.join(root, name), 'utf8')));
  }
  return cache.get(name);
}

function response(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : status === 404 ? 'Not Found' : 'Error',
    json: async () => payload,
  };
}

/**
 * @param {{log?: Array<{path:string,status:number}>}} [options]
 * @returns {{request: Function, route: Function, log: Array, reset: Function, recordedAt: string, now: () => Date}}
 */
export function recordedJira({ log = [] } = {}) {
  const calls = log;

  async function request(pathLike, init = {}) {
    const url = String(pathLike);
    const method = (init.method || 'GET').toUpperCase();
    calls.push({ path: url, method });

    if (method === 'POST' && url.startsWith('/rest/api/3/search/jql')) {
      const payload = init.body ? JSON.parse(init.body) : {};
      const page = payload.nextPageToken === 'page-2' ? 2 : 1;
      return response(await body(`search-page-${page}.json`));
    }
    if (url.startsWith('/rest/api/3/field')) return response(await body('field.json'));
    if (url.startsWith('/rest/api/3/project/search')) return response(await body('project-search.json'));
    if (url === '/rest/api/3/project/PAY') return response(await body('project.json'));
    if (url === '/rest/api/3/project/PAY/versions') return response(await body('versions.json'));
    if (url.startsWith('/rest/dev-status/latest/issue/detail')) {
      const id = new URLSearchParams(url.split('?')[1] || '').get('issueId');
      try {
        return response(await body(path.join('dev-status', `${id}.json`)));
      } catch {
        return response({ errorMessages: ['Issue does not exist or you do not have permission to see it.'] }, 404);
      }
    }
    return response({ errorMessages: [`No recorded response for ${url}`] }, 404);
  }

  return {
    request,
    route: defaultRoute,
    log: calls,
    reset: () => calls.splice(0, calls.length),
    recordedAt: RECORDED_AT,
    now: () => new Date(RECORDED_AT),
  };
}
