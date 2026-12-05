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
import {
  entraBlock,
  macAwsLoginArgv,
  macAzLoginArgv,
  signInWhere,
  type SignInOpen,
} from '../logins';
import { type BrowserProfile, ProfileName } from './browser-profiles';

/** How long a run waits quietly for a sign-in asked of you before it goes to Needs you. */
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

/**
 * How often serve looks at the logins in use (the checkouts in view and those of live sessions):
 * each look is the tool's own token read, which renews an access token from its refresh token
 * while the login lasts; one that no longer works gets its sign-in then, not when an agent hits it.
 */
export const LOGIN_KEEP_EVERY_MS = 10 * 60_000;

/** A login serve keeps fresh: az, or the SSO login of an aws profile (one profile per login). */
export type KeptLogin = { login: LoginId; awsProfile: string | null };

/**
 * The logins a checkout uses, to keep fresh: az when its board or `logins:` reads through az, and
 * the SSO login of each aws profile it names (its `logins:`, `box.profile`, the environments its
 * agents reach), once per login, by the first profile naming it. A profile with keys of its own
 * (no SSO) has nothing to renew.
 */
export const loginsToKeep = (o: {
  az: boolean;
  awsProfiles: readonly (string | null | undefined)[];
  awsConfig: string;
}): KeptLogin[] => {
  const aws = new Map<LoginId, string>();

  for (const profile of o.awsProfiles) {
    if (profile === null || profile === undefined || profile === '') continue;
    const login = awsLoginOfProfile(o.awsConfig, profile);

    if (login !== null && !aws.has(login)) aws.set(login, profile);
  }

  return [
    ...(o.az ? [{ login: 'az', awsProfile: null }] : []),
    ...[...aws].map(([login, awsProfile]) => ({ login, awsProfile })),
  ];
};

/** An expired login a tool's output says: az, or aws on the profile its command named (or none). */
export type ExpiredLogin = { tool: 'az' } | { tool: 'aws'; profile: string | null };

/**
 * az's words for a login that needs a sign-in again: no account, a refresh token expired or
 * revoked, Conditional Access asking to sign in again, and Abe's own board saying az's token was
 * refused. Entra blocking the sign-in itself (`entraBlock`) is not one: signing in cannot help.
 */
const AZ_EXPIRED =
  /Please run 'az login'|AADSTS(?:700082|700084|50173|50076|50078|50079|70043|50132|50133)(?!\d)|Interactive authentication is needed|refused the token from az|no Azure DevOps token from az/i;

/**
 * aws's words for an SSO login whose session ended (its refresh token too): never a profile's own
 * keys refused, which no sign-in renews.
 */
const AWS_SSO_EXPIRED =
  /Token has expired and refresh failed|Error loading SSO Token|Error when retrieving token from sso|SSO session associated with this profile has (?:expired|been invalidated)/i;

/** Commands that only read or print text: an expiry's words in their output are a file's. */
const READERS = new Set([
  'cat',
  'head',
  'tail',
  'less',
  'grep',
  'rg',
  'sed',
  'awk',
  'jq',
  'find',
  'ls',
  'echo',
  'printf',
  'wc',
  'git',
]);

/** The aws profile a command names (`--profile p`, `--profile=p`, `AWS_PROFILE=p`), if any. */
const profileIn = (command: string): string | null =>
  /(?:--profile[ =]|\bAWS_PROFILE=)['"]?([\w.+@-]+)/.exec(command)?.[1] ?? null;

const ShellOutput = z.looseObject({
  stdout: z.string().optional(),
  stderr: z.string().optional(),
});

/** A tool hook's payload (PostToolUse / PostToolUseFailure), as far as an expiry is read off it. */
const ToolHook = z.looseObject({
  tool_name: z.string(),
  tool_input: z.looseObject({ command: z.string() }),
  tool_response: z.unknown().optional(),
  error: z.string().optional(),
});

/**
 * The login a Bash call's output says expired (a PostToolUse's `tool_response`, a
 * PostToolUseFailure's `error`), with the aws profile its command named; null: none, another tool,
 * or a command that only reads text.
 */
export const expiredLoginOf = (payload: unknown): ExpiredLogin | null => {
  const hook = ToolHook.safeParse(payload);

  if (!hook.success || hook.data.tool_name !== 'Bash') return null;
  const command = hook.data.tool_input.command.trim();
  const first = command.split(/\s+/)[0] ?? '';

  if (READERS.has(first)) return null;
  const response = hook.data.tool_response;
  const shell = ShellOutput.safeParse(response);
  const output = [
    typeof response === 'string' ? response : '',
    shell.success ? (shell.data.stdout ?? '') : '',
    shell.success ? (shell.data.stderr ?? '') : '',
    hook.data.error ?? '',
  ].join('\n');

  if (AWS_SSO_EXPIRED.test(output)) return { tool: 'aws', profile: profileIn(command) };
  if (AZ_EXPIRED.test(output) && entraBlock(output) === undefined) return { tool: 'az' };

  return null;
};

/** The command a session's agent waits on a login's sign-in with (it joins the one open). */
const loginCommand = (e: ExpiredLogin): string =>
  e.tool === 'az'
    ? 'abe login az'
    : `abe login aws --profile ${e.profile ?? '<the profile the command used>'}`;

const loginWhat = (e: ExpiredLogin): string =>
  e.tool === 'az' ? 'az' : `aws${e.profile === null ? '' : ` (${e.profile})`}`;

/**
 * What a session's agent is told once a command of its own met an expired login (the hook's
 * additional context): Abe asked the person to sign in (`asked`: a balloon in the window, nothing
 * opened until they press it), so the agent ends its turn saying so and is told when the sign-in
 * lands, then runs the command again. Not asked (no sign-ins here): `abe login` signs it in.
 */
export const expiredLoginWords = (e: ExpiredLogin, o: { asked: boolean }): string =>
  o.asked
    ? `Abe: the ${loginWhat(e)} login expired, and Abe asked the person to sign in to it again. End your turn saying the ${loginWhat(e)} sign-in waits on them: Abe tells you when it lands, and then you run the failed command again. Never run az login, aws sso login or abe login yourself.`
    : `Abe: the ${loginWhat(e)} login expired. Run \`${loginCommand(e)}\`: it waits up to a minute for the sign-in to land; signed in, run the failed command again.`;

/** What a session waiting at its turn is told once the sign-in it was told of landed. */
export const signedInWords = (login: LoginId): string =>
  `Abe: the ${login === 'az' ? 'az' : login} login is signed in now: run again what failed on it, and go on.`;

/** A login named for you: `az login`, `AWS SSO login corp`. */
export const loginName = (login: LoginId): string =>
  login.startsWith('aws:') ? `AWS SSO login ${login.slice(4)}` : `${login} login`;

/**
 * What a board read says once az's login stopped it: az is not signed in and Sign in opens its
 * sign-in in `browser` (`asked`; null: the default browser), its sign-in is open there and the
 * cards are read again once it lands (`waiting`), or that sign-in is past its wait (`late`).
 */
export const boardSignInWords = (state: SignInOpen, browser: string | null): string => {
  const where = signInWhere(browser);

  if (state === 'asked')
    return `az is not signed in: Sign in opens its sign-in in ${where} (abe login again az)`;

  return state === 'late'
    ? `az is not signed in yet: finish its sign-in in ${where}, or sign in again (abe login again az)`
    : `signing in to az: finish it in ${where}, and the cards are read again once it lands`;
};
