/**
 * Canonical JSON: the same value always produces the same string.
 *
 * Object keys are sorted, undefined members are dropped, array order is kept
 * (issue order is part of what was read), and numbers are written without
 * locale or exponent surprises. Two snapshots that describe the same Jira
 * state therefore hash to the same value on any machine.
 */

export function canonical(value) {
  return stringify(value);
}

function stringify(value) {
  if (value === null || value === undefined) return 'null';
  const type = typeof value;
  if (type === 'number') return Number.isFinite(value) ? normalizeNumber(value) : 'null';
  if (type === 'boolean') return value ? 'true' : 'false';
  if (type === 'string') return JSON.stringify(value);
  if (type === 'bigint') return JSON.stringify(value.toString());
  if (Array.isArray(value)) return `[${value.map((item) => stringify(item)).join(',')}]`;
  if (type === 'object') {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stringify(value[key])}`).join(',')}}`;
  }
  return 'null';
}

function normalizeNumber(n) {
  if (Object.is(n, -0)) return '0';
  return String(n);
}
