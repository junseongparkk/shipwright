/**
 * Shipwright readiness engine.
 *
 * Pure, deterministic functions: the same Jira snapshot always produces the
 * same verdict. No model, no network, no hidden state. Every finding names
 * the issue it came from, and the result carries a hash of exactly the inputs
 * that produced it.
 */

import { canonical } from './canonical.js';
import { sha256Hex } from './sha256.js';
import { unknownLinkTypes } from './normalize.js';

const DAY = 24 * 60 * 60 * 1000;

export const ENGINE_VERSION = '2.2.1';
export const RULESET = 'shipwright-readiness/2026.12';
export const ISSUE_CAP = 300;

export const BLOCKER_LABELS = ['blocker', 'release-blocker', 'releaseblocker', 'showstopper', 'release blocker'];
export const BLOCKER_PRIORITIES = ['blocker', 'highest', '즉시', '차단'];

/**
 * @typedef {Object} Issue
 * @property {string} key
 * @property {string} summary
 * @property {string} status
 * @property {'new'|'indeterminate'|'done'|'undefined'} statusCategory
 * @property {string|null} assignee
 * @property {string|null} priority
 * @property {string} type
 * @property {string} created
 * @property {string} updated
 * @property {string|null} dueDate
 * @property {string[]} labels
 * @property {number|null} points
 * @property {string|null} parentKey
 * @property {Array} links
 * @property {Array} subtasks
 * @property {string} descriptionText
 * @property {boolean} hasAcceptanceCriteria
 * @property {{id:string,title:string,status:string,url:string}[]} [prs]
 */

/**
 * @param {Object} snapshot
 * @param {string} snapshot.generatedAt
 * @param {{key:string,name:string}} snapshot.project
 * @param {{id:string,name:string,startDate:string|null,releaseDate:string|null}|null} snapshot.version
 * @param {Issue[]} snapshot.issues
 * @param {{devStatus?:{available:boolean,checked:number,eligible?:number,reason?:string}}} [snapshot.integrations]
 * @param {{issuesCap?:number,truncated?:boolean}} [snapshot.completeness]
 * @param {{projection?:boolean}} [options]
 * @returns {Object}
 */
export function evaluate(snapshot, options = {}) {
  const now = new Date(snapshot.generatedAt || Date.now());
  const issues = Array.isArray(snapshot.issues) ? snapshot.issues : [];
  const open = issues.filter((i) => i.statusCategory !== 'done');
  const inFlight = issues.filter((i) => i.statusCategory === 'indeterminate');
  const started = snapshot.version?.startDate ? validDate(snapshot.version.startDate) : null;
  const completeness = buildCompleteness(snapshot, issues);

  const checks = [];
  checks.push(checkBlockers(open));
  checks.push(checkDependencies(open));
  checks.push(checkOwners(inFlight));
  // The movement check is counted in calendar days from the read day (asOf),
  // not from the exact read time: the attestation pins the day, so the hash
  // must still determine this check's status. See attestationPayload.
  checks.push(checkStaleness(inFlight, utcDayIndex(snapshot.generatedAt || now.toISOString())));
  checks.push(checkAcceptance(open));
  checks.push(checkEstimates(open));
  checks.push(checkLateScope(issues, started));
  checks.push(checkDueSweep(open, snapshot.version, now));
  checks.push(checkSubtasks(open));
  checks.push(checkPullRequests(open, snapshot.integrations?.devStatus, completeness));

  const scored = checks.filter((c) => c.status !== 'skipped');
  const weightTotal = scored.reduce((sum, c) => sum + c.weight, 0);
  const earned = scored.reduce((sum, c) => {
    if (c.status === 'pass') return sum + c.weight;
    if (c.status === 'warn') return sum + c.weight * 0.5;
    return sum;
  }, 0);
  const score = weightTotal === 0 ? 0 : Math.round((earned / weightTotal) * 100);

  const requiredFailed = checks.filter((c) => c.required && c.status === 'fail');
  let verdict;
  if (issues.length === 0) verdict = 'empty';
  else if (requiredFailed.length > 0) verdict = 'blocked';
  else if (score >= 90) verdict = 'ready';
  else if (score >= 70) verdict = 'almost';
  else verdict = 'not-yet';

  // A green light on a partial read is the one thing a release gate must never
  // do: when the scan hit the issue cap or the development panel could not be
  // read for every in-flight issue, the best possible verdict is "almost".
  const cappedFromPartial = completeness.partial && verdict === 'ready';
  if (cappedFromPartial) verdict = 'almost';

  const totals = summarize(issues);
  const fixFirst = buildFixFirst(checks);
  const release = releaseInfo(snapshot.version, now);

  const result = {
    engine: ENGINE_VERSION,
    generatedAt: now.toISOString(),
    project: snapshot.project,
    version: snapshot.version,
    release,
    verdict,
    score,
    headline: verdictHeadline(verdict, checks, totals, completeness, cappedFromPartial),
    checks,
    totals,
    fixFirst,
    completeness,
    provenance: {
      issuesScanned: issues.length,
      openIssues: open.length,
      inFlight: inFlight.length,
      checksRun: scored.length,
      checksSkipped: checks.length - scored.length,
      devStatus: snapshot.integrations?.devStatus ?? { available: false, checked: 0, reason: 'not-connected' },
      pointsField: snapshot.integrations?.fields?.points ?? null,
      scope: snapshot.version ? `fixVersion = ${snapshot.version.name}` : 'all unresolved work',
      unknownLinkTypes: completeness.unknownLinkTypes,
    },
  };

  result.attestation = attest(snapshot, result);
  result.projection = options.projection === false ? [] : project(snapshot, result);
  return result;
}

