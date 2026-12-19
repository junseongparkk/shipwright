import { adfToText, hasAcceptanceCriteria } from './adf.js';

/**
 * Turn a Jira search issue into the shape the readiness engine understands.
 * Pure: no network, no Forge runtime.
 * @param {any} raw
 * @param {string|null} pointsField
 */
export function normalizeIssue(raw, pointsField) {
  const f = raw.fields || {};
  const points = pointsField ? f[pointsField] : null;
  return {
    id: String(raw.id),
    key: raw.key,
    summary: f.summary || '(no summary)',
    status: f.status?.name || 'Unknown',
    statusCategory: f.status?.statusCategory?.key || 'undefined',
    assignee: f.assignee?.displayName || null,
    assigneeAvatar: f.assignee?.avatarUrls?.['24x24'] || null,
    priority: f.priority?.name || null,
    type: f.issuetype?.name || 'Issue',
    created: f.created || null,
    updated: f.updated || null,
    dueDate: f.duedate || null,
    labels: Array.isArray(f.labels) ? f.labels : [],
    points: typeof points === 'number' ? points : null,
    parentKey: f.parent?.key || null,
    links: normalizeLinks(f.issuelinks),
    subtasks: (f.subtasks || []).map((s) => ({
      key: s.key,
      summary: s.fields?.summary || '',
      status: s.fields?.status?.name || 'Unknown',
      statusCategory: s.fields?.status?.statusCategory?.key || 'undefined',
    })),
    descriptionText: adfToText(f.description).slice(0, 4000),
    hasAcceptanceCriteria: hasAcceptanceCriteria(f.description),
    prs: [],
  };
}

/**
 * Jira link types carry a name plus a localized label for each direction
 * ("Blocks" / "is blocked by" in English, "차단함" / "차단됨" in Korean). The
 * readiness engine needs the relationship, not the label, so this classifies
 * every link once and keeps the raw text for the receipt.
 */
export function normalizeLinks(links) {
  const out = [];
  for (const link of links || []) {
    const type = link.type || {};
    if (link.inwardIssue) {
      out.push(makeLink(type, 'inward', link.inwardIssue));
    }
    if (link.outwardIssue) {
      out.push(makeLink(type, 'outward', link.outwardIssue));
    }
  }
  return out;
}

function makeLink(type, direction, issue) {
  const relation = classifyLink(type, direction);
  return {
    type: labelFor(type, direction),
    typeName: type.name || null,
    direction,
    blockedBy: relation.blockedBy,
    blocks: relation.blocks,
    key: issue.key,
    summary: issue.fields?.summary || '',
    status: issue.fields?.status?.name || 'Unknown',
    statusCategory: issue.fields?.status?.statusCategory?.key || 'undefined',
  };
}

function labelFor(type, direction) {
  const label = direction === 'inward' ? type.inward : type.outward;
  return label || type.name || 'relates to';
}

/**
 * @param {{name?:string, inward?:string, outward?:string}} type
 * @param {'inward'|'outward'} direction
 * @returns {{blockedBy:boolean, blocks:boolean}}
 */
export function classifyLink(type, direction) {
  const name = String(type?.name || '').toLowerCase();
  const inward = String(type?.inward || '').toLowerCase();
  const outward = String(type?.outward || '').toLowerCase();
  const label = direction === 'inward' ? inward : outward;

  const blockedByLabel = /blocked\s*by|is\s+blocked|차단\s*됨/.test(label);
  const blocksLabel = /^blocks?$/.test(label.trim()) || /차단\s*함/.test(label);
  const looksLikeBlocksType = /block/.test(name) || /차단/.test(name);

  if (direction === 'inward') {
    // "is blocked by" on an inward link means this issue waits on the other one.
    if (blockedByLabel) return { blockedBy: true, blocks: false };
    if (blocksLabel) return { blockedBy: false, blocks: true };
    if (looksLikeBlocksType) return { blockedBy: true, blocks: false };
    return { blockedBy: false, blocks: false };
  }
  if (blocksLabel) return { blockedBy: false, blocks: true };
  if (blockedByLabel) return { blockedBy: true, blocks: false };
  if (looksLikeBlocksType) return { blockedBy: false, blocks: true };
  return { blockedBy: false, blocks: false };
}

/**
 * Link types the engine saw but could not classify. Surfaced as a caveat so a
 * localized site never looks "all clear" by accident.
 * @param {Array<{key:string, links:Array}>} issues
 * @returns {string[]}
 */
export function unknownLinkTypes(issues) {
  const seen = new Set();
  for (const issue of issues) {
    for (const link of issue.links || []) {
      if (link.blockedBy || link.blocks) continue;
      seen.add(`${link.typeName || '?'} (${link.direction})`);
    }
  }
  return [...seen].sort();
}
