/**
 * The manifest is a contract with Forge and with the judges.
 *
 * Three things can go wrong quietly, and each one is a failed installation or a
 * bonus prize that is not awarded:
 *   - the manifest references a module or function that does not exist;
 *   - the tools an agent discovers differ from the actions the manifest
 *     declares (a name drift means a call the app cannot answer);
 *   - a rovo:skill directory does not satisfy the Agent Skills rules Forge
 *     validates at deploy time.
 * These tests read manifest.yml itself, plus the skill directory it points at.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import YAML from 'yaml';

import { TOOL_SPECS } from '../src/mcp-schema.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function manifest() {
  return YAML.parse(await readFile(path.join(root, 'manifest.yml'), 'utf8'));
}

test('the manifest parses and declares the modules the app talks about', async () => {
  const m = await manifest();
  assert.ok(m.modules['jira:globalPage'], 'the page module');
  assert.equal(m.modules['rovo:mcp'].length, 1, 'at most one rovo:mcp module is allowed');
  assert.ok(m.modules.action.length >= 1);
  assert.ok(m.modules.function.length >= 1);
  assert.deepEqual(m.permissions.scopes, ['read:jira-work'], 'the app reads Jira and nothing else');
});

test('every function reference resolves to a declared function', async () => {
  const m = await manifest();
  const functions = new Set(m.modules.function.map((f) => f.key));
  const page = m.modules['jira:globalPage'][0];
  assert.ok(functions.has(page.resolver.function));
  for (const action of m.modules.action) assert.ok(functions.has(action.function), action.key);
  for (const fn of m.modules.function) assert.match(fn.handler, /^index\.[A-Za-z0-9_]+$/, `${fn.key} points at an exported handler`);
});

test('the MCP module lists exactly the actions it claims, and each action is a valid Rovo action', async () => {
  const m = await manifest();
  const mcp = m.modules['rovo:mcp'][0];
  assert.ok(mcp.name.length <= 30, 'rovo:mcp.name is limited to 30 characters');
  assert.equal(mcp.name, 'Shipwright');
  const actions = new Map(m.modules.action.map((a) => [a.key, a]));
  assert.deepEqual(mcp.tools, TOOL_SPECS.map((t) => t.name), 'the module exposes the three tools, in order');
  for (const key of mcp.tools) {
    const action = actions.get(key);
    assert.ok(action, `${key} has an action module`);
    assert.match(key, /^[a-zA-Z0-9._-]+$/, 'action keys use the allowed characters');
    assert.ok(key.length < 64, 'a referenced action key stays under 64 characters');
    assert.ok(action.description.length <= 255, `${key} description fits the 255-character limit`);
    assert.ok(['GET', 'CREATE', 'UPDATE', 'DELETE', 'TRIGGER'].includes(action.actionVerb), `${key} declares a verb`);
    assert.equal(action.actionVerb, 'GET', `${key} only reads`);
    assert.ok(Object.keys(action.inputs || {}).length >= 1);
  }
});

test('the published tool schema and the manifest action inputs agree', async () => {
  const m = await manifest();
  const actions = new Map(m.modules.action.map((a) => [a.key, a]));
  for (const spec of TOOL_SPECS) {
    const action = actions.get(spec.name);
    assert.equal(action.name, spec.title, `${spec.name} title matches`);
    assert.equal(action.description, spec.description, `${spec.name} description matches the published schema`);
    const manifestInputs = Object.entries(action.inputs || {});
    assert.deepEqual(
      manifestInputs.map(([k]) => k).sort(),
      Object.keys(spec.inputSchema.properties).sort(),
      `${spec.name} takes the same argument names in both places`
    );
    for (const [key, input] of manifestInputs) {
      const published = spec.inputSchema.properties[key];
      const requiredInManifest = String(input.required) === 'true';
      const requiredInSchema = (spec.inputSchema.required || []).includes(key);
      assert.equal(requiredInSchema, requiredInManifest, `${spec.name}.${key} required flag matches`);
      assert.ok(published, `${spec.name}.${key} is published`);
      assert.ok(input.description && input.description.length > 10, `${spec.name}.${key} has a description an agent can use`);
      if (published.maxLength) assert.ok(input.description.length <= 255);
    }
  }
});

test('the skill module points at a directory that satisfies the Agent Skills rules', async () => {
  const m = await manifest();
  assert.equal(m.modules['rovo:skill'].length, 1);
  const skill = m.modules['rovo:skill'][0];
  const dir = path.join(root, skill.source.dir);
  const statInfo = await stat(dir);
  assert.ok(statInfo.isDirectory(), 'the skill directory exists');

  const raw = await readFile(path.join(dir, 'SKILL.md'), 'utf8');
  const [, frontmatter, ...body] = raw.split('---');
  const meta = YAML.parse(frontmatter);
  const dirName = path.basename(dir);

  assert.equal(meta.name, dirName, 'frontmatter name matches the directory name');
  assert.match(meta.name, /^[a-z0-9]+(-[a-z0-9]+)*$/, 'name is lowercase letters, numbers and single hyphens');
  assert.ok(meta.name.length >= 1 && meta.name.length <= 55, 'name fits the 55-character limit');
  assert.ok(meta.description.length >= 50 && meta.description.length <= 1024, 'description is long enough to be discoverable');
  assert.ok(!meta.compatibility || meta.compatibility.length <= 500);

  const allowed = String(meta['allowed-tools'] || '').split(/\s+/).filter(Boolean);
  const declared = skill.dependencies.tools;
  assert.deepEqual([...allowed].sort(), [...declared].sort(), 'allowed-tools lists exactly the declared tools');
  for (const tool of declared) {
    assert.ok(m.modules.action.some((a) => a.key === tool), `${tool} is an action in this app`);
    assert.ok(raw.includes(`\`${tool}\``), `${tool} is explained in the body`);
  }
  const bodyText = body.join('---');
  assert.ok(bodyText.trim().length > 800, 'the body carries real instructions, not a stub');
  assert.ok(bodyText.split('\n').length <= 500, 'the body stays under the 500-landing limit');
});
