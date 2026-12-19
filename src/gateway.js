import { normalizeIssue } from './core/normalize.js';

const MAX_ISSUES = 300;
const MAX_DEV_STATUS_ISSUES = 20;
const PREFERRED_POINTS_FIELDS = ['story points', 'story point estimate', 'story point', '스토리 포인트', '스토리포인트'];
const TIME_TRACKING_NAME = /original\s*estimate|remaining\s*estimate|time\s*spent|time\s*tracking|예상\s*시간|잔여\s*시간|작업\s*시간/i;
const TIME_TRACKING_SCHEMA = /tim(e)?tracking|originalestimate|remainingestimate|timespent/i;

/**
 * Thin Jira Cloud gateway. Every method takes plain data and returns plain
 * data, so the readiness engine can be tested without a Jira site.
 *
 * @param {{request: (path:string, init?:Object)=>Promise<Response>, route?: Function, now?: () => (Date|string|number)}} options
 *   `now` is the clock a snapshot's `generatedAt` is stamped from and defaults
 *   to the wall clock. A replay of recorded Jira bodies, or a test comparing
 *   against the sample workspace, injects a fixed clock: the "work is moving"
 *   check counts idle days from `generatedAt`, so the same recorded bodies
 *   would otherwise age into a different finding as the calendar moves on.
 */
