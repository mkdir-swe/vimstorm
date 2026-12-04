/**
 * Which Chrome a sign-in opens in: each login Abe or an agent signs in to (an AWS SSO session, az,
 * GitHub, a source) maps to one of your browser profiles (`browser.logins`, yours on this machine),
 * so a sign-in's page lands in that profile's Abe Chrome, never whichever window was last in front.
 * A login with no mapping opens in the default browser, as before.
 *
 * A login's id: `aws:<sso-session>` (a legacy profile with no `sso_session` by its own name,
 * `aws:<profile>`), `az`, `github`, `source:<source id>`. The run browser stays `browser.default`.
 */
import { z } from 'zod';
import { macAwsLoginArgv, macAzLoginArgv } from '../logins';
import { type BrowserProfile, ProfileName } from './browser-profiles';

/** How long a run waits quietly for a sign-in it started before it goes to Needs you. */
export const SIGN_IN_WAIT_MS = 60_000;

const AWS_NAME = /^[\w.+@-]+$/;
const SOURCE_ID = /^[\w.-]+$/;

/** A login's id, as `browser.logins` keys it. */
export const LoginId = z
  .string()
  .refine(
    (id) =>
      id === 'az' ||
      id === 'github' ||
      (id.startsWith('aws:') && AWS_NAME.test(id.slice(4))) ||
      (id.startsWith('source:') && SOURCE_ID.test(id.slice(7))),
    'a login: aws:<sso-session>, az, github or source:<id>',
  );
export type LoginId = z.infer<typeof LoginId>;

/** `browser.logins`: each login's browser profile (by name). */
export const BrowserLogins = z.record(LoginId, ProfileName);
export type BrowserLogins = z.infer<typeof BrowserLogins>;

export const awsLoginId = (session: string): LoginId => `aws:${session}`;
export const sourceLoginId = (source: string): LoginId => `source:${source}`;

/** The browser profile `login` signs in with; null: none mapped (the default browser). */
export const browserOfLogin = (
  logins: BrowserLogins | null | undefined,
  login: LoginId | null,
): string | null => (login === null ? null : (logins?.[login] ?? null));

/**
 * The sites a login signs in on, whose sign-ins the profile it maps to keeps: an AWS SSO login's
 * start page, portal and device page (`awsapps.com`, `signin.aws`, `amazonaws.com`); az's
 * Microsoft sign-in; GitHub's; a source's own site where Abe knows it (else its profile names it).
 */
const LOGIN_SITES = {
  aws: ['awsapps.com', 'signin.aws', 'aws.amazon.com', 'amazonaws.com'],
  az: ['microsoftonline.com', 'microsoft.com', 'live.com', 'azure.com'],
  github: ['github.com'],
} as const;

const SOURCE_SITES: Readonly<Record<string, readonly string[]>> = {
  figma: ['figma.com'],
  sentry: ['sentry.io'],
};

export const loginSites = (login: LoginId): readonly string[] => {
  if (login === 'az' || login === 'github') return LOGIN_SITES[login];
  if (login.startsWith('aws:')) return LOGIN_SITES.aws;

  return SOURCE_SITES[login.slice('source:'.length)] ?? [];
};

/**
 * The sites whose sign-ins profile `name` keeps: those it names (`sites`) and those of every
 * login `browser.logins` maps to it. `undefined` when none are: every site's, as before.
 */
export const profileSites = (o: {
  name: string;
  profiles: readonly BrowserProfile[] | null | undefined;
  logins: BrowserLogins | null | undefined;
}): string[] | undefined => {
  const own = o.profiles?.find((p) => p.name === o.name)?.sites ?? [];
  const mapped = Object.entries(o.logins ?? {}).flatMap(([login, profile]) =>
    profile === o.name ? loginSites(login) : [],
  );
  const sites = [...new Set([...own, ...mapped])].sort();

  return sites.length === 0 ? undefined : sites;
};

type Section = { header: string; values: Map<string, string> };

const sectionsOf = (text: string): Section[] => {
  const out: Section[] = [];

  for (const line of text.split('\n')) {
    const h = /^\s*\[([^\]]+)\]\s*$/.exec(line)?.[1];
    const kv = /^\s*([\w-]+)\s*=\s*(.*?)\s*$/.exec(line);

    if (h !== undefined) out.push({ header: h.trim().replace(/\s+/g, ' '), values: new Map() });
    else if (kv?.[1] !== undefined && kv[2] !== undefined) out.at(-1)?.values.set(kv[1], kv[2]);
  }

  return out;
};

const profileName = (header: string): string | undefined =>
  header === 'default' ? 'default' : /^profile (.+)$/.exec(header)?.[1];

/** One AWS SSO login in `~/.aws/config`: its id, its session (null: a legacy profile) and profiles. */
export type AwsSsoLogin = { id: LoginId; session: string | null; profiles: string[] };

/**
 * Every SSO login the aws config names, in its order: each `[sso-session …]` with the profiles
 * that use it, then each legacy SSO profile (its own `sso_start_url`, no session) on its own.
 */
