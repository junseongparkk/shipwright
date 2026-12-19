#!/usr/bin/env node
/**
 * Shipwright's MCP server, running the app's own tool code over stdio.
 *
 * This is the same surface the Forge `rovo:mcp` module exposes: the three
 * action keys, their descriptions, and their input schemas. Running it locally
 * is how an MCP client session (initialize, tools/list, tools/call) can be
 * recorded and replayed without deploying, and it is what tools/mcp-client.mjs
 * talks to over a real pipe.
 *
 * Transport: newline-delimited JSON-RPC 2.0 on stdin/stdout (the stdio
 * transport of the MCP specification). Diagnostics go to stderr only, so
 * nothing but protocol traffic lands on stdout.
 *
 *   node tools/mcp-server.mjs            # speaks JSON-RPC on stdio
 */

import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { createJiraGateway } from '../src/gateway.js';
import { makeTools, TOOL_RESULT_LIMIT } from '../src/mcp.js';
import { TOOL_SPECS } from '../src/mcp-schema.js';
import { recordedJira } from './fixtures/jira-recorded.mjs';

export const SERVER_INFO = { name: 'shipwright', title: 'Shipwright', version: '2.2.1' };
export const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
export const INSTRUCTIONS =
  'Shipwright answers whether a Jira release can ship, deterministically. ' +
  'Use check-release-readiness for the verdict, list-release-blockers for what stands in the way, ' +
  'and explain-readiness-check to quote the exact rule behind a check. ' +
  'Every answer carries the SHA-256 of the snapshot it was computed from. Nothing here writes to Jira.';

const ERR = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
};

/**
 * @param {{request:Function, route:Function, log:Array, now?:()=>Date}} transport
 * @param {{now?:()=>Date}} [options] clock override. A recorded transport
 *   carries the clock of its recording, so replaying the fixture answers as of
 *   the day it was recorded; a live transport uses the wall clock.
 * @returns {{handle: (message:any)=>Promise<object|null>, listTools: ()=>Array}}
 */
export function createServer(transport, options = {}) {
  const gateway = createJiraGateway({
    request: transport.request,
    route: transport.route,
    now: options.now ?? transport.now,
  });
  const tools = makeTools({ gateway });

  function listTools() {
    return TOOL_SPECS.map((spec) => ({
      name: spec.name,
      title: spec.title,
      description: spec.description,
      inputSchema: spec.inputSchema,
      annotations: spec.annotations,
    }));
  }

  async function callTool(params) {
    const name = params?.name;
    const spec = TOOL_SPECS.find((t) => t.name === name);
    if (!spec) {
      return { error: { code: ERR.invalidParams, message: `Unknown tool "${name}".`, data: { available: TOOL_SPECS.map((t) => t.name) } } };
    }
    const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    transport.log.splice(0, transport.log.length);
    const started = process.hrtime.bigint();
    const result = await tools[spec.handler](args);
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    const text = JSON.stringify(result, null, 2);
    return {
      result: {
        content: [{ type: 'text', text }],
        structuredContent: result,
        isError: result?.ok === false,
        _meta: {
          'shipwright/elapsedMs': Number(ms.toFixed(2)),
          'shipwright/jiraRequests': transport.log.map((c) => c.path),
          'shipwright/payloadBytes': Buffer.byteLength(text, 'utf8'),
          'shipwright/payloadLimit': TOOL_RESULT_LIMIT,
        },
      },
    };
  }

  async function handle(message) {
    const { id, method, params } = message || {};
    switch (method) {
      case 'initialize': {
        const asked = params?.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOLS.includes(asked) ? asked : SUPPORTED_PROTOCOLS[0];
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false }, logging: {} },
            serverInfo: { ...SERVER_INFO },
            // MCP 2025-06-18 InitializeResult: instructions is a top-level field,
            // not part of Implementation (serverInfo). v2.1.0 nested it inside
            // serverInfo, where spec-following clients do not read it.
            instructions: INSTRUCTIONS,
          },
        };
      }
      case 'notifications/initialized':
      case 'notifications/cancelled':
        return null;
      case 'ping':
        return { jsonrpc: '2.0', id, result: {} };
      case 'tools/list':
        return { jsonrpc: '2.0', id, result: { tools: listTools() } };
      case 'tools/call': {
        const { result, error } = await callTool(params);
        return { jsonrpc: '2.0', id, ...(error ? { error } : { result }) };
      }
      default:
        return { jsonrpc: '2.0', id, error: { code: ERR.methodNotFound, message: `Method not found: ${method}` } };
    }
  }

  return { handle, listTools };
}

async function main() {
  const transport = recordedJira();
  const server = createServer(transport);
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

  for await (const line of rl) {
    if (!line.trim()) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch (err) {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: ERR.parse, message: 'Parse error' } })}\n`);
      continue;
    }
    const isNotification = message.id === undefined || message.id === null;
    try {
      const reply = await server.handle(message);
      if (reply && !isNotification) process.stdout.write(`${JSON.stringify(reply)}\n`);
    } catch (err) {
      process.stderr.write(`[shipwright-mcp] ${err?.stack || err}\n`);
      if (!isNotification) {
        process.stdout.write(
          `${JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: ERR.internal, message: String(err?.message || err) } })}\n`
        );
      }
    }
  }
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main().catch((err) => {
    process.stderr.write(`[shipwright-mcp] fatal ${err?.stack || err}\n`);
    process.exit(1);
  });
}