export function createJiraGateway({ request, route = defaultRoute, now = () => new Date() }) {
  if (typeof request !== 'function') throw new Error('createJiraGateway needs a request function');
  if (typeof route !== 'function') throw new Error('createJiraGateway needs a route tag');
  if (typeof now !== 'function') throw new Error('createJiraGateway needs now to be a function returning the read time');
  let pointsFieldCache;

  async function getJson(path) {
    const res = await request(path, { headers: { Accept: 'application/json' } });
    if (!res) throw new JiraError('empty-response', path, 0, 'Jira returned no response');
    if (!res.ok) {
      let payload = null;
      try {
        payload = await res.json();
      } catch {
        /* the body is not always JSON */
      }
      throw new JiraError(payload?.errorMessages?.[0] || res.statusText || 'Jira request failed', path, res.status, payload);
    }
    return res.json();
  }

  async function postJson(path, body) {
    const res = await request(path, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res) throw new JiraError('empty-response', path, 0, 'Jira returned no response');
    if (!res.ok) {
      let payload = null;
      try {
        payload = await res.json();
      } catch {
        /* ignore */
      }
      throw new JiraError(payload?.errorMessages?.[0] || res.statusText || 'Jira request failed', path, res.status, payload);
    }
    return res.json();
  }

  async function listProjects() {
    const projects = [];
    let startAt = 0;
    for (let page = 0; page < 10; page += 1) {
      const data = await getJson(route`/rest/api/3/project/search?startAt=${startAt}&maxResults=50&orderBy=name&action=browse`);
      for (const p of data.values || []) {
        projects.push({ key: p.key, name: p.name, avatar: p.avatarUrls?.['24x24'] || null });
      }
      if (data.isLast || !data.values?.length) break;
      startAt += data.values.length;
    }
    return projects.sort((a, b) => a.name.localeCompare(b.name));
  }

  async function listVersions(projectKey) {
    const data = await getJson(route`/rest/api/3/project/${projectKey}/versions`);
    return (Array.isArray(data) ? data : [])
      .filter((v) => !v.released && !v.archived)
      .map((v) => ({
        id: String(v.id),
        name: v.name,
        startDate: v.startDate || null,
        releaseDate: v.releaseDate || null,
        released: Boolean(v.released),
      }))
      .sort((a, b) => String(a.releaseDate || '9999').localeCompare(String(b.releaseDate || '9999')));
  }

  async function storyPointsField() {
    const found = await storyPointsFieldEntry();
    return found ? found.id : null;
  }

  /**
   * The story-points field is discovered by name, never by position. Jira sites
   * differ, and an "Original estimate" field also has a numeric schema; using
   * it would silently turn hours into points, so time tracking is excluded
   * before any name match is trusted.
   */
  async function storyPointsFieldEntry() {
    if (pointsFieldCache !== undefined) return pointsFieldCache;
    const fields = await getJson(route`/rest/api/3/field`);
    const numeric = (Array.isArray(fields) ? fields : []).filter(
      (f) => f.schema?.type === 'number' && !isTimeTracking(f)
    );
    const exact = numeric.find((f) => PREFERRED_POINTS_FIELDS.includes(String(f.name || '').trim().toLowerCase()));
    const loose = numeric.find((f) => /(story\s*point|포인트)/i.test(String(f.name || '')));
    const entry = exact || loose || null;
    pointsFieldCache = entry ? { id: entry.id, name: entry.name, exact: Boolean(exact) } : null;
    return pointsFieldCache;
  }

  function isTimeTracking(field) {
    if (TIME_TRACKING_NAME.test(String(field.name || ''))) return true;
    return TIME_TRACKING_SCHEMA.test(String(field.schema?.custom || ''));
  }

  async function searchIssues(jql, fields) {
    const issues = [];
    let nextPageToken;
    let truncated = false;
    for (let page = 0; page < 10; page += 1) {
      const body = { jql, fields, maxResults: 100 };
      if (nextPageToken) body.nextPageToken = nextPageToken;
      const data = await postJson(route`/rest/api/3/search/jql`, body);
      for (const issue of data.issues || []) {
        issues.push(issue);
        if (issues.length >= MAX_ISSUES) {
          truncated = true;
          break;
        }
      }
      if (truncated || data.isLast || !data.nextPageToken) break;
      nextPageToken = data.nextPageToken;
    }
    return { issues, truncated };
  }

  async function devStatusFor(issueIds, eligible) {
    if (!issueIds.length) return { available: false, checked: 0, eligible: eligible || 0, reason: 'no-in-flight-work', byIssue: {} };
    const byIssue = {};
    let ok = 0;
    let lastError = null;
    const queue = [...issueIds];
    const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (queue.length) {
        const id = queue.shift();
        try {
          const data = await getJson(
            route`/rest/dev-status/latest/issue/detail?issueId=${id}&applicationType=bitbucket&dataType=pullrequest`
          );
          ok += 1;
          const prs = [];
          for (const detail of data.detail || []) {
            for (const pr of detail.pullRequests || []) {
              prs.push({
                id: String(pr.id || ''),
                title: pr.name || pr.title || 'Pull request',
                status: pr.status || 'UNKNOWN',
                url: pr.url || '',
              });
            }
          }
          byIssue[id] = prs;
        } catch (err) {
          lastError = err;
        }
      }
    });
    await Promise.all(workers);
    return {
      available: ok > 0,
      checked: ok,
      eligible: typeof eligible === 'number' ? eligible : issueIds.length,
      reason: ok > 0 ? null : explainDevStatusFailure(lastError),
      byIssue,
    };
  }

  /**
   * Look up one version's dates.
   *
   * An agent knows the project key and maybe a version id, not the release
   * date. Without it two checks (scope, due dates) have nothing to compare
   * against and are skipped, so the same release would score higher for an
   * agent than for the person looking at the page. The tool reads the dates
   * from Jira instead of asking the agent for them.
   * @param {string} projectKey
   * @param {string} versionId
   * @returns {Promise<{id:string,name:string,startDate:string|null,releaseDate:string|null}|null>}
   */
  async function resolveVersion(projectKey, versionId) {
    if (!versionId) return null;
    const data = await getJson(route`/rest/api/3/project/${projectKey}/versions`);
    const found = (Array.isArray(data) ? data : []).find((v) => String(v.id) === String(versionId));
    if (!found) return null;
    return {
      id: String(found.id),
      name: found.name,
      startDate: found.startDate || null,
      releaseDate: found.releaseDate || null,
      released: Boolean(found.released),
    };
  }

  /**
   * @param {{projectKey:string, version?:{id:string,name:string,startDate?:string|null}|null}} params
   * @returns {Promise<Object>} snapshot for evaluate()
   */
  async function buildSnapshot({ projectKey, version = null }) {
    const pointsEntry = await storyPointsFieldEntry();
    const fieldId = pointsEntry ? pointsEntry.id : null;
    const fields = [
      'summary',
      'status',
      'assignee',
      'priority',
      'issuetype',
      'created',
      'updated',
      'duedate',
      'labels',
      'parent',
      'issuelinks',
      'subtasks',
      'description',
    ];
    if (fieldId) fields.push(fieldId);

    const jql = version
      ? `project = "${projectKey}" AND fixVersion = ${version.id} ORDER BY key ASC`
      : `project = "${projectKey}" AND resolution = Unresolved ORDER BY key ASC`;

    const { issues: rawIssues, truncated } = await searchIssues(jql, fields);
    const issues = rawIssues.map((raw) => normalizeIssue(raw, fieldId));

    const inFlight = issues.filter((i) => i.statusCategory === 'indeterminate');
    const inFlightIds = inFlight.slice(0, MAX_DEV_STATUS_ISSUES).map((i) => i.id);
    const dev = await devStatusFor(inFlightIds, inFlight.length);
    for (const issue of issues) {
      if (dev.byIssue[issue.id]) issue.prs = dev.byIssue[issue.id];
    }

    const project = await getJson(route`/rest/api/3/project/${projectKey}`);
    return {
      generatedAt: new Date(now()).toISOString(),
      project: { key: project.key, name: project.name },
      version: version || null,
      issues,
      integrations: {
        devStatus: { available: dev.available, checked: dev.checked, eligible: dev.eligible, reason: dev.reason },
        fields: { points: pointsEntry ? { name: pointsEntry.name, exact: pointsEntry.exact } : null },
      },
      completeness: { issuesCap: MAX_ISSUES, truncated },
      truncated,
      notes: truncated ? `Only the first ${MAX_ISSUES} issues were read.` : null,
    };
  }

  return { listProjects, listVersions, resolveVersion, buildSnapshot, storyPointsField, storyPointsFieldEntry };
}