function buildCompleteness(snapshot, issues) {
  const truncated = Boolean(snapshot.completeness?.truncated ?? snapshot.truncated);
  const cap = snapshot.completeness?.issuesCap ?? ISSUE_CAP;
  const dev = snapshot.integrations?.devStatus || {};
  const eligible = typeof dev.eligible === 'number' ? dev.eligible : null;
  const checked = typeof dev.checked === 'number' ? dev.checked : 0;
  const devPartial = Boolean(dev.available) && eligible !== null && checked < eligible;
  const unknown = unknownLinkTypes(issues);
  const reasons = [];
  if (truncated) reasons.push(`Only the first ${cap} issues were read.`);
  if (devPartial) reasons.push(`Development panel read for ${checked} of ${eligible} in-flight issues.`);
  return {
    issuesScanned: issues.length,
    issuesCap: cap,
    truncated,
    devStatus: {
      available: Boolean(dev.available),
      checked,
      eligible,
      partial: devPartial,
    },
    unknownLinkTypes: unknown,
    partial: truncated || devPartial,
    reasons,
  };
}

/**
 * The hash names exactly the inputs the verdict came from: the scope, the day
 * that decided "stale", and every normalized field of every issue.
 *
 * It deliberately leaves out the exact read time. A release gate is compared
 * between two people who read the same release minutes or hours apart, and a
 * hash that changed every second could not do that. The one time-dependent
 * check (work is moving, measured in days) is pinned to the date, so the same
 * release on the same day hashes identically and still reproduces its verdict.
 */
function attest(snapshot, result) {
  const payload = attestationPayload(snapshot, result.generatedAt);
  return {
    engine: ENGINE_VERSION,
    ruleset: RULESET,
    inputHash: sha256Hex(canonical(payload)),
    issueCount: payload.issues.length,
  };
}

/**
 * The exact object that is hashed, exported so a verifier in another language
 * can rebuild the canonical string and compare digests.
 *
 * v2.2.0 closes three holes where the verdict could change while the hash did
 * not: the version start date (scope check), the development panel's eligible
 * count (partial-read cap) and the time of day (movement check, now counted in
 * calendar days from asOf). Every field a check reads is in this object.
 * @param {object} snapshot
 * @param {string} generatedAt read time; only its calendar date enters the hash
 */
export function attestationPayload(snapshot, generatedAt) {
  const devStatus = snapshot.integrations?.devStatus || {};
  const readAt = String(generatedAt || snapshot.generatedAt || '');
  return {
    engine: ENGINE_VERSION,
    ruleset: RULESET,
    asOf: readAt.slice(0, 10),
    project: snapshot.project?.key ?? null,
    version: snapshot.version
      ? {
          id: String(snapshot.version.id ?? ''),
          name: snapshot.version.name,
          startDate: snapshot.version.startDate ?? null,
          releaseDate: snapshot.version.releaseDate ?? null,
        }
      : null,
    issues: (snapshot.issues || []).map((i) => ({
      key: i.key,
      summary: i.summary,
      statusCategory: i.statusCategory,
      status: i.status,
      assignee: i.assignee,
      priority: i.priority,
      type: i.type,
      created: i.created,
      updated: i.updated,
      dueDate: i.dueDate ?? null,
      points: i.points,
      labels: i.labels,
      hasAcceptanceCriteria: Boolean(i.hasAcceptanceCriteria),
      links: (i.links || []).map((l) => ({ key: l.key, blockedBy: Boolean(l.blockedBy), statusCategory: l.statusCategory })),
      subtasks: (i.subtasks || []).map((s) => ({ key: s.key, statusCategory: s.statusCategory })),
      prs: (i.prs || []).map((p) => ({ id: p.id, status: p.status })),
    })),
    integrations: {
      devStatus: {
        available: Boolean(devStatus.available),
        checked: typeof devStatus.checked === 'number' ? devStatus.checked : 0,
        eligible: typeof devStatus.eligible === 'number' ? devStatus.eligible : null,
      },
    },
    completeness: {
      issuesCap: snapshot.completeness?.issuesCap ?? ISSUE_CAP,
      truncated: Boolean(snapshot.completeness?.truncated ?? snapshot.truncated),
      checked: typeof devStatus.checked === 'number' ? devStatus.checked : 0,
    },
  };
}

