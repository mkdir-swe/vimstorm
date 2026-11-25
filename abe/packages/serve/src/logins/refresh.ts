/**
 * Runs never fail on an expired login: what a run needs signed in (an aws profile's keys, az) is
 * made so here, for that run. Not signed in, serve starts the login's sign-in itself
 * (`SignIns.start`, its page in the login's Chrome) and the run waits quietly up to
 * `SIGN_IN_WAIT_MS` with one short line (`SSO · finish in Chrome (work)`); signed in, it goes on.
 * Not done by then, the caller puts the run at Needs you with the reason this gives, and the
 * sign-in's landing (its tool signed in, else a sparse look every `pollMs`) is a promise the caller
 * resumes the run on. One sign-in per login at a time: every run waiting on it joins it. Nothing
 * is kept on disk: a serve started again never starts a sign-in it did not see asked.
 */
import {
  awsLoginOfProfile,
  type HandlersFor,
  type LOGIN_COMMANDS,
  LoginId,
  refused,
  repoLoginsReason,
  type RepoLoginRow,
  SIGN_IN_WAIT_MS,
} from '@abe/core';
import { type RepoLoginsCtx, repoLoginStatus } from './logins';
import { type SignIns } from './sign-in';

/** A profile's keys (`InstallRepo.awsCredentials`), or why not (an expired login). */
export type AwsKeys = { ok: true; env: Record<string, string> } | { ok: false; why: string };

/** How often a sign-in that went to Needs you is looked at again (aws read): sparse. */
export const SIGN_IN_POLL_MS = 60_000;

/** A sign-in a run waits on: its login, the profile asked, its browser profile, for whom. */
export type SignInWait = {
  login: LoginId;
  /** The aws profile it was asked for; null: az. */
  awsProfile: string | null;
  /** The browser profile its page opened in; null: the default browser. */
  browser: string | null;
  /** The run's quiet line while it waits (`SSO · finish in Chrome (work)`). */
  line: string;
  /** Who waits on it quietly, within the wait (a run's session): ids given. */
  for: readonly string[];
  /** Who waited past the wait: at Needs you until it lands. */
  late: readonly string[];
};

/**
 * What `ensure` found: signed in (now, or after the sign-in it started), or why not with the
 * sign-in still open (`landed` resolves once its login works; null: nothing to sign in to, as a
 * profile with no SSO login or no sign-ins here).
 */
export type Ensured =
  | { ok: true; signedIn: boolean }
  | { ok: false; why: string; login: LoginId | null; landed: Promise<void> | null };

export type KeysEnsured =
  | { ok: true; env: Record<string, string>; signedIn: boolean }
  | { ok: false; why: string; login: LoginId | null; landed: Promise<void> | null };

export type LoginRefreshOptions = {
  /** serve's sign-ins; none: nothing is signed in, a login not usable is said as before. */
  signIns: Pick<SignIns, 'start'> | undefined;
  /** The aws config's text (`$AWS_CONFIG_FILE`, else `~/.aws/config`); '' when unread. */
  awsConfig: () => string;
  /** A profile's keys now. */
  keys: (profile: string) => Promise<AwsKeys>;
  sleep: (ms: number) => Promise<void>;
  /** How long a run waits quietly (default `SIGN_IN_WAIT_MS`). */
  waitMs?: number;
  /** How often a late sign-in's login is looked at (default `SIGN_IN_POLL_MS`). */
  pollMs?: number;
};

/** What a login asked to be signed in needs: how to tell it works, and its sign-in's words. */
export type LoginAsk = {
  login: LoginId;
  awsProfile?: string;
  azureConfigDir?: string;
  /** The checkout it is asked at (its Layers name the browser profiles). */
  cwd?: string;
  /** Who waits (a run's session id): `lateFor` names its sign-in once past the wait. */
  for?: string;
  /** Its quiet line as it starts waiting, null once it stops (signed in, or past the wait). */
  said?: (line: string | null) => void;
  /**
   * False: no sign-in started for it (work serve picked up again at its start): past the wait at
   * once, its landing still watched, and Sign in again starts one.
   */
  start?: boolean;
  /** Whether the login works now. */
  works: () => Promise<boolean>;
};

/** Who asks, and where. */
export type Waiter = Pick<LoginAsk, 'cwd' | 'for' | 'said' | 'start'>;

export type LoginRefresh = {
  /** `ask.login` signed in: now, or after a sign-in serve starts and waits on up to the wait. */
  ensure: (ask: LoginAsk, why: string) => Promise<Ensured>;
  /** `profile`'s keys, signing in first when they are not given (`ensure`). */
  awsKeys: (profile: string, o?: Waiter) => Promise<KeysEnsured>;
  /** Sign in again (a Needs you's action): the login's sign-in started anew, or joined. */
  again: (login: LoginId) => boolean;
  /** The sign-in `who` waited on past the wait, still open: its login and landing; null: none. */
  lateFor: (who: string) => { login: LoginId; landed: Promise<void> } | null;
  waiting: () => readonly SignInWait[];
  close: () => void;
};

