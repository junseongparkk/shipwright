import { makeResolver } from '@forge/resolver';
import { forgeJiraGateway, JiraError } from './jira.js';
import { evaluate, toMarkdownBrief } from './core/checks.js';
import { demoSnapshot } from './core/demo.js';
import { makeTools } from './mcp.js';

const DEMO_PROJECT = { key: 'PAY', name: 'Payments Platform (sample)' };
const DEMO_VERSIONS = [
  {
    id: 'demo',
    name: 'Checkout v3 — 2026.12 (sample)',
    startDate: '2026-11-16T00:00:00.000+0900',
    releaseDate: '2026-12-19T00:00:00.000+0900',
    released: false,
  },
];

const PROJECT_KEY = /^[A-Za-z][A-Za-z0-9_]{0,49}$/;
const VERSION_ID = /^[0-9]{1,20}$/;

function badRequest(message) {
  return { ok: false, error: { code: 'bad-request', message } };
}

function validScope(projectKey, version) {
  if (typeof projectKey !== 'string' || !PROJECT_KEY.test(projectKey)) return false;
  if (version && version.id != null && !VERSION_ID.test(String(version.id))) return false;
  return true;
}

function fail(err) {
  const code = err instanceof JiraError ? err.status || 'jira' : err?.name || 'error';
  console.error('[shipwright]', err?.message || err);
  return {
    ok: false,
    error: {
      code,
      message: humanMessage(err),
    },
  };
}

function humanMessage(err) {
  if (err instanceof JiraError && err.status === 403) {
    return 'Shipwright does not have permission to read this project. Ask a Jira admin to check the app’s access.';
  }
  if (err instanceof JiraError && err.status === 404) {
    return 'That project or version is no longer available. Refresh the list and try again.';
  }
  if (err instanceof JiraError && err.status === 401) {
    return 'Your Jira session has expired. Reload the page and sign in again.';
  }
  return err?.message || 'Something went wrong while talking to Jira.';
}

export const handler = makeResolver({
  bootstrap: async () => {
    try {
      const projects = await forgeJiraGateway().listProjects();
      return { ok: true, projects, demoProject: DEMO_PROJECT };
    } catch (err) {
      return { ...fail(err), projects: [], demoProject: DEMO_PROJECT };
    }
  },

  listVersions: async (req) => {
    const { projectKey } = req.payload || {};
    if (!projectKey) return badRequest('Choose a project first.');
    if (!PROJECT_KEY.test(String(projectKey))) return badRequest('That project key does not look valid.');
    if (projectKey === DEMO_PROJECT.key) return { ok: true, versions: DEMO_VERSIONS };
    try {
      const versions = await forgeJiraGateway().listVersions(projectKey);
      return { ok: true, versions };
    } catch (err) {
      return { ...fail(err), versions: [] };
    }
  },

  runCheck: async (req) => {
    const { projectKey, version = null, demo = false } = req.payload || {};
    try {
      let snapshot;
      if (demo) {
        snapshot = demoSnapshot();
      } else {
        if (!projectKey) return badRequest('Choose a project first.');
        if (!validScope(projectKey, version)) return badRequest('That project or version is not valid.');
        snapshot = await forgeJiraGateway().buildSnapshot({ projectKey, version });
      }
      const result = evaluate(snapshot);
      return {
        ok: true,
        result,
        brief: toMarkdownBrief(result),
        demo: Boolean(demo),
        truncated: Boolean(snapshot.truncated),
        notes: snapshot.notes || null,
      };
    } catch (err) {
      return fail(err);
    }
  },
});

/* ------------------------------------------------------------------ */
/* Rovo MCP tools (manifest: rovo:mcp → action → these functions)      */
/* ------------------------------------------------------------------ */

export async function checkReadiness(payload) {
  return safeTool('checkReleaseReadiness', payload);
}

export async function listBlockers(payload) {
  return safeTool('listReleaseBlockers', payload);
}

export async function explainCheck(payload) {
  return safeTool('explainReadinessCheck', payload);
}

/**
 * One gateway and one set of tools per invocation: no tenant data (a project
 * key, a field id, a snapshot) outlives the call that read it.
 */
async function safeTool(method, payload) {
  try {
    const tools = makeTools({ gateway: forgeJiraGateway() });
    return await tools[method](payload);
  } catch (err) {
    console.error('[shipwright:mcp]', err?.message || err);
    return { ok: false, error: { code: 'tool-error', message: err?.message || 'The tool could not finish.' } };
  }
}
