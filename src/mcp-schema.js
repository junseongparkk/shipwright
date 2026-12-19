/**
 * The three agent tools, in one place.
 *
 * The manifest (`rovo:mcp.tools` → `action` modules) and the MCP server must
 * describe the same tools with the same arguments, or an agent will call a tool
 * with a field the function never reads. So the manifest is not the only
 * source: this module is, and `test/manifest.test.mjs` parses manifest.yml and
 * fails when the two drift apart.
 *
 * Names use hyphens because that is the action key Rovo and MCP clients see.
 */

const PROJECT_KEY = {
  type: 'string',
  description: 'The Jira project key to check, for example PAY.',
  minLength: 1,
  maxLength: 50,
};

const VERSION_ID = {
  type: 'string',
  description: 'The fix version id to check. Omit it to check all unresolved work in the project.',
  pattern: '^[0-9]{1,20}$',
};

const VERSION_NAME = {
  type: 'string',
  description: 'The readable name of that version, used in the answer.',
  maxLength: 200,
};

export const TOOL_SPECS = [
  {
    name: 'check-release-readiness',
    handler: 'checkReleaseReadiness',
    title: 'Check release readiness',
    description:
      "Run Shipwright's deterministic release readiness check and return the verdict, score, failing checks with issue keys, and the input hash.",
    inputSchema: {
      type: 'object',
      properties: { projectKey: PROJECT_KEY, versionId: VERSION_ID, versionName: VERSION_NAME },
      required: ['projectKey'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'list-release-blockers',
    handler: 'listReleaseBlockers',
    title: 'List release blockers',
    description:
      'List only what stands between a release and a green light, grouped by check, with the issue keys and reasons to open.',
    inputSchema: {
      type: 'object',
      properties: { projectKey: PROJECT_KEY, versionId: VERSION_ID, versionName: VERSION_NAME },
      required: ['projectKey'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'explain-readiness-check',
    handler: 'explainReadinessCheck',
    title: 'Explain a readiness check',
    description:
      'Explain how Shipwright measures a readiness check: the question it answers, its weight, and the exact rule it applies.',
    inputSchema: {
      type: 'object',
      properties: {
        checkId: {
          type: 'string',
          description:
            'One of blockers, dependencies, owners, movement, acceptance, estimates, scope, duesweep, subtasks, pullrequests. Omit for all.',
          maxLength: 40,
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

export const TOOL_NAMES = TOOL_SPECS.map((t) => t.name);

export function toolByName(name) {
  return TOOL_SPECS.find((t) => t.name === name) || null;
}

/**
 * The manifest's `action` module fields for one tool. Kept next to the schema
 * so the comparison test has something concrete to read.
 */
export function manifestView(spec) {
  return {
    key: spec.name,
    name: spec.title,
    description: spec.description,
    inputs: spec.inputSchema.properties,
    required: spec.inputSchema.required || [],
  };
}