/** aws's words for a login that expired or is missing (ports' `awsFailure` reads the same). */
export const AWS_EXPIRED =
  /Token has expired|ExpiredToken|SSO session|sso login|Error loading SSO Token|Unable to locate credentials|InvalidClientTokenId/i;

/** The quiet line a run shows while it waits on a sign-in. */
export const signInLine = (login: LoginId, browser: string | null): string =>
  `${login === 'az' ? 'az' : 'SSO'} · finish in ${browser === null ? 'your browser' : `Chrome (${browser})`}`;

/** Why a run waits at Needs you once its sign-in is late. */
export const signInLate = (what: string, browser: string | null): string =>
  `${what} is not signed in yet: finish the sign-in in ${browser === null ? 'your browser' : `Chrome (${browser})`} and the run goes on by itself, or Sign in again`;

type Pending = {
  ask: Omit<LoginAsk, 'for' | 'said'>;
  browser: string | null;
  /** Each waiter, and whether it went past the wait. */
  for: Map<string, boolean>;
  landed: Promise<void>;
};

export const startLoginRefresh = (o: LoginRefreshOptions): LoginRefresh => {
  const waitMs = o.waitMs ?? SIGN_IN_WAIT_MS;
  const pollMs = o.pollMs ?? SIGN_IN_POLL_MS;
  const pending = new Map<LoginId, Pending>();
  /** Closed: no watch looks again. */
  const life = { closed: false };

  const waits = (): SignInWait[] =>
    [...pending.values()].map((p) => ({
      login: p.ask.login,
      awsProfile: p.ask.awsProfile ?? null,
      browser: p.browser,
      line: signInLine(p.ask.login, p.browser),
      for: [...p.for].filter(([, late]) => !late).map(([who]) => who),
      late: [...p.for].filter(([, late]) => late).map(([who]) => who),
    }));
  const started = (ask: Omit<LoginAsk, 'for' | 'said'>, again = false) => {
    const signIns = o.signIns;

    if (signIns === undefined) return undefined;

    return signIns.start({
      login: ask.login,
      ...(ask.awsProfile === undefined ? {} : { awsProfile: ask.awsProfile }),
      ...(ask.azureConfigDir === undefined ? {} : { azureConfigDir: ask.azureConfigDir }),
      ...(ask.cwd === undefined ? {} : { cwd: ask.cwd }),
      ...(again ? { again } : {}),
    });
  };

  /**
   * Resolves once the login works: looked at as its tool ends, then every `pollMs` (a sign-in
   * finished later, or one the person ran in Terminal). Never resolves once closed.
   */
  const watch = async (
    ask: Omit<LoginAsk, 'for' | 'said'>,
    done: Promise<unknown>,
  ): Promise<void> => {
    const tool = { ended: false };
    const first = done.then(
      () => {
        tool.ended = true;
      },
      () => {
        tool.ended = true;
      },
    );

    for (;;) {
      // its tool's end looked at once, at once; then only every `pollMs`
      await (tool.ended ? o.sleep(pollMs) : Promise.race([first, o.sleep(pollMs)]));
      if (life.closed) return new Promise(() => undefined);
      if (await ask.works().catch(() => false)) return;
    }
  };

  /** The sign-in for `ask.login`: the one going, else one started now (none when `start` is false). */
  const pendingFor = (ask: LoginAsk): Pending | undefined => {
    const had = pending.get(ask.login);

    if (had !== undefined) return had;
    if (o.signIns === undefined) return undefined;
    const run =
      ask.start === false
        ? { profile: null, done: new Promise<never>(() => undefined) }
        : started(ask);

    if (run === undefined) return undefined;
    const kept: Pending['ask'] = {
      login: ask.login,
      works: ask.works,
      ...(ask.awsProfile === undefined ? {} : { awsProfile: ask.awsProfile }),
      ...(ask.azureConfigDir === undefined ? {} : { azureConfigDir: ask.azureConfigDir }),
      ...(ask.cwd === undefined ? {} : { cwd: ask.cwd }),
    };
    const p: Pending = {
      ask: kept,
      browser: run.profile,
      for: new Map(),
      landed: watch(kept, run.done).then(() => {
        pending.delete(ask.login);
      }),
    };

    pending.set(ask.login, p);

    return p;
  };

  /** `ask.login`, known not to work, signed in: its sign-in waited on up to the wait. */
  const signedIn = async (ask: LoginAsk, why: string): Promise<Ensured> => {
    const p = pendingFor(ask);

    if (p === undefined) return { ok: false, why, login: ask.login, landed: null };
    if (ask.for !== undefined) p.for.set(ask.for, false);
    const inTime =
      ask.start === false
        ? false
        : await (async () => {
            ask.said?.(signInLine(ask.login, p.browser));
            const landed = await Promise.race([
              p.landed.then(() => true),
              o.sleep(waitMs).then(() => false),
            ]);

            ask.said?.(null);

            return landed;
          })();

    if (inTime) return { ok: true, signedIn: true };
    if (ask.for !== undefined) p.for.set(ask.for, true);

    return {
      ok: false,
      why: signInLate(
        ask.awsProfile === undefined
          ? `the ${ask.login} login`
          : `the aws login of ${ask.awsProfile}`,
        p.browser,
      ),
      login: ask.login,
      landed: p.landed,
    };
  };

  const ensure = async (ask: LoginAsk, why: string): Promise<Ensured> =>
    (await ask.works().catch(() => false)) ? { ok: true, signedIn: false } : signedIn(ask, why);

  const awsKeys: LoginRefresh['awsKeys'] = async (profile, at) => {
    const now = await o.keys(profile);

    if (now.ok) return { ...now, signedIn: false };
    const login = awsLoginOfProfile(o.awsConfig(), profile);

    if (login === null) return { ok: false, why: now.why, login: null, landed: null };
    const ensured = await signedIn(
      {
        login,
        awsProfile: profile,
        ...at,
        works: async () => (await o.keys(profile)).ok,
      },
      now.why,
    );

    if (!ensured.ok) return ensured;
    const keys = await o.keys(profile);

    return keys.ok
      ? { ...keys, signedIn: ensured.signedIn }
      : { ok: false, why: keys.why, login, landed: null };
  };

  return {
    ensure,
    awsKeys,
    again: (login) => {
      const p = pending.get(login);

      if (p === undefined) return false;
      // its page again while one runs; a new one once its tool gave up: the watch goes on
      started(p.ask, true);

      return true;
    },
    lateFor: (who) => {
      for (const p of pending.values())
        if (p.for.get(who) === true) return { login: p.ask.login, landed: p.landed };

      return null;
    },
    waiting: waits,
    close: () => {
      life.closed = true;
      pending.clear();
    },
  };
};

