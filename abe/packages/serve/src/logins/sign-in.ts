/**
 * Sign-ins in the right Chrome (`core/src/browser/sign-in.ts`): serve opens a sign-in's page in
 * the Abe Chrome of the browser profile its login maps to (`browser.logins`), and runs a login's
 * own sign-in (`aws sso login`, `az login`) itself, outside any sandbox, with its `$BROWSER` set
 * to Abe's opener, so the tool's page lands there too. One sign-in per login at a time.
 *
 * The opener (`SIGN_IN_OPENER` in serve's `bin`, written at start) runs `abe login browser <url>
 * --pid <the tool>`; a session gets it as `$BROWSER` too, so an agent's own `aws sso login` lands
 * in the same profile. Without `--login` the login is read off the tool's command line.
 */
import { resolve } from 'node:path';
import {
  browserOfLogin,
  type Chrome,
  type LOGIN_COMMANDS,
  LoginId,
  loginOfCommand,
  type HandlersFor,
  type Outcome,
  refused,
  SIGN_IN_TOOL_MS,
  loginSignInArgv,
  signInOpenerScript,
  type SignInTools,
} from '@abe/core';
import { writeSignInOpener } from '@abe/ports';
import { openProfile, profileFolder, type ProfileWatch } from '../browser';
import { type SettingsService } from '../layer/settings';

/** The environment that makes a tool's browser step go through Abe's opener. */
export type OpenerEnv = { BROWSER: string; ABE_SIGN_IN?: string };

/** A sign-in serve started: done when the tool ended, `landed` when it signed in. */
export type SignInRun = {
  login: LoginId;
  /** The browser profile its page opened in; null: the default browser. */
  profile: string | null;
  done: Promise<{ landed: boolean; why?: string }>;
};

export type SignIns = {
  /**
   * Opens `url` (a sign-in page) in `login`'s browser profile's Abe Chrome, brought to the
   * front, at the checkout `cwd` (its Layers name the profiles); no profile mapped (or no
   * login): the default browser.
   */
  open: (
    url: string,
    login: LoginId | null,
    cwd?: string,
  ) => Promise<Outcome<{ profile: string | null }>>;
  /**
   * Starts `login`'s sign-in (aws: `aws sso login --profile <awsProfile>`, else its session's;
   * az: `az login` in `azureConfigDir` when named), or joins the one running for it; `again`:
   * the running one's page opened again (Sign in again).
   */
  start: (o: {
    login: LoginId;
    awsProfile?: string;
    azureConfigDir?: string;
    /** az: the Entra tenant to sign in to (`az login --tenant`). */
    tenant?: string;
    cwd?: string;
    again?: boolean;
  }) => SignInRun;
  /** The sign-in running for `login`, if any. */
  running: (login: LoginId) => SignInRun | undefined;
  /** The browser profile `login`'s page opens in at `cwd` (its Layers'); null: the default browser. */
  browserOf: (login: LoginId, cwd?: string) => string | null;
  /** The env a sign-in tool or a session gets: `$BROWSER` the opener; `login` when Abe runs it. */
  openerEnv: (login?: LoginId) => OpenerEnv;
  /**
   * The login the tool `pid` signs in to, read off its command line (`loginOfCommand`, with the
   * aws config and its `$AWS_PROFILE`); null: none known, or it is gone.
   */
  loginOf: (pid: number, awsProfile?: string) => Promise<LoginId | null>;
};

export type SignInsOptions = {
  /** The opener's path (`$BROWSER`): written there now. */
  opener: string;
  /** How this abe is run (`selfArgv([])`): what the opener runs. */
  self: readonly string[];
  /** serve's socket: the opener's, unless its caller has its own (a session's). */
  socket: string;
  /** What opens a URL in the default browser, before it (`open`). */
  defaultBrowser: readonly string[];
  /** What a sign-in tool runs with: serve's own environment. */
  env: Readonly<Record<string, string | undefined>>;
  tools: SignInTools;
  settings: SettingsService | undefined;
  /** The Mac's Chrome; none: every page in the default browser. */
  chrome: Chrome | undefined;
  watch: ProfileWatch | undefined;
  /** Where the profiles are read when a caller names no checkout. */
  home: string;
};

const DEFAULT_BROWSER_MS = 10_000;

const lastLine = (text: string): string => text.trim().split('\n').at(-1)?.trim() ?? '';

