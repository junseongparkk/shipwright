/**
 * Shipwright tools for agents (Forge Rovo MCP module).
 *
 * The same deterministic engine the page uses, exposed as three read-only
 * tools: run the readiness check, list what is blocking, and explain how a
 * check is measured. No model is called; every answer can be traced back to an
 * issue key and to the input hash of the snapshot it came from.
 *
 * Two limits are enforced here:
 *  - arguments are checked against the same schema an MCP client is told about,
 *    so a typo (`project`) fails loudly instead of silently reading the wrong
 *    thing;
 *  - every answer is kept under the action module's 5 MB payload ceiling.
 */

import { evaluate, verdictLabel, statusLabel, toMarkdownBrief } from './core/checks.js';
import { TOOL_SPECS, toolByName } from './mcp-schema.js';

const PROJECT_KEY = /^[A-Za-z][A-Za-z0-9_]{0,49}$/;
const VERSION_ID = /^[0-9]{1,20}$/;

/** Forge action module payload ceiling, with headroom for the MCP envelope. */
export const TOOL_RESULT_LIMIT = 4_500_000;

export function makeTools({ gateway }) {
  async function snapshotFor(payload = {}) {
    const projectKey = String(payload.projectKey || '').trim();
    if (!projectKey) return { error: badRequest('A Jira project key is required, for example "PAY".') };
    if (!PROJECT_KEY.test(projectKey)) return { error: badRequest('That project key does not look valid.') };
    const rawVersion = payload.versionId == null ? '' : String(payload.versionId).trim();
    if (rawVersion && !VERSION_ID.test(rawVersion)) return { error: badRequest('A version id is a number, as shown in Jira.') };
    let version = rawVersion ? { id: rawVersion, name: String(payload.versionName || `version ${rawVersion}`) } : null;
    if (version) version = await withVersionDates(gateway, projectKey, version);
    try {
      return { snapshot: await gateway.buildSnapshot({ projectKey, version }), projectKey, version };
    } catch (err) {
      return { error: { ok: false, error: { code: String(err?.status || err?.name || 'jira'), message: err?.message || 'Jira request failed.' } } };
    }
  }

  return {
    /**
     * Tool: check_release_readiness
     * Returns the verdict, the score, one line per check, the first fixes and
     * the attestation hash so an agent can cite exactly what it read.
     */
    async checkReleaseReadiness(payload = {}) {
      const invalid = validate('check-release-readiness', payload);
      if (invalid) return invalid;
      const { snapshot, error } = await snapshotFor(payload);
      if (error) return error;
      const result = evaluate(snapshot);
      return fit({
        ok: true,
        project: result.project,
        version: result.version ? { id: String(result.version.id ?? ''), name: result.version.name } : null,
        generatedAt: result.generatedAt,
        verdict: verdictLabel(result.verdict),
        score: result.score,
        headline: result.headline,
        partial: result.completeness.partial,
        checks: result.checks.map((c) => ({
          id: c.id,
          status: statusLabel(c.status),
          finding: c.headline,
          receipts: (c.items || []).slice(0, 3).map((i) => i.key),
        })),
        fixFirst: result.fixFirst.slice(0, 3).map((f) => ({
          issue: f.key,
          reason: f.reason,
          next: f.action,
        })),
        attestation: result.attestation,
        brief: toMarkdownBrief(result),
      });
    },

    /**
     * Tool: list_release_blockers
     * Only what stands in the way, with the issue keys to open.
     */
    async listReleaseBlockers(payload = {}) {
      const invalid = validate('list-release-blockers', payload);
      if (invalid) return invalid;
      const { snapshot, error } = await snapshotFor(payload);
      if (error) return error;
      const result = evaluate(snapshot, { projection: false });
      const blocking = result.checks.filter((c) => c.status === 'fail' || c.status === 'warn');
      return fit({
        ok: true,
        project: result.project,
        version: result.version ? { id: String(result.version.id ?? ''), name: result.version.name } : null,
        verdict: verdictLabel(result.verdict),
        score: result.score,
        partial: result.completeness.partial,
        blockers: blocking.map((c) => ({
          check: c.id,
          severity: c.status,
          finding: c.headline,
          issues: (c.items || []).map((i) => ({
            key: i.key,
            summary: i.summary,
            reason: i.reason,
            external: Boolean(i.external),
            url: i.url,
          })),
        })),
        attestation: { inputHash: result.attestation.inputHash, engine: result.attestation.engine },
      });
    },

    /**
     * Tool: explain_readiness_check
     * How a given check is measured, so an agent can quote the rule instead of
     * inventing one.
     */
    async explainReadinessCheck(payload = {}) {
      const invalid = validate('explain-readiness-check', payload);
      if (invalid) return invalid;
      const wanted = String(payload.checkId || '').trim().toLowerCase();
      const catalogue = evaluate(
        {
          generatedAt: new Date(0).toISOString(),
          project: { key: 'DEMO', name: 'Catalogue' },
          version: null,
          issues: [],
        },
        { projection: false }
      ).checks.map((c) => ({
        id: c.id,
        title: c.title,
        question: c.question,
        weight: c.weight,
        required: Boolean(c.required),
        heuristic: Boolean(c.heuristic),
        how: c.how,
      }));
      if (wanted) {
        const match = catalogue.find((c) => c.id === wanted);
        if (!match) {
          return {
            ok: false,
            error: { code: 'unknown-check', message: `No check with id "${wanted}".`, available: catalogue.map((c) => c.id) },
          };
        }
        return { ok: true, check: match };
      }
      return { ok: true, checks: catalogue };
    },
  };
}