export const awsSsoLogins = (config: string): AwsSsoLogin[] => {
  const sections = sectionsOf(config);
  const sessions: AwsSsoLogin[] = sections.flatMap((s) => {
    const name = /^sso-session (.+)$/.exec(s.header)?.[1];

    return name === undefined || !AWS_NAME.test(name)
      ? []
      : [{ id: awsLoginId(name), session: name, profiles: [] }];
  });
  const legacy: AwsSsoLogin[] = [];

  for (const s of sections) {
    const profile = profileName(s.header);

    if (profile === undefined || !AWS_NAME.test(profile)) continue;
    const session = s.values.get('sso_session');

    if (session !== undefined) sessions.find((l) => l.session === session)?.profiles.push(profile);
    else if ((s.values.get('sso_start_url') ?? '') !== '')
      legacy.push({ id: awsLoginId(profile), session: null, profiles: [profile] });
  }

  return [...sessions, ...legacy];
};

/** The SSO login `profile` signs in with; null: no SSO profile of that name. */
export const awsLoginOfProfile = (config: string, profile: string): LoginId | null =>
  awsSsoLogins(config).find((l) => l.profiles.includes(profile))?.id ?? null;

/** The value of `--flag v` or `--flag=v` in `args`. */
const flagOf = (args: readonly string[], flag: string): string | undefined => {
  for (const [i, a] of args.entries()) {
    if (a === flag) return args[i + 1];
    if (a.startsWith(`${flag}=`)) return a.slice(flag.length + 1);
  }

  return undefined;
};

/** `args` contains `words` in a row. */
const hasRun = (args: readonly string[], words: readonly string[]): boolean =>
  args.some((_, i) => words.every((w, j) => args[i + j] === w));

/**
 * The login a command signs in to, from its argv as `ps` shows it (an interpreter and its script
 * first, like `python3 /opt/homebrew/bin/aws sso login --profile dev`): `aws sso login` by
 * `--sso-session`, else `--profile` (else `$AWS_PROFILE` as `awsProfile` gives it, else
 * `default`), its session read from the aws config; `az login` → `az`; `gh auth login` →
 * `github`. Null: none of these, or an aws profile the config does not sign in with SSO.
 */
export const loginOfCommand = (
  args: readonly string[],
  awsConfig: string,
  awsProfile?: string,
): LoginId | null => {
  const names = args.map((a) => a.split('/').at(-1) ?? a);

  if (hasRun(names, ['aws', 'sso', 'login']) || hasRun(args, ['sso', 'login'])) {
    const session = flagOf(args, '--sso-session');

    if (session !== undefined)
      return AWS_NAME.test(session) && awsSsoLogins(awsConfig).some((l) => l.session === session)
        ? awsLoginId(session)
        : null;

    return awsLoginOfProfile(awsConfig, flagOf(args, '--profile') ?? awsProfile ?? 'default');
  }
  if (hasRun(names, ['az', 'login']) || (names.includes('azure.cli') && args.includes('login')))
    return 'az';
  if (hasRun(names, ['gh', 'auth', 'login'])) return 'github';

  return null;
};

/**
 * Abe's opener, the one executable `$BROWSER` names (Python's webbrowser, az and gh hand it the
 * URL as its one argument and take no arguments of their own): in serve's `bin`, beside the `abe`
 * a session runs, so a sandboxed session may run it too.
 */
export const SIGN_IN_OPENER = 'abe-sign-in';

/** How long a sign-in tool serve started may wait on its browser step before it is stopped. */
export const SIGN_IN_TOOL_MS = 15 * 60_000;

/** A word for `/bin/sh`, single-quoted: nothing in it expanded. */
const shellWord = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * The opener's script: `abe login browser <url> --pid <the tool>` (its parent: the tool whose
 * login it is, read by serve), with the login Abe started it for (`$ABE_SIGN_IN`) and the shell's
 * `$AWS_PROFILE`; on `socket` unless the caller has its own (a session's). Abe not answering: the
 * page in the default browser (`fallback <url>`), never lost.
 */
export const signInOpenerScript = (o: {
  self: readonly string[];
  socket: string;
  fallback: readonly string[];
}): string =>
  [
    '#!/bin/sh',
    "# Abe's opener ($BROWSER): a sign-in's page in its login's browser profile.",
    'url=$1',
    'pid=$PPID',
    `[ -n "$ABE_SOCKET" ] || ABE_SOCKET=${shellWord(o.socket)}`,
    'export ABE_SOCKET',
    'set -- login browser "$url" --pid "$pid"',
    '[ -n "$ABE_SIGN_IN" ] && set -- "$@" --login "$ABE_SIGN_IN"',
    '[ -n "$AWS_PROFILE" ] && set -- "$@" --aws-profile "$AWS_PROFILE"',
    `${o.self.map(shellWord).join(' ')} "$@" && exit 0`,
    `exec ${o.fallback.map(shellWord).join(' ')} "$url"`,
    '',
  ].join('\n');

/**
 * The command that signs `login` in by itself, its browser step through `$BROWSER`: aws's SSO
 * login for `awsProfile` when named, else for the login's session (a legacy profile's own name);
 * az's browser login. Null: Abe runs no sign-in of its own for it (GitHub, a source, an aws login
 * the config does not name).
 */
export const loginSignInArgv = (
  login: LoginId,
  o: { awsConfig: string; awsProfile?: string | undefined; tenant?: string | undefined },
): readonly string[] | null => {
  if (login === 'az') return macAzLoginArgv(o.tenant);
  if (!login.startsWith('aws:')) return null;
  if (o.awsProfile !== undefined) return macAwsLoginArgv(o.awsProfile);
  const found = awsSsoLogins(o.awsConfig).find((l) => l.id === login);

  if (found === undefined) return null;
  if (found.session !== null) return ['aws', 'sso', 'login', '--sso-session', found.session];
  const [profile] = found.profiles;

  return profile === undefined ? null : macAwsLoginArgv(profile);
};
