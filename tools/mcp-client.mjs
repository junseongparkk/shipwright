#!/usr/bin/env node
/**
 * Drive Shipwright's MCP server through a real client session and record it.
 *
 * The client spawns tools/mcp-server.mjs as a child process and speaks
 * newline-delimited JSON-RPC 2.0 to its stdin, exactly as an MCP host would, so
 * what gets recorded is the transport, not a function call: handshake, tool
 * discovery, three tool calls, an argument error, an unknown tool, and a repeat
 * call to show the same input hash comes back.
 *
 *   node tools/mcp-client.mjs --out session/mcp-session.ndjson
 *
 * Writes the session (one JSON object per line, request and response with
 * timings and byte counts) and a summary next to it. Both files are written
 * inside the repository.
 */

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.join(here, 'mcp-server.mjs');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const outPath = path.resolve(arg('out', path.join(here, '..', 'mcp-session.ndjson')));
const summaryPath = outPath.replace(/\.ndjson$/, '-summary.json');

const calls = [
  {
    label: 'initialize',
    message: {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        clientInfo: { name: 'mcp-inspector', version: '0.0.1' },
      },
    },
  },
  { label: 'initialized', message: { jsonrpc: '2.0', method: 'notifications/initialized' } },
  { label: 'tools/list', message: { jsonrpc: '2.0', id: 2, method: 'tools/list' } },
  {
    label: 'check_release_readiness',
    message: {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'check-release-readiness',
        arguments: { projectKey: 'PAY', versionId: '10420', versionName: 'Checkout v3 — 2026.12' },
      },
    },
  },
  {
    label: 'list_release_blockers',
    message: {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'list-release-blockers', arguments: { projectKey: 'PAY', versionId: '10420' } },
    },
  },
  {
    label: 'explain_readiness_check',
    message: {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'explain-readiness-check', arguments: { checkId: 'duesweep' } },
    },
  },
  {
    label: 'bad-argument',
    message: {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'check-release-readiness', arguments: { project: 'PAY' } },
    },
  },
  {
    label: 'unknown-tool',
    message: { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'delete-release', arguments: {} } },
  },
  {
    label: 'repeat-call',
    message: {
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: {
        name: 'check-release-readiness',
        arguments: { projectKey: 'PAY', versionId: '10420', versionName: 'Checkout v3 — 2026.12' },
      },
    },
  },
  { label: 'ping', message: { jsonrpc: '2.0', id: 9, method: 'ping' } },
];

async function run() {
  const child = spawn(process.execPath, [serverPath], { stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map();
  const events = [];
  const startedAt = Date.now();
  let stderr = '';

  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });

  let seq = 0;
  const record = (entry) => {
    events.push({ seq: (seq += 1), at: new Date().toISOString(), t_ms: Date.now() - startedAt, ...entry });
  };

  lines.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      record({ direction: 'server->client', parse_error: true, raw: trimmed });
      return;
    }
    const waiter = pending.get(parsed.id);
    const entry = {
      direction: 'server->client',
      bytes: Buffer.byteLength(trimmed, 'utf8'),
      id: parsed.id ?? null,
      message: parsed,
    };
    if (waiter) {
      waiter.received = Date.now();
      pending.delete(parsed.id);
      waiter.resolve({ entry, parsed });
    }
    record(entry);
  });

  function send(message) {
    const text = JSON.stringify(message);
    const sent = Date.now();
    const recordEntry = { direction: 'client->server', bytes: Buffer.byteLength(text, 'utf8'), id: message.id ?? null, message };
    record(recordEntry);
    if (message.id === undefined) {
      child.stdin.write(`${text}\n`);
      return Promise.resolve({ entry: null, parsed: null, ms: 0 });
    }
    return new Promise((resolve) => {
      pending.set(message.id, {
        received: null,
        resolve: (value) => resolve({ ...value, ms: (value.entry ? Date.now() - sent : null) }),
      });
      child.stdin.write(`${text}\n`);
    });
  }

  const results = [];
  for (const call of calls) {
    const sentAt = Date.now();
    const { parsed, ms } = await send(call.message);
    results.push({
      label: call.label,
      method: call.message.method,
      id: call.message.id ?? null,
      ms: ms ?? null,
      ok: parsed ? !parsed.error : null,
      note: summarize(parsed),
      sentAt,
    });
  }

  child.stdin.end();
  await new Promise((resolve) => child.on('close', resolve));

  const summary = {
    client: 'mcp-inspector 0.0.1 (stdio)',
    server: 'shipwright 2.2.1',
    transport: 'stdio · newline-delimited JSON-RPC 2.0',
    recordedAt: new Date(events[0]?.at || Date.now()).toISOString(),
    durationMs: Date.now() - startedAt,
    exchanges: events.length,
    bytes: events.reduce((n, e) => n + (e.bytes || 0), 0),
    calls: results,
    determinism: determinism(results, events),
    stderr: stderr.trim() ? stderr.trim().split('\n').slice(-5) : [],
  };

  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, `${events.map((e) => JSON.stringify(e)).join('\n')}\n`, 'utf8');
  await writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');

  console.log(`session: ${events.length} exchanges → ${outPath}`);
  console.log(`summary: ${summaryPath}`);
  for (const call of results) {
    console.log(`  ${String(call.label).padEnd(24)} ${call.ok === null ? '·' : call.ok ? 'ok' : 'error'}  ${call.ms ?? '-'}ms  ${call.note}`);
  }
}

/** A one-line, human-readable note about the exchange, for the console and the page. */
function summarize(parsed) {
  if (!parsed) return '';
  if (parsed.error) return `JSON-RPC error ${parsed.error.code}: ${parsed.error.message}`;
  const r = parsed.result;
  if (!r) return '';
  if (r.tools) return `${r.tools.length} tools`;
  if (r.structuredContent) {
    const s = r.structuredContent;
    if (s.verdict) return `${s.verdict} · ${s.score}/100 · ${s.attestation?.inputHash?.slice(0, 12) ?? ''}`;
    if (s.check) return `${s.check.id} · weight ${s.check.weight}`;
    if (s.error) return `${s.error.code}: ${String(s.error.message).slice(0, 60)}`;
  }
  if (r.protocolVersion) return `${r.protocolVersion} · ${r.serverInfo?.name} ${r.serverInfo?.version}`;
  return '';
}

/** Two identical calls must produce the same input hash, or the engine is not deterministic. */
function determinism(results, events) {
  const hashes = events
    .filter((e) => e.direction === 'server->client' && e.message?.result?.structuredContent?.attestation?.inputHash)
    .map((e) => e.message.result.structuredContent.attestation.inputHash);
  return {
    hashes,
    unique: [...new Set(hashes)].length,
    deterministic: hashes.length > 1 && new Set(hashes).size === 1,
    repeatedCall: results.filter((r) => r.label === 'repeat-call').map((r) => r.ms),
  };
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