export type LoginRefreshCtx = { serve: { loginRefresh?: LoginRefresh | undefined } };

/** `abe login again`: a run's Needs you's Sign in again. */
export const refreshHandlers = () =>
  ({
    'login again': (args, ctx) => {
      const login = LoginId.safeParse(args.login);

      if (!login.success)
        return Promise.resolve(
          refused('bad-login', `${args.login}: a login is aws:<sso-session> or az`),
        );
      if (ctx.serve.loginRefresh?.again(login.data) !== true)
        return Promise.resolve(
          refused('no-sign-in', `no run waits on a sign-in to ${login.data} here`),
        );

      return Promise.resolve({ ok: true, data: { login: login.data } });
    },
  }) satisfies HandlersFor<Pick<typeof LOGIN_COMMANDS, 'login again'>, LoginRefreshCtx>;

/** A repo login serve can sign in itself: aws for a named profile, az. */
const signable = (n: RepoLoginRow): boolean =>
  (n.state === 'expired' || n.state === 'missing') &&
  (n.tool === 'az' || (n.tool === 'aws' && n.profile !== null));

/**
 * Why a launch in `repo` stops at Needs you over its `logins:` (`repoLoginsReason`), each expired
 * aws or az login of them signed in first by serve, waited on quietly: the reason left (null:
 * none), and the sign-ins left open when they are all it waits on (the run goes on once they land).
 */
export const repoLoginsSignedIn = async (
  ctx: RepoLoginsCtx & LoginRefreshCtx,
  repo: string,
  waiter: Waiter = {},
): Promise<{ reason: string | null; late: { login: LoginId; landed: Promise<void> } | null }> => {
  const read = await repoLoginStatus(ctx, repo);

  // serve keeping no logins at all is no reason to stop a run: nothing could be checked.
  if (!read.ok) return { reason: null, late: null };
  const refresh = ctx.serve.loginRefresh;
  const asked = read.data.needs.filter(signable);

  if (refresh === undefined || asked.length === 0)
    return { reason: repoLoginsReason(read.data), late: null };
  const at = { ...waiter, cwd: repo };
  const azWorks = async () => {
    const now = await repoLoginStatus(ctx, repo);

    return now.ok && now.data.needs.every((n) => n.tool !== 'az' || n.state === 'ok');
  };
  const ensured = await Promise.all(
    asked.map((n) =>
      n.tool === 'aws' && n.profile !== null
        ? refresh.awsKeys(n.profile, at)
        : refresh.ensure({ login: 'az', ...at, works: azWorks }, 'az is not signed in'),
    ),
  );
  const open = ensured.flatMap((e) =>
    !e.ok && e.landed !== null && e.login !== null
      ? [{ login: e.login, landed: e.landed, why: e.why }]
      : [],
  );
  const now = await repoLoginStatus(ctx, repo);
  const left = now.ok ? now.data.needs.filter((n) => n.state !== 'ok') : [];
  const said = now.ok ? repoLoginsReason(now.data) : null;
  const first = open[0];
  // every login it still waits on is a sign-in left open: on by itself once they land
  const late =
    first === undefined || left.length !== open.length
      ? null
      : {
          login: first.login,
          landed: Promise.all(open.map((l) => l.landed)).then(() => undefined),
        };

  return {
    reason: said === null ? null : [...open.map((l) => l.why), said].join('\n'),
    late,
  };
};
