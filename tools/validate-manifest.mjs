#!/usr/bin/env node
/**
 * Validate manifest.yml against Atlassian's own JSON schema.
 *
 * The schema is the same file `forge deploy` validates against, published in
 * the @forge/manifest package. Validating here does not prove the app deploys,
 * but it does catch the class of errors that fails a deploy at the last minute
 * (unknown module, bad property, missing required field, over-long string).
 *
 *   node tools/validate-manifest.mjs <path-to-manifest-schema.json> [manifest.yml]
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import Ajv from 'ajv';
import YAML from 'yaml';

const schemaPath = process.argv[2];
const manifestPath = process.argv[3] || 'manifest.yml';
if (!schemaPath) {
  console.error('usage: node tools/validate-manifest.mjs <manifest-schema.json> [manifest.yml]');
  process.exit(2);
}

const schema = JSON.parse(await readFile(schemaPath, 'utf8'));
const manifest = YAML.parse(await readFile(manifestPath, 'utf8'));

// `app.id` is written by `forge register`; validate with a placeholder ARI.
const candidate = structuredClone(manifest);
if (candidate.app && !candidate.app.id) {
  candidate.app.id = 'ari:cloud:ecosystem::app/00000000-0000-0000-0000-000000000000';
}

const ajv = new Ajv({ strict: false, allErrors: true, allowUnionTypes: true });
const validate = ajv.compile(schema);
const ok = validate(candidate);

if (ok) {
  console.log('MANIFEST VALID');
  console.log(`  modules: ${Object.keys(manifest.modules || {}).join(', ')}`);
  console.log(`  scopes: ${(manifest.permissions?.scopes || []).join(', ')}`);
  console.log(`  runtime: ${manifest.app?.runtime?.name}`);
} else {
  console.log('MANIFEST INVALID');
  for (const err of validate.errors) {
    console.log(`  ${err.instancePath || '/'} ${err.message} ${JSON.stringify(err.params)}`);
  }
}
process.exit(ok ? 0 : 1);
