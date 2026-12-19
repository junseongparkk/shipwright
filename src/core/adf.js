/**
 * Tiny Atlassian Document Format (ADF) helpers.
 * Jira Cloud returns rich text as ADF JSON; these functions turn it into
 * plain text and detect acceptance-criteria style content without any AI.
 */

const AC_PATTERNS = [
  /acceptance\s*criteria/i,
  /acceptance\s*criteria\s*:/i,
  /\bAC\s*:/,
  /\bACs?\b\s*(?:are|is)?\s*(?:met|defined)?/i,
  /given\b[\s\S]{0,80}\bwhen\b[\s\S]{0,80}\bthen\b/i,
  /수용\s*기준/,
  /인수\s*기준/,
  /완료\s*조건/,
];

/**
 * Walk an ADF node and collect human-readable text.
 * @param {any} node
 * @returns {string}
 */
export function adfToText(node) {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(adfToText).join('');

  const parts = [];
  const type = node.type;

  if (type === 'text' && typeof node.text === 'string') {
    parts.push(node.text);
  }

  if (type === 'hardBreak') parts.push('\n');
  if (type === 'paragraph' || type === 'heading') parts.push('');

  if (type === 'listItem' || type === 'taskItem') parts.push('• ');

  if (Array.isArray(node.content)) {
    const inner = node.content.map(adfToText).join('');
    parts.push(inner);
    if (['paragraph', 'heading', 'listItem', 'taskItem', 'codeBlock', 'blockquote', 'tableRow'].includes(type)) {
      parts.push('\n');
    }
  }

  return parts.join('');
}

/**
 * True when the description contains an acceptance-criteria section or a task list.
 * This is a heuristic: it is labelled as such in the product.
 * @param {any} description ADF document
 * @returns {boolean}
 */
export function hasAcceptanceCriteria(description) {
  if (!description) return false;
  if (containsNodeType(description, 'taskList')) return true;
  const text = adfToText(description);
  return AC_PATTERNS.some((re) => re.test(text));
}

/**
 * @param {any} node
 * @param {string} wanted
 * @returns {boolean}
 */
function containsNodeType(node, wanted) {
  if (node == null) return false;
  if (Array.isArray(node)) return node.some((n) => containsNodeType(n, wanted));
  if (typeof node !== 'object') return false;
  if (node.type === wanted) return true;
  return containsNodeType(node.content, wanted);
}

/**
 * First non-empty lines of a description, for compact receipts.
 * @param {any} description
 * @param {number} max
 * @returns {string}
 */
export function descriptionExcerpt(description, max = 220) {
  const text = adfToText(description).replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}