export const openSignIns = (o: SignInsOptions): SignIns => {
  writeSignInOpener(
    o.opener,
    signInOpenerScript({ self: o.self, socket: o.socket, fallback: o.defaultBrowser }),
  );
  const runs = new Map<LoginId, SignInRun & { cwd: string | undefined }>();
  /** The page each running sign-in's tool opened last: what Sign in again opens. */
  const pages = new Map<LoginId, string>();
  const env: Record<string, string> = {};

  for (const [k, v] of Object.entries(o.env)) if (v !== undefined) env[k] = v;

  const profileOf = (login: LoginId | null, cwd: string | undefined): string | null =>
    o.settings === undefined
      ? null
      : browserOfLogin(o.settings.at(resolve(cwd ?? o.home)).values['browser.logins'], login);

  const openerEnv = (login?: LoginId): OpenerEnv => ({
    BROWSER: o.opener,
    ...(login === undefined ? {} : { ABE_SIGN_IN: login }),
  });

  const inDefault = async (url: string): Promise<Outcome<{ profile: null }>> => {
    const ran = await o.tools.run([...o.defaultBrowser, url], env, DEFAULT_BROWSER_MS);

    return ran.exit === 0
      ? { ok: true, data: { profile: null } }
      : refused('browser-failed', `the default browser did not open: ${lastLine(ran.stderr)}`);
  };

  const open: SignIns['open'] = async (url, login, cwd) => {
    if (login !== null && runs.has(login)) pages.set(login, url);
    const profile = profileOf(login, cwd);

    if (profile === null || o.chrome === undefined || o.settings === undefined)
      return inDefault(url);
    const dir = profileFolder(o.settings, cwd ?? o.home, profile);

    if (!dir.ok) return dir;
    const opened = await openProfile(
      { chrome: o.chrome, watch: o.watch },
      { name: profile, dir: dir.data, urls: [url], front: true },
    );

    return opened.ok ? { ok: true, data: { profile } } : opened;
  };

  const start: SignIns['start'] = (s) => {
    const had = runs.get(s.login);

    if (had !== undefined) {
      const page = pages.get(s.login);

      if (s.again === true && page !== undefined) void open(page, s.login, s.cwd ?? had.cwd);

      return had;
    }
    const profile = profileOf(s.login, s.cwd);
    const argv = loginSignInArgv(s.login, {
      awsConfig: o.tools.awsConfig(),
      ...(s.awsProfile === undefined ? {} : { awsProfile: s.awsProfile }),
      ...(s.tenant === undefined ? {} : { tenant: s.tenant }),
    });

    if (argv === null)
      return {
        login: s.login,
        profile,
        done: Promise.resolve({
          landed: false,
          why: `Abe runs no sign-in of its own for ${s.login}`,
        }),
      };
    const done = o.tools
      .run(
        argv,
        {
          ...env,
          ...openerEnv(s.login),
          AWS_PAGER: '',
          ...(s.azureConfigDir === undefined ? {} : { AZURE_CONFIG_DIR: s.azureConfigDir }),
        },
        SIGN_IN_TOOL_MS,
      )
      .then(
        (r) =>
          r.exit === 0
            ? { landed: true }
            : {
                landed: false,
                why: lastLine(r.stderr) || `${argv.slice(0, 3).join(' ')} exited ${r.exit}`,
              },
        (e: unknown) => ({
          landed: false,
          why: e instanceof Error ? e.message : `${argv.slice(0, 3).join(' ')} did not run`,
        }),
      )
      .finally(() => {
        runs.delete(s.login);
        pages.delete(s.login);
      });
    const run = { login: s.login, profile, done, cwd: s.cwd };

    runs.set(s.login, run);

    return run;
  };

  return {
    open,
    start,
    running: (login) => runs.get(login),
    browserOf: (login, cwd) => profileOf(login, cwd),
    openerEnv,
    loginOf: async (pid, awsProfile) => {
      const args = await o.tools.argsOf(pid);

      return args === undefined ? null : loginOfCommand(args, o.tools.awsConfig(), awsProfile);
    },
  };
};

export type SignInsCtx = {
  cwd: string;
  serve: { signIns?: SignIns | undefined };
};

const PAGE = /^https?:\/\/\S+$/i;

export const signInHandlers = () =>
  ({
    'login browser': async (args, ctx) => {
      const { signIns } = ctx.serve;

      if (signIns === undefined)
        return refused('no-sign-ins', 'this abe serve opens no sign-in pages (no browser here)');
      if (!PAGE.test(args.url)) return refused('usage', `${args.url} is no http(s) URL`, 2);
      const named = args.login === undefined ? undefined : LoginId.safeParse(args.login);

      if (named?.success === false)
        return refused('usage', `${args.login ?? ''}: ${named.error.issues[0]?.message}`, 2);
      const login =
        named?.data ??
        (args.pid === undefined ? null : await signIns.loginOf(args.pid, args.awsProfile));
      const opened = await signIns.open(args.url, login, ctx.cwd);

      return opened.ok ? { ok: true, data: { login, profile: opened.data.profile } } : opened;
    },
  }) satisfies HandlersFor<Pick<typeof LOGIN_COMMANDS, 'login browser'>, SignInsCtx>;