/**
 * Check arguments against the published schema. Unknown keys are rejected:
 * an agent that sends `project` instead of `projectKey` should be told, not
 * quietly answered about something else.
 * @returns {null|{ok:false, error:{code:string,message:string,allowed?:string[]}}}
 */
export function validate(toolName, payload) {
  const spec = toolByName(toolName);
  if (!spec) return badRequest(`Unknown tool "${toolName}".`);
  const args = payload && typeof payload === 'object' ? payload : {};
  const allowed = Object.keys(spec.inputSchema.properties);
  const unknown = Object.keys(args).filter((k) => !allowed.includes(k) && args[k] !== undefined);
  if (unknown.length) {
    return {
      ok: false,
      error: {
        code: 'unexpected-argument',
        message: `${toolName} does not take ${unknown.map((k) => `"${k}"`).join(', ')}.`,
        allowed,
      },
    };
  }
  for (const key of spec.inputSchema.required || []) {
    if (args[key] === undefined || args[key] === null || String(args[key]).trim() === '') {
      return badRequest(`"${key}" is required for ${toolName}.`);
    }
  }
  for (const [key, rule] of Object.entries(spec.inputSchema.properties)) {
    const value = args[key];
    if (value === undefined || value === null) continue;
    if (rule.type === 'string' && typeof value !== 'string') {
      return badRequest(`"${key}" must be a string.`);
    }
    if (rule.pattern && !new RegExp(rule.pattern).test(String(value))) {
      return badRequest(`"${key}" does not match ${rule.pattern}.`);
    }
    if (rule.maxLength && String(value).length > rule.maxLength) {
      return badRequest(`"${key}" is longer than ${rule.maxLength} characters.`);
    }
  }
  return null;
}

/**
 * Keep an answer inside the action payload ceiling. The brief is the bulky
 * part and the least useful to an agent that already has the structured
 * fields, so it goes first; the receipts are next. The answer says it was
 * trimmed rather than pretending it was complete.
 */
function fit(answer) {
  const size = (value) => Buffer.byteLength(JSON.stringify(value), 'utf8');
  if (size(answer) <= TOOL_RESULT_LIMIT) return answer;

  let trimmed = { ...answer, trimmed: true, trimReason: 'result exceeded the 5 MB action payload limit' };
  if (typeof trimmed.brief === 'string') {
    trimmed.brief = `${trimmed.brief.slice(0, 2000)}\n… (brief trimmed to fit the payload limit)`;
  }
  if (size(trimmed) <= TOOL_RESULT_LIMIT) return trimmed;

  if (Array.isArray(trimmed.checks)) {
    trimmed.checks = trimmed.checks.map((c) => ({ ...c, receipts: (c.receipts || []).slice(0, 1) }));
  }
  if (Array.isArray(trimmed.blockers)) {
    trimmed.blockers = trimmed.blockers.map((b) => ({ ...b, issues: (b.issues || []).slice(0, 20) }));
  }
  if (size(trimmed) <= TOOL_RESULT_LIMIT) return trimmed;

  delete trimmed.brief;
  return trimmed;
}

function badRequest(message) {
  return { ok: false, error: { code: 'bad-request', message } };
}

/**
 * A tool call carries a version id at most. The dates decide the scope and
 * due-date checks, so they are read from Jira when the gateway can: without
 * them the same release would score higher for an agent than for the page.
 * A lookup failure is not fatal; the answer says which checks were skipped.
 */
async function withVersionDates(gateway, projectKey, version) {
  if (typeof gateway.resolveVersion !== 'function') return version;
  try {
    const resolved = await gateway.resolveVersion(projectKey, version.id);
    if (!resolved) return version;
    return {
      ...version,
      name: resolved.name || version.name,
      startDate: resolved.startDate ?? null,
      releaseDate: resolved.releaseDate ?? null,
    };
  } catch {
    return version;
  }
}

export { TOOL_SPECS };
