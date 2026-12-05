/** Logins' rows of the command table: `abe login`. */
import { z } from 'zod';
import { command } from '../command';
import {
  LOGIN_TOOLS,
  LoginBrowserData,
  LoginData,
  LoginRestoreData,
  LoginStatusData,
  loginBrowserText,
  loginRestoreText,
  loginStatusText,
  loginText,
} from './logins';

/** `abe login again`: the login whose sign-in was started again. */
export const LoginAgainData = z.object({ login: z.string() });

/**
 * Where a sign-in Abe asked of you stands: `asked` (its login not signed in, nothing opened until
 * you press Sign in), `waiting` (opened: finish it in its Chrome), `late` (opened, past its wait
 * and not done), `landed` (signed in: what waited on it goes on).
 */
export const SIGN_IN_MOVES = ['asked', 'waiting', 'late', 'landed'] as const;
export type SignInMove = (typeof SIGN_IN_MOVES)[number];

/** A sign-in not landed yet: where it stands. */
export type SignInOpen = Exclude<SignInMove, 'landed'>;

/** A sign-in Abe asked of you and that has not landed (`abe login pending`, `login.signin`). */
export const PendingSignIn = z.object({
  /** Its login: `aws:<sso-session>`, `az`. */
  login: z.string(),
  state: z.enum(SIGN_IN_MOVES),
  /** The aws profile it was asked for; null: az, or none named. */
  awsProfile: z.string().nullable(),
  /** The browser profile its page opens in; null: the default browser. */
  browser: z.string().nullable(),
});
export type PendingSignIn = z.infer<typeof PendingSignIn>;

/** Where a sign-in's page opens, in words: `Chrome (work)`, else `your browser`. */
export const signInWhere = (browser: string | null): string =>
  browser === null ? 'your browser' : `Chrome (${browser})`;

/** `abe login pending`: the sign-ins Abe asked of you that have not landed. */
export const LoginPendingData = z.object({ signIns: z.array(PendingSignIn) });
export type LoginPendingData = z.infer<typeof LoginPendingData>;

const pendingText = (d: LoginPendingData): string =>
  d.signIns.length === 0
    ? 'no sign-in waits on you'
    : d.signIns
        .map((s) =>
          s.state === 'asked'
            ? `${s.login}: not signed in (abe login again ${s.login} opens its sign-in in ${signInWhere(s.browser)})`
            : `${s.login}: open in ${signInWhere(s.browser)}${s.state === 'late' ? ', past its wait' : ''}`,
        )
        .join('\n');

export const LOGIN_COMMANDS = {
  login: command({
    noun: 'login',
    summary:
      "sign in to a tool with its own device or browser login (it prints the URL and code to open locally), then store it in your login secret: on a box; az and aws also locally, for your boxes; on a local machine with no boxes the tool's own login alone, no aws; from inside a session, aws and az: abe serve signs in, its page in the login's browser profile",
    // A session's aws or az sign-in: serve runs it, outside the sandbox (`ctx.serve.signIns`).
    inSession: true,
    // The tool's own login runs in the client's terminal; a session's is sent to serve.
    only: 'client',
    args: {
      tool: {
        kind: 'positional',
        type: 'string',
        values: LOGIN_TOOLS,
        required: true,
        summary: 'the tool: github, claude, az or aws',
      },
      tenant: {
        kind: 'flag',
        type: 'string',
        summary: 'az only: the Entra tenant (id or domain) to sign in to',
      },
      profile: {
        kind: 'flag',
        type: 'string',
        summary:
          "aws only: the SSO profile to sign in to (a repo's logins: names it); locally it is stored for your boxes",
      },
    },
    result: LoginData,
    text: loginText,
  }),
  'login status': command({
    noun: 'login',
    verb: 'status',
    summary:
      'each login (github, claude, az) here: ok, expired, missing or unchecked (its tool could not run), and the secret keeping them; with --repo, the logins its logins: names (aws for its profile) and which are missing',
    // A Factory install's agent checks the repo's logins (never reads one).
    inSession: true,
    args: {
      repo: {
        kind: 'flag',
        type: 'string',
        summary: "a checkout: report against its logins: (its abe.yaml and the Layers')",
      },
    },
    result: LoginStatusData,
    text: loginStatusText,
  }),
  'login restore': command({
    noun: 'login',
    verb: 'restore',
    summary:
      'put your stored logins where their tools read them (a box does on start); a newer one here is kept and stored',
    inSession: false,
    args: {},
    result: LoginRestoreData,
    text: loginRestoreText,
  }),
  'login browser': command({
    noun: 'login',
    verb: 'browser',
    summary:
      "open a sign-in's page in the browser profile its login maps to (browser.logins), else your default browser: what $BROWSER runs for a sign-in Abe or an agent starts",
    // An agent's own `aws sso login` opens its page through it.
    inSession: true,
    args: {
      url: {
        kind: 'positional',
        type: 'string',
        required: true,
        summary: 'the sign-in page (http or https)',
      },
      login: {
        kind: 'flag',
        type: 'string',
        summary: 'the login it signs in to (aws:<sso-session>, az, github, source:<id>)',
      },
      pid: {
        kind: 'flag',
        type: 'number',
        summary: 'the tool that opened it: its command line names the login when --login does not',
      },
      awsProfile: {
        kind: 'flag',
        type: 'string',
        summary: "the tool's $AWS_PROFILE, for an aws sso login that names no profile",
      },
    },
    result: LoginBrowserData,
    text: loginBrowserText,
  }),
  'login again': command({
    noun: 'login',
    verb: 'again',
    summary:
      "open the sign-in Abe asked of you (the balloon's Sign in, a Needs you's Sign in again): its page in the login's browser profile, again when it is open; what waits on it goes on by itself once it lands",
    inSession: false,
    args: {
      login: {
        kind: 'positional',
        type: 'string',
        required: true,
        summary: 'the login asked: aws:<sso-session> or az',
      },
    },
    result: LoginAgainData,
    text: (d) => `signing in to ${d.login}: finish it in the browser`,
  }),
  'login pending': command({
    noun: 'login',
    verb: 'pending',
    summary:
      'the sign-ins Abe asked of you that have not landed: each login, whether its page is open, and the browser profile it opens in',
    inSession: false,
    args: {},
    result: LoginPendingData,
    text: pendingText,
  }),
};