/**
 * Calendar day index (days since the epoch) of the UTC date of an ISO timestamp.
 * Two reads on the same UTC day share it; the movement check and the hash both
 * depend on this number, never on the time of day.
 * @param {string|Date|null} value
 * @returns {number|null}
 */
export function utcDayIndex(value) {
  const d = value instanceof Date ? value : validDate(value);
  if (!d || Number.isNaN(d.getTime())) return null;
  return Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / DAY);
}

/**
 * Calendar-day index of a Jira date value: the date written in the string
 * ("2026-12-19" or "2026-12-19T00:00:00.000+0900") is the day it names, in the
 * calendar the team reads. Version start/release dates and due dates are
 * calendar dates, so a due date on the release day is not "after" the
 * release, and the day count is the difference between the two written dates,
 * never a rounded instant. (v2.2.1: due dates were counted from the release
 * timestamp with Math.ceil, which reported 22 days for 2026-12-19 -> 2027-01-09.)
 * @param {string|Date|null} value
 * @returns {number|null}
 */
export function calendarDayIndex(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? ''));
  if (m) return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY);
  return utcDayIndex(value);
}

function releaseInfo(version, now) {
  if (!version?.releaseDate) return null;
  const date = validDate(version.releaseDate);
  if (!date) return null;
  return {
    date: version.releaseDate,
    daysLeft: Math.ceil((date.getTime() - now.getTime()) / DAY),
  };
}

function summarize(issues) {
  const by = (fn) => issues.filter(fn);
  const pointsOf = (list) => list.reduce((s, i) => s + (typeof i.points === 'number' ? i.points : 0), 0);
  const done = by((i) => i.statusCategory === 'done');
  const inFlight = by((i) => i.statusCategory === 'indeterminate');
  const todo = by((i) => i.statusCategory === 'new');
  return {
    issues: issues.length,
    done: done.length,
    inFlight: inFlight.length,
    todo: todo.length,
    pointsTotal: pointsOf(issues),
    pointsDone: pointsOf(done),
    pointsInFlight: pointsOf(inFlight),
    pointsUnestimated: by((i) => i.statusCategory !== 'done' && i.points == null).length,
    owners: new Set(issues.map((i) => i.assignee).filter(Boolean)).size,
  };
}

function verdictHeadline(verdict, checks, totals, completeness, cappedFromPartial) {
  const blockers = checks.find((c) => c.id === 'blockers');
  const deps = checks.find((c) => c.id === 'dependencies');
  if (verdict === 'empty') return 'No work in scope yet — choose a project and version.';
  if (verdict === 'blocked') {
    const parts = [];
    if (blockers?.status === 'fail') parts.push(`${blockers.count} open blocker${blockers.count === 1 ? '' : 's'}`);
    if (deps?.status === 'fail') parts.push(`${deps.count} unresolved dependenc${deps.count === 1 ? 'y' : 'ies'}`);
    return `${parts.join(' and ')} stand between this release and a green light.`;
  }
  if (cappedFromPartial) {
    const reason = completeness.truncated
      ? `the scan stopped at the ${completeness.issuesCap}-issue cap`
      : `pull request status covers ${completeness.devStatus.checked} of ${completeness.devStatus.eligible} in-flight issues`;
    return `Every scored check passes, but the read is partial (${reason}), so the highest verdict is Almost ready.`;
  }
  if (verdict === 'ready') return `All required checks pass across ${totals.issues} issues. Ship it.`;
  if (verdict === 'almost') return 'Close — a few warnings worth clearing before you tag the release.';
  return 'Not yet — several checks need attention before this ships.';
}

function daysBetween(a, b) {
  return (b.getTime() - a.getTime()) / DAY;
}

