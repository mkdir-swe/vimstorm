/**
 * A sign-in's words for you: the login named, where its page opens. Screens import it alone
 * (`@abe/core/sign-in-words`).
 */

/** A login named for you: `az login`, `AWS SSO login corp`. */
export const loginName = (login: string): string =>
  login.startsWith('aws:') ? `AWS SSO login ${login.slice(4)}` : `${login} login`;

/** Where a sign-in's page opens, in words: `Chrome (work)`, else `your browser`. */
export const signInWhere = (browser: string | null): string =>
  browser === null ? 'your browser' : `Chrome (${browser})`;
