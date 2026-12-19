import { asUser, asApp, route } from '@forge/api';
import { createJiraGateway } from './gateway.js';

/**
 * Wire the Forge runtime into the pure gateway. Keeping the two apart means
 * the gateway can be exercised with a fake response in tests.
 *
 * Forge rejects plain paths from requestJira, so every path is built with the
 * route tagged template (path-traversal protection and query encoding).
 *
 * The gateway is created per invocation, never kept in module scope. Forge runs
 * several installations of the app on the same process, and the runtime's rules
 * say tenant data must not survive between invocations. The story-points field
 * id this gateway caches is read from one tenant's Jira and would otherwise be
 * handed to the next tenant's request.
 */
export function forgeJiraGateway() {
  return createJiraGateway({
    route,
    request: requestJira,
  });
}

/**
 * Read Jira as the person using the app, and as the app itself when there is no
 * person: an automation rule or a scheduled agent has no user context, and a
 * tool that works on the page but throws for an agent is a tool nobody trusts.
 * Both paths are read-only: the app declares only read:jira-work.
 */
export async function requestJira(path, init) {
  try {
    return await asUser().requestJira(path, init);
  } catch (err) {
    if (!isMissingUserContext(err)) throw err;
    try {
      return await asApp().requestJira(path, init);
    } catch {
      throw err;
    }
  }
}

/**
 * @param {unknown} err
 * @returns {boolean} true when the failure is "no user on this invocation"
 */
export function isMissingUserContext(err) {
  const text = `${err?.name || ''} ${err?.message || ''} ${err?.code || ''}`;
  if (/permission|forbidden|unauthor|not.?found/i.test(text)) return false;
  return /no user|user context|without a user|asUser|userContext|USER_CONTEXT/i.test(text);
}

export { JiraError } from './gateway.js';
