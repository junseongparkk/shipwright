/**
 * The agent surface, tested the way an agent uses it.
 *
 * A tool answer is only trustworthy if the thing an agent connects to really
 * speaks MCP: handshake, discovery, call. So these tests talk to the server
 * through its own JSON-RPC handler (and, in the session test, through a real
 * child process), not by calling the handler functions directly.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { createServer } from '../tools/mcp-server.mjs';
import { recordedJira } from '../tools/fixtures/jira-recorded.mjs';
import { demoSnapshot } from '../src/core/demo.js';
import { evaluate, attestationPayload } from '../src/core/checks.js';
import { createJiraGateway } from '../src/gateway.js';
import { makeTools, TOOL_RESULT_LIMIT } from '../src/mcp.js';
import { TOOL_SPECS } from '../src/mcp-schema.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// The recording ships with the repository (session/) so a fresh clone passes the
// session test and `npm run build` regenerates the trace page.
const SESSION_FILE = path.join(root, 'session', 'mcp-session.ndjson');
function recordedSessionFile() {
  assert.ok(existsSync(SESSION_FILE), 'the recorded session ships with the repository: session/mcp-session.ndjson');
  return SESSION_FILE;
}

function server() {
  const transport = recordedJira();
  return { server: createServer(transport), transport };
}

async function call(serverImpl, method, params, id = 1) {
  return serverImpl.handle({ jsonrpc: '2.0', id, method, params });
}

test('the handshake agrees a protocol version and names the server', async () => {
  const { server: s } = server();
  const reply = await call(s, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: { tools: {} },
    clientInfo: { name: 'test', version: '1' },
  });
  assert.equal(reply.jsonrpc, '2.0');
  assert.equal(reply.result.protocolVersion, '2025-06-18');
  assert.equal(reply.result.serverInfo.name, 'shipwright');
  assert.ok(reply.result.capabilities.tools);
  assert.match(reply.result.instructions, /deterministic/i);
  assert.equal(reply.result.serverInfo.instructions, undefined, 'instructions is top-level in InitializeResult, not inside serverInfo');
  assert.deepEqual(Object.keys(reply.result.serverInfo).sort(), ['name', 'title', 'version']);

  const older = await call(s, 'initialize', { protocolVersion: '2024-11-05' });
  assert.equal(older.result.protocolVersion, '2024-11-05', 'an older supported version is echoed back');

  const unknown = await call(s, 'initialize', { protocolVersion: '1999-01-01' });
  assert.equal(unknown.result.protocolVersion, '2025-06-18', 'an unsupported version falls back to the newest');
});

test('tools/list publishes exactly the three manifest tools with input schemas', async () => {
  const { server: s } = server();
  const reply = await call(s, 'tools/list', undefined, 2);
  const tools = reply.result.tools;
  assert.deepEqual(tools.map((t) => t.name), TOOL_SPECS.map((t) => t.name));
  assert.equal(tools.length, 3);
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, 'object');
    assert.ok(tool.inputSchema.properties, `${tool.name} has properties`);
    assert.ok(tool.description.length > 40 && tool.description.length <= 255, `${tool.name} description fits the 255-char action limit`);
    assert.equal(tool.annotations.readOnlyHint, true);
  }
  const readiness = tools.find((t) => t.name === 'check-release-readiness');
  assert.deepEqual(readiness.inputSchema.required, ['projectKey']);
  assert.deepEqual(Object.keys(readiness.inputSchema.properties), ['projectKey', 'versionId', 'versionName']);
});

test('a tool call answers with structured content, the wire envelope and the Jira requests behind it', async () => {
  const { server: s, transport } = server();
  const reply = await call(s, 'tools/call', {
    name: 'check-release-readiness',
    arguments: { projectKey: 'PAY', versionId: '10420' },
  }, 3);

  const result = reply.result;
  assert.equal(result.isError, false);
  assert.equal(result.content[0].type, 'text');
  const structured = result.structuredContent;
  assert.equal(structured.ok, true);
  assert.equal(structured.verdict, 'BLOCKED');
  assert.equal(structured.score, 35);
  assert.equal(structured.checks.length, 10);
  assert.match(structured.attestation.inputHash, /^[0-9a-f]{64}$/);
  assert.equal(structured.attestation.engine, '2.2.1');

  // The prose an agent reads is the same answer, not a second opinion.
  const text = JSON.parse(result.content[0].text);
  assert.equal(text.attestation.inputHash, structured.attestation.inputHash);

  // The envelope reports how the answer was produced.
  assert.ok(result._meta['shipwright/elapsedMs'] >= 0);
  const paths = result._meta['shipwright/jiraRequests'];
  assert.ok(paths.some((p) => String(p).startsWith('/rest/api/3/field')), 'the story-points field was discovered');
  assert.ok(paths.filter((p) => String(p).startsWith('/rest/api/3/search/jql')).length === 2, 'both search pages were read');
  assert.ok(paths.filter((p) => String(p).startsWith('/rest/dev-status')).length === 17, 'one development-panel read per in-flight issue');
  assert.ok(paths.includes('/rest/api/3/project/PAY/versions'), 'the version dates were read from Jira');
  assert.ok(result._meta['shipwright/payloadBytes'] < TOOL_RESULT_LIMIT);
  assert.equal(transport.log.length, paths.length);
});

test('the version dates come from Jira, so an agent gets the same verdict as the page', async () => {
  const { server: s } = server();
  const withoutDates = evaluate(demoSnapshot());
  const reply = await call(s, 'tools/call', {
    name: 'check-release-readiness',
    arguments: { projectKey: 'PAY', versionId: '10420', versionName: 'whatever the agent called it' },
  });
  const structured = reply.result.structuredContent;
  assert.equal(structured.score, withoutDates.score, 'same score as the sample workspace');
  assert.equal(structured.verdict, withoutDates.verdict.toUpperCase());
  const byId = Object.fromEntries(structured.checks.map((c) => [c.id, c.status]));
  const expected = Object.fromEntries(withoutDates.checks.map((c) => [c.id, c.status.replace(/^./, (s) => s.toUpperCase())]));
  assert.deepEqual(byId, expected);
  // The scope and due-date checks need the release window; both really ran.
  assert.notEqual(byId.scope, 'Skipped');
  assert.notEqual(byId.duesweep, 'Skipped');
  assert.equal(structured.version.name, 'Checkout v3 — 2026.12', 'the release name is the one Jira holds');
});

test('a project-wide check says the two date-dependent checks were skipped', async () => {
  const { server: s } = server();
  const reply = await call(s, 'tools/call', {
    name: 'check-release-readiness',
    arguments: { projectKey: 'PAY' },
  });
  const structured = reply.result.structuredContent;
  const byId = Object.fromEntries(structured.checks.map((c) => [c.id, c.status]));
  assert.equal(byId.scope, 'Skipped');
  assert.equal(byId.duesweep, 'Skipped');
  assert.ok(structured.checks.some((c) => c.status === 'Skipped'), 'skipped checks are visible, not silently passed');
});

test('two identical calls return the same input hash', async () => {
  const { server: s } = server();
  const args = { name: 'check-release-readiness', arguments: { projectKey: 'PAY', versionId: '10420' } };
  const first = (await call(s, 'tools/call', args, 10)).result.structuredContent;
  const second = (await call(s, 'tools/call', args, 11)).result.structuredContent;
  assert.equal(first.attestation.inputHash, second.attestation.inputHash);
  assert.equal(first.score, second.score);
});

test('the hash covers the inputs and their day, not the clock', async () => {
  const snapshot = demoSnapshot();
  const morning = attestationPayload(snapshot, '2026-12-17T00:05:00.000Z');
  const evening = attestationPayload(snapshot, '2026-12-17T23:55:00.000Z');
  const tomorrow = attestationPayload(snapshot, '2026-12-18T00:05:00.000Z');
  assert.equal(morning.asOf, evening.asOf);
  assert.deepEqual(morning, evening, 'the same day hashes the same');
  assert.notDeepEqual(morning, tomorrow, 'a different day is a different read');
  assert.equal(morning.generatedAt, undefined, 'the exact read time is not part of the hashed payload');
});

test('an argument typo is refused with the accepted fields', async () => {
  const { server: s } = server();
  const reply = await call(s, 'tools/call', {
    name: 'check-release-readiness',
    arguments: { project: 'PAY' },
  });
  const result = reply.result;
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.error.code, 'unexpected-argument');
  assert.deepEqual(result.structuredContent.error.allowed, ['projectKey', 'versionId', 'versionName']);
});

test('missing and malformed arguments are refused before Jira is touched', async () => {
  const { server: s, transport } = server();
  const cases = [
    { arguments: {}, code: 'bad-request' },
    { arguments: { projectKey: '9 bad' }, code: 'bad-request' },
    { arguments: { projectKey: 'PAY', versionId: 'sprint-3' }, code: 'bad-request' },
  ];
  for (const { arguments: args, code } of cases) {
    const reply = await call(s, 'tools/call', { name: 'list-release-blockers', arguments: args });
    assert.equal(reply.result.structuredContent.error.code, code, JSON.stringify(args));
  }
  assert.equal(transport.log.length, 0, 'no Jira request was made for an invalid call');
});

test('an unknown tool is a JSON-RPC error, not an empty answer', async () => {
  const { server: s } = server();
  const reply = await call(s, 'tools/call', { name: 'delete-release', arguments: {} });
  assert.equal(reply.error.code, -32602);
  assert.match(reply.error.message, /Unknown tool/);
  assert.deepEqual(reply.error.data.available, TOOL_SPECS.map((t) => t.name));
});

test('an unknown method is refused, and a notification gets no reply', async () => {
  const { server: s } = server();
  const unknown = await call(s, 'resources/list');
  assert.equal(unknown.error.code, -32601);
  const notification = await s.handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(notification, null);
  const ping = await s.handle({ jsonrpc: '2.0', id: 9, method: 'ping' });
  assert.deepEqual(ping.result, {});
});

test('explain_readiness_check returns the rule, and refuses a check that does not exist', async () => {
  const { server: s } = server();
  const one = (await call(s, 'tools/call', { name: 'explain-readiness-check', arguments: { checkId: 'duesweep' } })).result
    .structuredContent;
  assert.equal(one.check.id, 'duesweep');
  assert.equal(one.check.weight, 5);
  assert.match(one.check.how, /due date/i);

  const all = (await call(s, 'tools/call', { name: 'explain-readiness-check', arguments: {} })).result.structuredContent;
  assert.equal(all.checks.length, 10);
  assert.equal(all.checks.filter((c) => c.required).length, 2);

  const none = (await call(s, 'tools/call', { name: 'explain-readiness-check', arguments: { checkId: 'nope' } })).result
    .structuredContent;
  assert.equal(none.error.code, 'unknown-check');
  assert.ok(none.error.available.includes('blockers'));
});

test('an oversized answer is trimmed under the action payload ceiling and says so', async () => {
  // A release whose every issue is itself large: 300 issues of ~20 KB.
  const longText = 'x'.repeat(20_000);
  const issues = Array.from({ length: 300 }, (_, i) => ({
    key: `PAY-${900 + i}`,
    summary: `Issue ${i}`,
    status: 'To Do',
    statusCategory: 'new',
    assignee: 'Mina Park',
    priority: 'Medium',
    type: 'Story',
    created: '2026-11-10T09:00:00.000+0900',
    updated: '2026-12-12T09:00:00.000+0900',
    dueDate: null,
    labels: [],
    points: 3,
    parentKey: null,
    links: [],
    subtasks: [],
    descriptionText: longText,
    hasAcceptanceCriteria: true,
    prs: [],
  }));
  const gateway = { buildSnapshot: async () => ({ generatedAt: new Date().toISOString(), project: { key: 'PAY', name: 'Big' }, version: null, issues, integrations: { devStatus: { available: true, checked: 0, eligible: 0 } }, completeness: { issuesCap: 300, truncated: false } }) };
  const tools = makeTools({ gateway });
  const answer = await tools.checkReleaseReadiness({ projectKey: 'PAY' });
  const size = Buffer.byteLength(JSON.stringify(answer), 'utf8');
  assert.ok(size <= TOOL_RESULT_LIMIT, `answer is ${size} bytes`);
  assert.equal(answer.ok, true, 'the answer is still an answer');
  assert.ok(answer.verdict);
});

test('the server answers over a real stdio pipe, in order, without leaking to stdout', async () => {
  const child = spawn(process.execPath, [path.join(root, 'tools', 'mcp-server.mjs')], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const replies = [];
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on('line', (line) => replies.push(JSON.parse(line)));

  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list-release-blockers', arguments: { projectKey: 'PAY', versionId: '10420' } } });
  child.stdin.end();

  await new Promise((resolve, reject) => {
    child.on('close', resolve);
    child.on('error', reject);
  });

  assert.equal(replies.length, 3, 'three replies for three requests; the notification produced none');
  assert.deepEqual(replies.map((r) => r.id), [1, 2, 3]);
  assert.equal(replies[1].result.tools.length, 3);
  const blockers = replies[2].result.structuredContent;
  assert.equal(blockers.verdict, 'BLOCKED');
  assert.ok(blockers.blockers.length >= 3);
  assert.ok(blockers.blockers.some((b) => b.issues.some((i) => i.external)), 'a cross-project dependency is reported as external');
});

test('the recorded session file matches what the server answers now', async () => {
  const events = (await readFile(recordedSessionFile(), 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const summaries = events
    .filter((e) => e.direction === 'server->client' && e.message?.result?.structuredContent?.verdict)
    .map((e) => ({
      verdict: e.message.result.structuredContent.verdict,
      score: e.message.result.structuredContent.score,
      hash: e.message.result.structuredContent.attestation.inputHash,
    }));
  assert.ok(summaries.length >= 2, 'the recording holds the readiness answer and its repeat');
  assert.equal(new Set(summaries.map((s) => s.hash)).size, 1, 'the repeat call hashed identically');
  const { server: s } = server();
  const now = (await call(s, 'tools/call', { name: 'check-release-readiness', arguments: { projectKey: 'PAY', versionId: '10420' } })).result
    .structuredContent;
  assert.equal(now.verdict, summaries[0].verdict);
  assert.equal(now.score, summaries[0].score);
});

test('the fixture round-trips through the real gateway to the sample verdict', async () => {
  const transport = recordedJira();
  const gateway = createJiraGateway({ request: transport.request, route: transport.route, now: transport.now });
  const version = await gateway.resolveVersion('PAY', '10420');
  assert.equal(version.releaseDate, '2026-12-19T00:00:00.000+0900');
  const snapshot = await gateway.buildSnapshot({ projectKey: 'PAY', version });
  const fromFixture = evaluate(snapshot);
  const sample = evaluate(demoSnapshot());
  assert.equal(fromFixture.verdict, sample.verdict);
  assert.equal(fromFixture.score, sample.score);
  const statuses = (r) => Object.fromEntries(r.checks.map((c) => [c.id, c.status]));
  assert.deepEqual(statuses(fromFixture), statuses(sample), 'every check lands on the same status as the sample workspace');
});

test('story points come from the "Story Points" field, never from "Original estimate"', async () => {
  const transport = recordedJira();
  const gateway = createJiraGateway({ request: transport.request, route: transport.route, now: transport.now });
  const entry = await gateway.storyPointsFieldEntry();
  assert.equal(entry.name, 'Story Points');
  assert.equal(entry.id, 'customfield_10016');
  const snapshot = await gateway.buildSnapshot({ projectKey: 'PAY', version: await gateway.resolveVersion('PAY', '10420') });
  const pay101 = snapshot.issues.find((i) => i.key === 'PAY-101');
  assert.equal(pay101.points, 3, 'the decoy field holds 12 (hours) for this issue; it must not become points');
});

test('a missing version is not invented', async () => {
  const transport = recordedJira();
  const gateway = createJiraGateway({ request: transport.request, route: transport.route, now: transport.now });
  assert.equal(await gateway.resolveVersion('PAY', '99999'), null);
  const tools = makeTools({ gateway });
  const answer = await tools.checkReleaseReadiness({ projectKey: 'PAY', versionId: '99999' });
  assert.equal(answer.ok, true);
  assert.equal(answer.version.id, '99999');
  assert.equal(answer.version.name, 'version 99999', 'the label says where the name came from');
});

test('a version lookup failure does not lose the answer', async () => {
  const gateway = {
    buildSnapshot: async () => {
      const snapshot = demoSnapshot();
      return { ...snapshot, version: { ...snapshot.version, startDate: null, releaseDate: null } };
    },
    resolveVersion: async () => {
      throw new Error('jira said no');
    },
  };
  const tools = makeTools({ gateway });
  const answer = await tools.checkReleaseReadiness({ projectKey: 'PAY', versionId: '10420' });
  assert.equal(answer.ok, true);
  const byId = Object.fromEntries(answer.checks.map((c) => [c.id, c.status]));
  assert.equal(byId.scope, 'Skipped', 'the check that could not run is skipped, not guessed');
});