/**
 * Minimal stand-in for Forge's route tag, used by tests and by any caller that
 * does not pass one. Forge's real route object also protects path traversal;
 * production always injects the real tag from @forge/api.
 */
/**
 * The development panel endpoint (`/rest/dev-status/...`) is not part of the
 * published Jira REST API, and Atlassian's answers say it is not exposed to
 * Forge apps: it needs an internal scope an app cannot be granted. So the read
 * is a best-effort probe, and its failure has a specific meaning that belongs in
 * the result rather than in a log line: "this site does not give apps
 * development information", not "there are no pull requests".
 * @param {any} err
 * @returns {string}
 */
function explainDevStatusFailure(err) {
  const status = Number(err?.status || 0);
  const message = String(err?.message || '');
  if (status === 401 || status === 403 || /scope does not match|unauthor/i.test(message)) {
    return 'development-information-not-available-to-apps';
  }
  if (status === 404) return 'development-panel-endpoint-missing';
  if (/timeout|ETIMEDOUT|aborted/i.test(message)) return 'development-panel-timeout';
  return 'development-panel-unavailable';
}

export function defaultRoute(strings, ...values) {
  const text = strings.reduce(
    (acc, part, i) => acc + part + (i < values.length ? encodeURIComponent(String(values[i])) : ''),
    ''
  );
  return { value_: text, toString: () => text };
}

export function routeValue(path) {
  if (typeof path === 'string') return path;
  if (path && typeof path.value_ === 'string') return path.value_;
  return String(path);
}

export class JiraError extends Error {
  constructor(message, path, status, payload) {
    super(message);
    this.name = 'JiraError';
    this.path = path;
    this.status = status;
    this.payload = payload;
  }
}
