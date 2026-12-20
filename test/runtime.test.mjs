/**
 * Runtime behaviour that only shows up once the app is deployed.
 *
 * Two things here are contracts with the Forge runtime rather than with Jira:
 * an invocation must not leave tenant data behind, and a tool call that comes
 * from an automation (no user) must still be able to read.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { isMissingUserContext } from '../src/jira.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('only a missing user context is retried as the app', () => {
  // Retried: the invocation has no person behind it.
  assert.equal(isMissingUserContext(new Error('No user context is available')), true);
  assert.equal(isMissingUserContext(new Error('requestJira called without a user')), true);
  assert.equal(isMissingUserContext({ name: 'UserContextError', message: 'x' }), true);
  assert.equal(isMissingUserContext({ code: 'USER_CONTEXT_REQUIRED', message: 'nope' }), true);

  // Not retried: a real answer from Jira, or a bug. Retrying would hide it.
  assert.equal(isMissingUserContext(new Error('Forbidden: missing permission read:jira-work')), false);
  assert.equal(isMissingUserContext(new Error('Issue does not exist or you do not have permission to see it')), false);
  assert.equal(isMissingUserContext(new Error('Request failed with status code 403')), false);
  assert.equal(isMissingUserContext(new Error('TypeError: undefined is not a function')), false);
  assert.equal(isMissingUserContext(null), false);
});

test('no gateway or tool set is kept at module scope, so no tenant data outlives an invocation', async () => {
  const source = await readFile(path.join(root, 'src', 'index.js'), 'utf8');
  assert.doesNotMatch(source, /^const\s+gateway\s*=/m, 'the gateway is created per invocation');
  assert.doesNotMatch(source, /^const\s+tools\s*=/m, 'the tools are created per invocation');
  assert.match(source, /forgeJiraGateway\(\)/, 'each handler builds its own gateway');
  assert.match(source, /function safeTool\(method, payload\)/, 'MCP handlers go through one per-call path');
  assert.equal((source.match(/forgeJiraGateway\(\)/g) || []).length, 4, 'bootstrap, listVersions, runCheck and the MCP path each build one');
});

test('a knowledge of the field cache stays inside one gateway', async () => {
  const source = await readFile(path.join(root, 'src', 'gateway.js'), 'utf8');
  assert.match(source, /let pointsFieldCache;/, 'the cache lives in the gateway closure');
  assert.doesNotMatch(source, /^let\s+pointsFieldCache/m, 'and not at module scope');
});
