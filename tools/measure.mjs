/**
 * Measurements for the v5 build.
 *
 * Everything here runs the shipped engine; nothing is asserted from memory.
 * The output is results.json plus the exact attestation payload and its
 * canonical string, so the digest can be recomputed independently.
 *
 * Usage: node tools/measure.mjs <out-dir>
 */

import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { evaluate, attestationPayload, ENGINE_VERSION, RULESET } from '../src/core/checks.js';
import { createJiraGateway } from '../src/gateway.js';
import { recordedJira } from './fixtures/jira-recorded.mjs';
import { TOOL_SPECS } from '../src/mcp-schema.js';
import { demoSnapshot } from '../src/core/demo.js';
import { canonical } from '../src/core/canonical.js';
import { sha256Hex } from '../src/core/sha256.js';

const outDir = path.resolve(process.argv[2] || '.');
await mkdir(outDir, { recursive: true });

function cleanIssue(i) {
  return {
    id: String(i),
    key: `PAY-${1000 + i}`,
    summary: `Ready work ${i}`,
    status: 'To Do',
    statusCategory: 'new',
    assignee: 'Mina Park',
    priority: 'Medium',
    type: 'Story',
    created: '2026-11-10T09:00:00.000+0900',
    updated: '2026-12-12T09:00:00.000+0900',
    dueDate: '2026-12-18T09:00:00.000+0900',
    labels: [],
    points: 3,
    parentKey: null,
    links: [],
    subtasks: [],
    descriptionText: 'Acceptance criteria: described in the ticket.',
    hasAcceptanceCriteria: true,
    prs: [],
  };
}

function baseSnapshot(count, extra = {}) {
  return {
    generatedAt: '2026-12-13T10:20:00.000Z',
    project: { key: 'PAY', name: 'Payments Platform' },
    version: {
      id: '10420',
      name: 'Checkout v3 — 2026.12',
      startDate: '2026-11-16T00:00:00.000+0900',
      releaseDate: '2026-12-19T00:00:00.000+0900',
    },
    issues: Array.from({ length: count }, (_, i) => cleanIssue(i)),
    integrations: { devStatus: { available: false, checked: 0, eligible: 0, reason: 'not-connected' } },
    completeness: { issuesCap: 300, truncated: false },
    ...extra,
  };
}

function time(fn, runs) {
  const samples = [];
  for (let i = 0; i < runs; i += 1) {
    const start = process.hrtime.bigint();
    fn();
    const end = process.hrtime.bigint();
    samples.push(Number(end - start) / 1e6);
  }
  samples.sort((a, b) => a - b);
  const median = samples[Math.floor(samples.length / 2)];
  const mean = samples.reduce((s, x) => s + x, 0) / samples.length;
  return {
    runs,
    medianMs: Number(median.toFixed(2)),
    meanMs: Number(mean.toFixed(2)),
    maxMs: Number(samples[samples.length - 1].toFixed(2)),
  };
}

const demo = demoSnapshot();
const demoResult = evaluate(demo);
const partialResult = evaluate(baseSnapshot(300, { completeness: { issuesCap: 300, truncated: true } }));
const devPartialResult = evaluate(
  baseSnapshot(6, {
    integrations: { devStatus: { available: true, checked: 2, eligible: 6 } },
    issues: Array.from({ length: 6 }, (_, i) => ({ ...cleanIssue(i), statusCategory: 'indeterminate', status: 'In Progress' })),
  })
);
const cleanResult = evaluate(baseSnapshot(12));
const bigSnapshot = baseSnapshot(300);
const bigResult = evaluate(bigSnapshot);

// A large release that is also messy: this is the case where the what-if
// projection has to re-run the engine once per check.
const bigDirtySnapshot = baseSnapshot(300, {
  issues: Array.from({ length: 300 }, (_, i) => ({
    ...cleanIssue(i),
    statusCategory: i % 7 === 0 ? 'indeterminate' : 'new',
    updated: i % 5 === 0 ? '2026-11-01T09:00:00.000+0900' : '2026-12-12T09:00:00.000+0900',
    hasAcceptanceCriteria: i % 3 !== 0,
    points: i % 4 === 0 ? null : 3,
    created: i % 6 === 0 ? '2026-11-25T09:00:00.000+0900' : '2026-11-10T09:00:00.000+0900',
    dueDate: i % 11 === 0 ? '2027-01-20T09:00:00.000+0900' : '2026-12-18T09:00:00.000+0900',
    assignee: i % 9 === 0 ? null : 'Mina Park',
  })),
});
const bigDirtyResult = evaluate(bigDirtySnapshot);

// Determinism: the same snapshot must produce the same bytes and the same hash.
const hashes = new Set();
const bodies = new Set();
for (let i = 0; i < 50; i += 1) {
  const result = evaluate(demoSnapshot());
  hashes.add(result.attestation.inputHash);
  bodies.add(JSON.stringify(result));
}

// Sensitivity: a single changed field must change the hash.
const tampered = demoSnapshot();
tampered.issues[0] = { ...tampered.issues[0], summary: `${tampered.issues[0].summary} (edited)` };
const tamperedResult = evaluate(tampered);

const demoPayload = attestationPayload(demo, demoResult.generatedAt);
const demoCanonical = canonical(demoPayload);
await writeFile(path.join(outDir, 'attestation_canonical_demo.txt'), demoCanonical, 'utf8');
await writeFile(path.join(outDir, 'attestation_payload_demo.json'), JSON.stringify(demoPayload, null, 1), 'utf8');

/* ---- the agent surface, measured from the recording and from a fresh run --- */