function validDate(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function projectKeyOf(issueKey) {
  const idx = String(issueKey || '').indexOf('-');
  return idx > 0 ? String(issueKey).slice(0, idx) : '';
}

/**
 * `normalizeLinks` sets `blockedBy` explicitly. Snapshots written before that
 * field existed (and hand-built fixtures) still carry the label, so the label
 * is the fallback, never the absence of a field, which would read as "clear".
 */
function isBlockedByLink(link) {
  if (typeof link?.blockedBy === 'boolean') return link.blockedBy;
  const label = String(link?.type || '');
  if (/blocked\s*by|차단\s*됨/i.test(label)) return true;
  return /block/i.test(String(link?.typeName || '')) && link?.direction !== 'outward';
}

/* ------------------------------------------------------------------ */
/* Individual checks                                                   */
/* ------------------------------------------------------------------ */

function checkBlockers(open) {
  const items = open
    .filter((i) => isBlocker(i))
    .map((i) => ({
      key: i.key,
      summary: i.summary,
      status: i.status,
      assignee: i.assignee,
      reason: blockerReason(i),
      url: `/browse/${i.key}`,
    }));
  return {
    id: 'blockers',
    title: 'Blockers cleared',
    question: 'Is anything marked as a release blocker still open?',
    weight: 25,
    required: true,
    status: items.length ? 'fail' : 'pass',
    count: items.length,
    headline: items.length ? `${items.length} blocker${items.length === 1 ? '' : 's'} still open` : 'No open blockers',
    detail: items.length
      ? 'These issues are flagged as blockers by priority or label and are not done.'
      : 'Nothing in scope carries a blocker priority or blocker label.',
    items: items.slice(0, 8),
    action: 'Resolve, downgrade, or move the blocker out of this release.',
    how: 'Priority Blocker/Highest, or a label containing "blocker", on an issue that is not done.',
  };
}

function isSubtaskType(type) {
  const value = String(type || '').toLowerCase();
  return value === 'subtask' || value.includes('sub-task') || value.includes('subtask') || value.includes('하위');
}

function blockerReason(issue) {
  const bits = [];
  if (BLOCKER_PRIORITIES.includes(String(issue.priority || '').toLowerCase())) bits.push(`priority ${issue.priority}`);
  const labels = (issue.labels || []).filter((l) => BLOCKER_LABELS.includes(String(l).toLowerCase()));
  if (labels.length) bits.push(`label ${labels.join(', ')}`);
  return bits.join(' · ') || 'flagged';
}

function checkDependencies(open) {
  const items = [];
  for (const issue of open) {
    for (const link of issue.links || []) {
      if (!isBlockedByLink(link)) continue;
      if (link.statusCategory === 'done') continue;
      const external = projectKeyOf(link.key) !== projectKeyOf(issue.key) && projectKeyOf(link.key) !== '';
      items.push({
        key: issue.key,
        summary: issue.summary,
        status: issue.status,
        assignee: issue.assignee,
        reason: `blocked by ${link.key} (${link.status || 'unknown'})${external ? ' · another project' : ''}`,
        url: `/browse/${issue.key}`,
        relatedKey: link.key,
        external,
      });
    }
  }
  const external = items.filter((i) => i.external).length;
  const others = items.length - external;
  const parts = [];
  if (others) parts.push(`${others} inside this project`);
  if (external) parts.push(`${external} from another project`);
  return {
    id: 'dependencies',
    title: 'Dependencies unblocked',
    question: 'Is any work still waiting on an unresolved issue?',
    weight: 15,
    required: true,
    status: items.length ? 'fail' : 'pass',
    count: items.length,
    headline: items.length ? `${items.length} blocked link${items.length === 1 ? '' : 's'} still open` : 'No unresolved dependencies',
    detail: items.length
      ? `These issues have a "blocked by" link to work that is not done (${parts.join(', ')}). Cross-project links are the ones a single board never shows.`
      : 'Every "blocked by" link in scope points at completed work.',
    items: items.slice(0, 8),
    externalCount: external,
    action: 'Finish the upstream issue or remove the dependency link with a reason.',
    how: 'Issue links whose relationship is "is blocked by" (English or Korean Jira labels) where the linked issue is not in a done status.',
  };
}

function checkOwners(inFlight) {
  const items = inFlight
    .filter((i) => !i.assignee)
    .map((i) => ({
      key: i.key,
      summary: i.summary,
      status: i.status,
      assignee: null,
      reason: 'in progress with no assignee',
      url: `/browse/${i.key}`,
    }));
  return {
    id: 'owners',
    title: 'Work has an owner',
    question: 'Is in-flight work assigned to a person?',
    weight: 15,
    required: false,
    status: !items.length ? 'pass' : items.length > 2 ? 'fail' : 'warn',
    count: items.length,
    headline: items.length ? `${items.length} in-flight issue${items.length === 1 ? '' : 's'} unassigned` : 'Every in-flight issue has an owner',
    detail: items.length
      ? 'Unassigned work that has already started is the most common source of release-day surprises.'
      : 'All issues currently in progress have an assignee.',
    items: items.slice(0, 8),
    action: 'Assign an owner or move the issue back to To Do.',
    how: 'Status category "In Progress" with an empty assignee field.',
  };
}

function checkStaleness(inFlight, asOfDay) {
  const stale = inFlight
    .map((i) => {
      const updatedDay = utcDayIndex(i.updated);
      return { issue: i, age: updatedDay === null || asOfDay === null ? 0 : asOfDay - updatedDay };
    })
    .filter((x) => x.age >= 14)
    .sort((a, b) => b.age - a.age);
  const items = stale.map(({ issue, age }) => ({
    key: issue.key,
    summary: issue.summary,
    status: issue.status,
    assignee: issue.assignee,
    reason: `no update for ${Math.floor(age)} days`,
    url: `/browse/${issue.key}`,
  }));
  const worst = stale.length ? Math.floor(stale[0].age) : 0;
  const status = !items.length ? 'pass' : worst >= 30 || items.length >= 5 ? 'fail' : 'warn';
  return {
    id: 'movement',
    title: 'Work is moving',
    question: 'Has in-flight work been touched in the last two weeks?',
    weight: 10,
    required: false,
    status,
    count: items.length,
    headline: items.length ? `${items.length} issue${items.length === 1 ? '' : 's'} idle for 14+ days` : 'Every in-flight issue moved recently',
    detail: items.length
      ? 'Idle in-flight work usually means an unrecorded decision, a hidden dependency, or work that is not really in progress.'
      : 'No in-progress issue has gone two weeks without an update.',
    items: items.slice(0, 8),
    action: 'Ask for a status note, re-scope, or move it out of the release.',
    how: 'In-progress issues whose "updated" date is 14 or more calendar days (UTC dates) before the read date.',
  };
}

function checkAcceptance(open) {
  const candidates = open.filter((i) => !isSubtaskType(i.type));
  const missing = candidates.filter((i) => !i.hasAcceptanceCriteria);
  const ratio = candidates.length ? missing.length / candidates.length : 0;
  const items = missing.map((i) => ({
    key: i.key,
    summary: i.summary,
    status: i.status,
    assignee: i.assignee,
    reason: 'no acceptance criteria found in the description',
    url: `/browse/${i.key}`,
  }));
  const status = !missing.length ? 'pass' : ratio > 0.5 ? 'fail' : ratio > 0.2 ? 'warn' : 'pass';
  return {
    id: 'acceptance',
    title: 'Acceptance criteria present',
    question: 'Does the work say what "done" means?',
    weight: 10,
    required: false,
    status,
    count: missing.length,
    headline: missing.length ? `${missing.length} of ${candidates.length} open issues have no acceptance criteria` : 'Every open issue states its acceptance criteria',
    detail: missing.length
      ? 'Without a written "done", reviewers and QA have to guess at release quality.'
      : 'Each open issue contains an acceptance-criteria section or a checklist.',
    items: items.slice(0, 8),
    action: 'Add a short "Acceptance criteria" block before this enters review.',
    how: 'Heuristic: looks for an acceptance-criteria heading/phrase, a Given/When/Then pattern, or a checklist in the description.',
    heuristic: true,
  };
}

function checkEstimates(open) {
  const candidates = open.filter((i) => !isSubtaskType(i.type));
  const missing = candidates.filter((i) => i.points == null);
  const ratio = candidates.length ? missing.length / candidates.length : 0;
  const items = missing.map((i) => ({
    key: i.key,
    summary: i.summary,
    status: i.status,
    assignee: i.assignee,
    reason: 'no story point estimate',
    url: `/browse/${i.key}`,
  }));
  const status = !missing.length ? 'pass' : ratio > 0.4 ? 'fail' : ratio > 0.15 ? 'warn' : 'pass';
  return {
    id: 'estimates',
    title: 'Estimates present',
    question: 'Do we know how big the remaining work is?',
    weight: 10,
    required: false,
    status,
    count: missing.length,
    headline: missing.length ? `${missing.length} open issue${missing.length === 1 ? '' : 's'} without an estimate` : 'Every open issue is estimated',
    detail: missing.length
      ? 'Unestimated work is invisible in burn-downs and in the release forecast.'
      : 'All open, non-subtask issues carry a story point estimate.',
    items: items.slice(0, 8),
    action: 'Add an estimate or split the issue until it can be estimated.',
    how: 'Open issues with an empty story-points field (the field is discovered by name at runtime, never guessed by position).',
  };
}

function checkLateScope(issues, startDate) {
  if (!startDate) {
    return {
      id: 'scope',
      title: 'Scope stayed inside the plan',
      question: 'Was work added after the version started?',
      weight: 10,
      required: false,
      status: 'skipped',
      count: 0,
      headline: 'No version start date to compare against',
      detail: 'Set a start date on the version to measure late scope.',
      items: [],
      action: 'Add a start date to the version, then run the check again.',
      how: 'Issues created after the version start date. With no start date the check is skipped, not guessed.',
    };
  }
  const late = issues.filter((i) => {
    const created = validDate(i.created);
    return created && created > startDate;
  });
  const ratio = issues.length ? late.length / issues.length : 0;
  const items = late.map((i) => ({
    key: i.key,
    summary: i.summary,
    status: i.status,
    assignee: i.assignee,
    reason: `created ${i.created ? String(i.created).slice(0, 10) : 'after start'}, after the version started`,
    url: `/browse/${i.key}`,
  }));
  const status = !late.length ? 'pass' : ratio > 0.35 ? 'fail' : ratio > 0.15 ? 'warn' : 'pass';
  return {
    id: 'scope',
    title: 'Scope stayed inside the plan',
    question: 'Was work added after the version started?',
    weight: 10,
    required: false,
    status,
    count: late.length,
    headline: late.length ? `${late.length} of ${issues.length} issues arrived after the start date` : 'No work was added after the start date',
    detail: late.length
      ? 'Late arrivals are not automatically wrong — but they should be a conscious trade, not a surprise.'
      : 'Every issue in scope existed when the version started.',
    items: items.slice(0, 8),
    action: 'Confirm the trade-off, or move late arrivals to the next version.',
    how: 'Issue creation date compared with the version start date (a lower bound: work moved between versions later is not counted).',
  };
}

/**
 * New in v2. A due date after the release date is a promise the team has
 * already broken, and Jira shows it on the issue only to someone who opens it.
 */
function checkDueSweep(open, version, now) {
  const releaseDay = version?.releaseDate ? calendarDayIndex(version.releaseDate) : null;
  if (releaseDay === null) {
    return {
      id: 'duesweep',
      title: 'Due dates fit the release',
      question: 'Is any work promised for after the release date?',
      weight: 5,
      required: false,
      status: 'skipped',
      count: 0,
      headline: 'No release date to compare against',
      detail: 'Give the version a release date to compare due dates against it.',
      items: [],
      action: 'Set a release date on the version, then run the check again.',
      how: 'Open issues whose due date is later than the version release date. Without a release date the check is skipped.',
    };
  }
  const releaseLabel = String(version.releaseDate).slice(0, 10);
  const lateWithDates = open
    .map((i) => ({ issue: i, day: i.dueDate ? calendarDayIndex(i.dueDate) : null }))
    .filter((x) => x.day !== null && x.day > releaseDay);
  const late = lateWithDates.map(({ issue: i, day }) => ({
    key: i.key,
    summary: i.summary,
    status: i.status,
    assignee: i.assignee,
    reason: `due ${String(i.dueDate).slice(0, 10)}, ${day - releaseDay} days after the ${releaseLabel} release`,
    url: `/browse/${i.key}`,
  }));
  const daysLate = lateWithDates.length
    ? Math.max(...lateWithDates.map(({ day }) => day - releaseDay))
    : 0;
  const status = !late.length ? 'pass' : late.length > 2 || daysLate > 14 ? 'fail' : 'warn';
  return {
    id: 'duesweep',
    title: 'Due dates fit the release',
    question: 'Is any work promised for after the release date?',
    weight: 5,
    required: false,
    status,
    count: late.length,
    headline: late.length ? `${late.length} open issue${late.length === 1 ? '' : 's'} due after the release` : 'Every due date lands on or before the release',
    detail: late.length
      ? 'These issues are owed to someone later than the release date: either the date is wrong or the scope is.'
      : 'No open issue has a due date past the version release date.',
    items: late.slice(0, 8),
    action: 'Move the due date, split the work, or take it out of this release.',
    how: 'Open issues whose due date is later than the version release date. Compared as calendar dates, so a release day due date passes.',
  };
}

function checkSubtasks(open) {
  const items = [];
  for (const issue of open) {
    for (const sub of issue.subtasks || []) {
      if (sub.statusCategory === 'done') continue;
      items.push({
        key: issue.key,
        summary: issue.summary,
        status: issue.status,
        assignee: issue.assignee,
        reason: `subtask ${sub.key} is ${sub.status || 'not done'}`,
        url: `/browse/${issue.key}`,
        relatedKey: sub.key,
      });
    }
  }
  const status = !items.length ? 'pass' : items.length > 3 ? 'fail' : 'warn';
  return {
    id: 'subtasks',
    title: 'Subtasks finished',
    question: 'Are any subtasks still open under work marked for release?',
    weight: 5,
    required: false,
    status,
    count: items.length,
    headline: items.length ? `${items.length} open subtask${items.length === 1 ? '' : 's'} under release work` : 'No open subtasks',
    detail: items.length
      ? 'A parent issue can look ready while its subtasks are still open.'
      : 'Every subtask under an open issue is complete.',
    items: items.slice(0, 8),
    action: 'Close or re-scope the remaining subtasks.',
    how: 'Subtasks whose status category is not done, under issues in scope.',
  };
}

function checkPullRequests(open, devStatus, completeness) {
  if (!devStatus || devStatus.available === false) {
    return {
      id: 'pullrequests',
      title: 'Pull requests merged',
      question: 'Is code for this release still sitting in review?',
      weight: 10,
      required: false,
      status: 'skipped',
      count: 0,
      headline: 'Development information not available',
      detail: devStatus?.reason === 'development-information-not-available-to-apps'
        ? 'This Jira site does not give apps development information, so pull request status cannot be read. Nothing is inferred from its absence — the check is skipped and left out of the score.'
        : 'Shipwright reads pull request status from Jira’s development panel when the site exposes it. Connect a code host, or read the check as skipped; it is never guessed.',
      items: [],
      action: 'Connect Bitbucket or GitHub to Jira to include pull request status. Until then this check stays skipped.',
      how: 'Reads the Jira development panel (Bitbucket/GitHub) for pull requests linked to issues in scope. The endpoint is not part of the published Jira REST API, so the check may be unavailable on a site that does not expose it.',
    };
  }
  const items = [];
  for (const issue of open) {
    for (const pr of issue.prs || []) {
      if (String(pr.status).toUpperCase() === 'MERGED' || String(pr.status).toUpperCase() === 'DECLINED') continue;
      items.push({
        key: issue.key,
        summary: issue.summary,
        status: issue.status,
        assignee: issue.assignee,
        reason: `${pr.title || 'pull request'} · ${String(pr.status).toLowerCase()}`,
        url: pr.url || `/browse/${issue.key}`,
        relatedKey: pr.id,
      });
    }
  }
  const partial = Boolean(completeness?.devStatus?.partial);
  const status = items.length ? (items.length > 3 ? 'fail' : 'warn') : partial ? 'warn' : 'pass';
  const coverage = partial
    ? ` Read for ${completeness.devStatus.checked} of ${completeness.devStatus.eligible} in-flight issues, so this is a partial view.`
    : '';
  return {
    id: 'pullrequests',
    title: 'Pull requests merged',
    question: 'Is code for this release still sitting in review?',
    weight: 10,
    required: false,
    status,
    count: items.length,
    headline: items.length
      ? `${items.length} open pull request${items.length === 1 ? '' : 's'}`
      : partial
        ? 'No open pull requests in a partial read'
        : 'All linked pull requests merged or declined',
    detail: (items.length
      ? 'Open pull requests mean the code is not on the release branch yet.'
      : 'No open pull requests are linked to issues in scope.') + coverage,
    items: items.slice(0, 8),
    action: 'Merge, close, or explicitly defer the pull request.',
    how: 'Jira development panel, pull request data type, status not MERGED or DECLINED.',
    partial,
  };
}

/* ------------------------------------------------------------------ */
/* What-if projection                                                  */
/* ------------------------------------------------------------------ */

const SIMULATIONS = [
  {
    checkId: 'blockers',
    label: (c) => `Clear ${c.count} open blocker${c.count === 1 ? '' : 's'}`,
    apply: (issues, c) => {
      const keys = new Set(c.items.map((i) => i.key));
      return issues.map((i) => (keys.has(i.key) ? { ...i, statusCategory: 'done', status: 'Done' } : i));
    },
  },
  {
    checkId: 'dependencies',
    label: (c) => `Unblock ${c.count} waiting issue${c.count === 1 ? '' : 's'}`,
    apply: (issues, c) => {
      const keys = new Set(c.items.map((i) => i.key));
      return issues.map((i) => (keys.has(i.key) ? { ...i, links: (i.links || []).filter((l) => !isBlockedByLink(l)) } : i));
    },
  },
  {
    checkId: 'owners',
    label: (c) => `Assign ${c.count} unowned issue${c.count === 1 ? '' : 's'}`,
    apply: (issues, c) => {
      const keys = new Set(c.items.map((i) => i.key));
      return issues.map((i) => (keys.has(i.key) ? { ...i, assignee: 'Assigned' } : i));
    },
  },
  {
    checkId: 'movement',
    label: (c) => `Touch ${c.count} idle issue${c.count === 1 ? '' : 's'}`,
    apply: (issues, c, snapshot) => {
      const keys = new Set(c.items.map((i) => i.key));
      const now = snapshot.generatedAt;
      return issues.map((i) => (keys.has(i.key) ? { ...i, updated: now } : i));
    },
  },
  {
    checkId: 'acceptance',
    label: (c) => `Write acceptance criteria for ${c.count} issue${c.count === 1 ? '' : 's'}`,
    apply: (issues, c) => {
      const keys = new Set(c.items.map((i) => i.key));
      return issues.map((i) => (keys.has(i.key) ? { ...i, hasAcceptanceCriteria: true } : i));
    },
  },
  {
    checkId: 'estimates',
    label: (c) => `Estimate ${c.count} issue${c.count === 1 ? '' : 's'}`,
    apply: (issues, c) => {
      const keys = new Set(c.items.map((i) => i.key));
      return issues.map((i) => (keys.has(i.key) ? { ...i, points: 1 } : i));
    },
  },
  {
    checkId: 'scope',
    label: (c) => `Move ${c.count} late arrival${c.count === 1 ? '' : 's'} out of this release`,
    apply: (issues, c) => {
      const keys = new Set(c.items.map((i) => i.key));
      return issues.filter((i) => !keys.has(i.key));
    },
  },
  {
    checkId: 'duesweep',
    label: (c) => `Fix ${c.count} due date${c.count === 1 ? '' : 's'}`,
    apply: (issues, c) => {
      const keys = new Set(c.items.map((i) => i.key));
      return issues.map((i) => (keys.has(i.key) ? { ...i, dueDate: null } : i));
    },
  },
  {
    checkId: 'subtasks',
    label: (c) => `Finish ${c.count} open subtask${c.count === 1 ? '' : 's'}`,
    apply: (issues, c) => {
      const parents = new Set(c.items.map((i) => i.key));
      return issues.map((i) =>
        parents.has(i.key) ? { ...i, subtasks: (i.subtasks || []).map((s) => ({ ...s, statusCategory: 'done' })) } : i
      );
    },
  },
  {
    checkId: 'pullrequests',
    label: (c) => `Merge ${c.count} open pull request${c.count === 1 ? '' : 's'}`,
    apply: (issues, c) => {
      const keys = new Set(c.items.map((i) => i.key));
      return issues.map((i) => (keys.has(i.key) ? { ...i, prs: (i.prs || []).map((p) => ({ ...p, status: 'MERGED' })) } : i));
    },
  },
];

/**
 * "If you fixed this, what would the score be?" Each option re-runs the same
 * engine on a snapshot where only that check's findings are resolved. Nothing
 * is estimated; the numbers come from the same function that produced the
 * verdict above.
 */
export function project(snapshot, result) {
  const options = [];
  for (const sim of SIMULATIONS) {
    const check = result.checks.find((c) => c.id === sim.checkId);
    if (!check || (check.status !== 'fail' && check.status !== 'warn')) continue;
    if (!check.items.length) continue;
    const nextIssues = sim.apply(snapshot.issues || [], check, snapshot);
    const nextSnapshot = { ...snapshot, issues: nextIssues };
    const next = evaluate(nextSnapshot, { projection: false });
    const delta = next.score - result.score;
    if (delta <= 0 && next.verdict === result.verdict) continue;
    options.push({
      checkId: check.id,
      label: sim.label(check),
      scoreAfter: next.score,
      delta,
      verdictAfter: next.verdict,
      itemsFixed: Math.min(check.count, check.items.length),
    });
  }
  options.sort((a, b) => b.delta - a.delta || b.scoreAfter - a.scoreAfter);
  return options.slice(0, 3);
}

/* ------------------------------------------------------------------ */
/* Verdict helpers                                                     */
/* ------------------------------------------------------------------ */

function buildFixFirst(checks) {
  const rank = { fail: 0, warn: 1 };
  const rows = [];
  for (const check of checks) {
    if (rank[check.status] === undefined) continue;
    for (const item of check.items.slice(0, 2)) {
      rows.push({
        key: item.key,
        summary: item.summary,
        reason: item.reason,
        action: check.action,
        checkId: check.id,
        checkTitle: check.title,
        severity: check.status,
        weight: check.weight,
        url: item.url,
        external: Boolean(item.external),
      });
    }
  }
  const seen = new Set();
  return rows
    .sort((a, b) => rank[a.severity] - rank[b.severity] || b.weight - a.weight)
    .filter((r) => (seen.has(r.key) ? false : seen.add(r.key)))
    .slice(0, 6);
}

/**
 * A short, plain-language brief that can be pasted into Slack, a stand-up
 * note, or a release ticket.
 * @param {ReturnType<typeof evaluate>} result
 * @returns {string}
 */
export function toMarkdownBrief(result) {
  const lines = [];
  lines.push(`# Release check — ${result.project?.name || result.project?.key || 'Project'}${result.version ? ` / ${result.version.name}` : ''}`);
  lines.push('');
  lines.push(`**Verdict: ${verdictLabel(result.verdict)}** · readiness ${result.score}/100 · ${result.totals.issues} issues in scope`);
  lines.push('');
  lines.push(result.headline);
  lines.push('');
  lines.push('| Check | Status | Finding |');
  lines.push('| --- | --- | --- |');
  for (const c of result.checks) {
    lines.push(`| ${c.title} | ${statusLabel(c.status)} | ${c.headline} |`);
  }
  if (result.fixFirst.length) {
    lines.push('');
    lines.push('## Fix first');
    for (const f of result.fixFirst) {
      lines.push(`- **${f.key}** — ${f.summary} (${f.reason}) → ${f.action}`);
    }
  }
  if (result.projection?.length) {
    lines.push('');
    lines.push('## If you fixed one thing');
    for (const p of result.projection) {
      lines.push(`- ${p.label} → ${p.scoreAfter}/100 (${p.delta >= 0 ? '+' : ''}${p.delta}), ${verdictLabel(p.verdictAfter)}`);
    }
  }
  lines.push('');
  lines.push(
    `_Checked ${result.provenance.issuesScanned} issues at ${String(result.generatedAt).replace('T', ' ').slice(0, 16)} UTC. Every finding links to its issue; skipped checks are listed as skipped, not counted._`
  );
  if (result.attestation) {
    lines.push(
      `_Attestation: input ${result.attestation.inputHash.slice(0, 16)}… · engine ${result.attestation.engine} · rules ${result.attestation.ruleset}${result.completeness?.partial ? ' · PARTIAL READ' : ''}._`
    );
  }
  return lines.join('\n');
}

export function verdictLabel(verdict) {
  return {
    ready: 'READY',
    almost: 'ALMOST READY',
    'not-yet': 'NOT YET',
    blocked: 'BLOCKED',
    empty: 'NO SCOPE',
  }[verdict] || String(verdict).toUpperCase();
}

export function statusLabel(status) {
  return { pass: 'Pass', warn: 'Warn', fail: 'Fail', skipped: 'Skipped' }[status] || status;
}

export { isBlocker };

function isBlocker(issue) {
  if (issue.statusCategory === 'done') return false;
  if (BLOCKER_PRIORITIES.includes(String(issue.priority || '').toLowerCase())) return true;
  return (issue.labels || []).some((l) => BLOCKER_LABELS.includes(String(l).toLowerCase()));
}