const mcp = await measureMcp();

async function measureMcp() {
  const sessionPath = path.join(outDir, 'mcp-session.ndjson');
  const summaryPath = path.join(outDir, 'mcp-session-summary.json');
  const out = {
    tools: TOOL_SPECS.map((t) => ({ name: t.name, args: Object.keys(t.inputSchema.properties), required: t.inputSchema.required || [] })),
    transport: 'stdio · newline-delimited JSON-RPC 2.0',
  };
  try {
    const summary = JSON.parse(await readFile(summaryPath, 'utf8'));
    const session = (await readFile(sessionPath, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    const toolCalls = summary.calls.filter((c) => c.method === 'tools/call');
    const meta = session
      .filter((e) => e.direction === 'server->client' && e.message?.result?._meta)
      .map((e) => e.message.result._meta);
    out.session = {
      exchanges: summary.exchanges,
      durationMs: summary.durationMs,
      wireBytes: summary.bytes,
      calls: toolCalls.map((c) => ({ label: c.label, ms: c.ms, ok: c.ok })),
      payloadBytes: Object.fromEntries(
        session
          .filter((e) => e.direction === 'server->client' && e.message?.result?._meta)
          .map((e) => [e.message.id, e.message.result._meta['shipwright/payloadBytes']])
      ),
      jiraRequestsPerSnapshot: meta.map((m) => (m['shipwright/jiraRequests'] || []).length),
      deterministic: summary.determinism.deterministic,
      uniqueHashes: summary.determinism.unique,
    };
  } catch (err) {
    out.session = { error: `no session recording in ${outDir}` };
  }

  // The same release, read through the real gateway over recorded Jira bodies,
  // must produce the verdict the sample workspace produces.
  const transport = recordedJira();
  const gateway = createJiraGateway({ request: transport.request, route: transport.route, now: transport.now });
  const version = await gateway.resolveVersion('PAY', '10420');
  const viaGateway = evaluate(await gateway.buildSnapshot({ projectKey: 'PAY', version }));
  const sample = evaluate(demoSnapshot());
  out.parity = {
    fixture: { verdict: viaGateway.verdict, score: viaGateway.score, hash: viaGateway.attestation.inputHash },
    sample: { verdict: sample.verdict, score: sample.score, hash: sample.attestation.inputHash },
    verdictMatches: viaGateway.verdict === sample.verdict,
    scoreMatches: viaGateway.score === sample.score,
    checksMatch:
      JSON.stringify(viaGateway.checks.map((c) => [c.id, c.status])) === JSON.stringify(sample.checks.map((c) => [c.id, c.status])),
    jiraRequests: transport.log.length,
    issuesRead: (await gateway.buildSnapshot({ projectKey: 'PAY', version })).issues.length,
  };
  return out;
}

const results = {
  generatedAt: new Date().toISOString(),
  engine: ENGINE_VERSION,
  ruleset: RULESET,
  mcp,
  scenarios: {
    demo: summarize(demoResult),
    partialTruncated: summarize(partialResult),
    partialDevPanel: summarize(devPartialResult),
    clean: summarize(cleanResult),
    big300: summarize(bigResult),
    big300Dirty: summarize(bigDirtyResult),
  },
  determinism: {
    runs: 50,
    uniqueHashes: hashes.size,
    uniqueBodies: bodies.size,
    hash: demoResult.attestation.inputHash,
  },
  sensitivity: {
    originalHash: demoResult.attestation.inputHash,
    tamperedHash: tamperedResult.attestation.inputHash,
    changed: demoResult.attestation.inputHash !== tamperedResult.attestation.inputHash,
  },
  performance: {
    demo: time(() => evaluate(demoSnapshot()), 40),
    big300: time(() => evaluate(bigSnapshot), 15),
    big300Dirty: time(() => evaluate(bigDirtySnapshot), 10),
    hashOnly: time(() => sha256Hex(demoCanonical), 30),
  },
  projection: demoResult.projection,
  weights: demoResult.checks.map((c) => ({ id: c.id, weight: c.weight, required: Boolean(c.required), status: c.status })),
  weightTotal: demoResult.checks.filter((c) => c.status !== 'skipped').reduce((s, c) => s + c.weight, 0),
  crossProjectDependencies: demoResult.checks.find((c) => c.id === 'dependencies').externalCount,
  canonicalLength: demoCanonical.length,
  canonicalHash: sha256Hex(demoCanonical),
};

function summarize(result) {
  return {
    verdict: result.verdict,
    score: result.score,
    partial: result.completeness.partial,
    reasons: result.completeness.reasons,
    checks: result.checks.map((c) => ({ id: c.id, status: c.status, count: c.count })),
    failCount: result.checks.filter((c) => c.status === 'fail').length,
    warnCount: result.checks.filter((c) => c.status === 'warn').length,
    skippedCount: result.checks.filter((c) => c.status === 'skipped').length,
    inputHash: result.attestation.inputHash,
    projection: result.projection.map((p) => ({ checkId: p.checkId, delta: p.delta, scoreAfter: p.scoreAfter })),
  };
}

await writeFile(path.join(outDir, 'results.json'), JSON.stringify(results, null, 1), 'utf8');
console.log(JSON.stringify({
  demo: { verdict: results.scenarios.demo.verdict, score: results.scenarios.demo.score },
  partial: { verdict: results.scenarios.partialTruncated.verdict, score: results.scenarios.partialTruncated.score },
  determinism: results.determinism,
  performance: results.performance,
  weightTotal: results.weightTotal,
  mcp: results.mcp.session,
  parity: results.mcp.parity,
}, null, 1));
