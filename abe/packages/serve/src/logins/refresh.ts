/**
 * Runs never fail on an expired login: what a run needs signed in (an aws profile's keys, az) is
 * made so here, for that run. Not signed in, serve *asks* you to sign in (ADR 0044): nothing opens
 * by itself; the window's balloon (`login.signin` `asked`) offers Sign in, which opens the login's
 * page in its Chrome (`again`, `abe login again`). The run waits quietly up to `SIGN_IN_WAIT_MS`
 * with one short line (`SSO · waiting on your sign-in`); signed in by then, it goes on. Not, the
 * caller puts the run at Needs you with the reason this gives, and the sign-in's landing (its tool
 * signed in, else a sparse look every `pollMs`, which finds one done in Terminal too) is a promise
 * the caller resumes the run on. One sign-in per login at a time: every run waiting on it joins it.
 * Nothing is kept on disk: a serve started again asks anew only what its work meets again.
 *
 * The same sign-ins keep the logins in use fresh (`startLoginKeeper`: each one's own token read
 * every `LOGIN_KEEP_EVERY_MS`, which renews it while its login lasts, its sign-in asked once it no
 * longer works), answer a session's agent whose command met an expired login (`expired`), and
 * serve's own board reads that met az's (`signedInBoard`: they say az is not signed in, and are
 * read again once it lands). Every move of each is told (`moved`): asked, opened (`waiting`), past
 * its wait (`late`), landed.
 */
import {
  awsLoginOfProfile,
  type AbeEnv,
  type Board,
  type Boarded,
  boardOf,
  type BoardRef,
  boardSignInWords,
  expiredLoginOf,
  expiredLoginWords,
  type HandlersFor,
  type LOGIN_COMMANDS,
  LOGIN_KEEP_EVERY_MS,
  LoginId,
  loginNeeds,
  loginsToKeep,
  type PendingSignIn,
  refused,
  repoLoginsReason,
  type RepoLoginRow,
  SIGN_IN_WAIT_MS,
  type SignInOpen,
  signInWhere,
} from '@abe/core';
import { awsConfigText, azureFolderAt, type SettingsService } from '../layer/settings';
import { type RepoLoginsCtx, repoLoginStatus } from './logins';
import { type SignIns } from './sign-in';

/** A profile's keys (`InstallRepo.awsCredentials`), or why not (an expired login). */
export type AwsKeys = { ok: true; env: Record<string, string> } | { ok: false; why: string };

/** How often a sign-in not landed is looked at (aws read): sparse. */
export const SIGN_IN_POLL_MS = 60_000;

/** A sign-in asked of you: its login, the profile asked, its browser profile, for whom. */
export type SignInWait = {
  login: LoginId;
  /** Where it stands: asked (nothing open), opened (`waiting`), opened and past its wait. */
  state: SignInOpen;
  /** The aws profile it was asked for; null: az. */
  awsProfile: string | null;
  /** The browser profile its page opens in; null: the default browser. */
  browser: string | null;
  /** The run's quiet line while it waits (`SSO · waiting on your sign-in`). */
  line: string;
  /** Who waits on it quietly, within the wait (a run's session): ids given. */
  for: readonly string[];
  /** Who waited past the wait: at Needs you until it lands. */
  late: readonly string[];
};

/**
 * What `ensure` found: signed in (now, or after the sign-in it asked), or why not with the
 * sign-in still asked (`landed` resolves once its login works; null: nothing to sign in to, as a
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
  signIns: Pick<SignIns, 'start' | 'browserOf'> | undefined;
  /** The aws config's text (`$AWS_CONFIG_FILE`, else `~/.aws/config`); '' when unread. */
  awsConfig: () => string;
  /** A profile's keys now. */
  keys: (profile: string) => Promise<AwsKeys>;
  sleep: (ms: number) => Promise<void>;
  /** How long a run waits quietly (default `SIGN_IN_WAIT_MS`). */
  waitMs?: number;
  /** How often a sign-in's login is looked at (default `SIGN_IN_POLL_MS`). */
  pollMs?: number;
  /** A sign-in moved: asked, opened, past its wait, landed (`login.signin`). */
  moved?: (s: PendingSignIn) => void;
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
   * False: work serve picked up again at its start: past the wait at once (Needs you), its
   * sign-in asked all the same and its landing watched.
   */
  start?: boolean;
  /** Whether the login works now. */
  works: () => Promise<boolean>;
};

/** Who asks, and where. */
export type Waiter = Pick<LoginAsk, 'cwd' | 'for' | 'said' | 'start'>;

/** A login in use, to keep fresh: an aws profile's (by its keys), or one with its own check (az). */
export type Kept =
  | { awsProfile: string; cwd: string }
  | (Omit<LoginAsk, keyof Waiter | 'awsProfile'> & { cwd: string });

export type LoginRefresh = {
  /** `ask.login` signed in: now, or after a sign-in serve asks and waits on up to the wait. */
  ensure: (ask: LoginAsk, why: string) => Promise<Ensured>;
  /** `profile`'s keys, signing in first when they are not given (`ensure`). */
  awsKeys: (profile: string, o?: Waiter) => Promise<KeysEnsured>;
  /**
   * You asked to sign in (the balloon's Sign in, a Needs you's Sign in again): the login's sign-in
   * opened in its Chrome, its page again while its tool runs. False: none asked.
   */
  again: (login: LoginId) => boolean;
  /** The sign-in `who` waited on past the wait, not landed: its login and landing; null: none. */
  lateFor: (who: string) => { login: LoginId; landed: Promise<void> } | null;
  /**
   * `ask.login` known expired (a session's command said so): its sign-in asked, or joined, and
   * waited on as `ensure` does. Null: serve runs no sign-ins here.
   */
  expired: (
    ask: Kept & Waiter,
    why: string,
  ) => { login: LoginId; browser: string | null; ensured: Promise<Ensured> } | null;
  /**
   * A read of serve's own (the board's) met `ask.login` not signed in: its sign-in asked, or
   * joined, never waited on here: where it stands. Null: serve runs no sign-ins here.
   */
  reading: (
    ask: Omit<LoginAsk, keyof Waiter>,
  ) => { login: LoginId; browser: string | null; state: SignInOpen } | null;
  /**
   * Each login of `kept` looked at once (one per login; one already asked is left to its own
   * watch): its tool's read renews it, and one that no longer works is asked.
   */
  keep: (kept: readonly Kept[]) => Promise<void>;
  /** The sign-ins asked and not landed (`abe login pending`). */
  waiting: () => readonly SignInWait[];
  close: () => void;
};

/** aws's words for a login that expired or is missing (ports' `awsFailure` reads the same). */
export const AWS_EXPIRED =
  /Token has expired|ExpiredToken|SSO session|sso login|Error loading SSO Token|Unable to locate credentials|InvalidClientTokenId/i;

/** The quiet line a run shows while it waits on a sign-in asked of you. */
export const signInLine = (login: LoginId): string =>
  `${login === 'az' ? 'az' : 'SSO'} · waiting on your sign-in`;

/** Why a run waits at Needs you once its sign-in is late: nothing opens until you press. */
export const signInLate = (what: string, browser: string | null): string =>
  `${what} is not signed in: Sign in opens its sign-in in ${signInWhere(browser)}, and the run goes on by itself once it lands`;

type Pending = {
  ask: Omit<LoginAsk, 'for' | 'said' | 'start'>;
  browser: string | null;
  state: SignInOpen;
  /** Each waiter, and whether it went past the wait. */
  for: Map<string, boolean>;
  landed: Promise<void>;
  /** How many times it was opened: a wait or a tool of an older opening says nothing. */
  opened: number;
  /** The last opening's tool still runs. */
  toolRuns: boolean;
  /** Wakes its watch (a tool ended): looked at at once. */
  wake: () => void;
};

export const startLoginRefresh = (o: LoginRefreshOptions): LoginRefresh => {
  const waitMs = o.waitMs ?? SIGN_IN_WAIT_MS;
  const pollMs = o.pollMs ?? SIGN_IN_POLL_MS;
  const pending = new Map<LoginId, Pending>();
  /** Closed: no watch looks again. */
  const life = { closed: false };

  const told = (p: Pending, state: PendingSignIn['state']) =>
    o.moved?.({
      login: p.ask.login,
      state,
      awsProfile: p.ask.awsProfile ?? null,
      browser: p.browser,
    });
  const moveTo = (p: Pending, state: SignInOpen) => {
    p.state = state;
    told(p, state);
  };

  const waits = (): SignInWait[] =>
    [...pending.values()].map((p) => ({
      login: p.ask.login,
      state: p.state,
      awsProfile: p.ask.awsProfile ?? null,
      browser: p.browser,
      line: signInLine(p.ask.login),
      for: [...p.for].filter(([, late]) => !late).map(([who]) => who),
      late: [...p.for].filter(([, late]) => late).map(([who]) => who),
    }));

  /**
   * Resolves once the login works: looked at every `pollMs` (a sign-in finished later, or one the
   * person ran in Terminal), and at once as an opened sign-in's tool ends; one that gave up is
   * asked again. Never resolves once closed or let go.
   */
  const watch = async (p: Pending): Promise<void> => {
    let woke = Promise.withResolvers<undefined>();

    p.wake = () => {
      woke.resolve(undefined);
    };
    for (;;) {
      const ended = await Promise.race([
        woke.promise.then(() => true),
        o.sleep(pollMs).then(() => false),
      ]);

      if (ended) woke = Promise.withResolvers<undefined>();
      if (life.closed || pending.get(p.ask.login) !== p) return new Promise(() => undefined);
      if (await p.ask.works().catch(() => false)) return;
      // its tool gave up: asked again, the person opens it again
      if (ended && !p.toolRuns && p.state !== 'asked') moveTo(p, 'asked');
    }
  };

  /** The sign-in asked for `ask.login`: the one going, else one asked now. */
  const pendingFor = (ask: LoginAsk): Pending | undefined => {
    const had = pending.get(ask.login);

    if (had !== undefined) return had;
    if (o.signIns === undefined) return undefined;
    const kept: Pending['ask'] = {
      login: ask.login,
      works: ask.works,
      ...(ask.awsProfile === undefined ? {} : { awsProfile: ask.awsProfile }),
      ...(ask.azureConfigDir === undefined ? {} : { azureConfigDir: ask.azureConfigDir }),
      ...(ask.cwd === undefined ? {} : { cwd: ask.cwd }),
    };
    const p: Pending = {
      ask: kept,
      browser: o.signIns.browserOf(ask.login, ask.cwd),
      state: 'asked',
      for: new Map(),
      landed: Promise.resolve(),
      opened: 0,
      toolRuns: false,
      wake: () => undefined,
    };

    p.landed = watch(p).then(() => {
      pending.delete(ask.login);
      told(p, 'landed');
    });
    pending.set(ask.login, p);
    told(p, 'asked');

    return p;
  };

  /** You asked: `p`'s page opened (again while its tool runs), late once the wait passes. */
  const open = (p: Pending) => {
    const signIns = o.signIns;

    if (signIns === undefined) return;
    p.opened += 1;
    const n = p.opened;
    const run = signIns.start({
      login: p.ask.login,
      ...(p.ask.awsProfile === undefined ? {} : { awsProfile: p.ask.awsProfile }),
      ...(p.ask.azureConfigDir === undefined ? {} : { azureConfigDir: p.ask.azureConfigDir }),
      ...(p.ask.cwd === undefined ? {} : { cwd: p.ask.cwd }),
      again: true,
    });
    const ended = () => {
      if (p.opened !== n) return;
      p.toolRuns = false;
      p.wake();
    };

    p.toolRuns = true;
    p.browser = run.profile;
    moveTo(p, 'waiting');
    void run.done.then(ended, ended);
    void Promise.race([p.landed.then(() => true), o.sleep(waitMs).then(() => false)]).then(
      (landed) => {
        // landed is told as it lands; opened again since, its own wait counts
        if (landed || life.closed || p.opened !== n || p.state !== 'waiting') return;
        if (pending.get(p.ask.login) === p) moveTo(p, 'late');
      },
    );
  };

  /** `ask.login`, known not to work, signed in: its sign-in asked and waited on up to the wait. */
  const signedIn = async (ask: LoginAsk, why: string): Promise<Ensured> => {
    const p = pendingFor(ask);

    if (p === undefined) return { ok: false, why, login: ask.login, landed: null };
    if (ask.for !== undefined) p.for.set(ask.for, false);
    const inTime =
      ask.start === false
        ? false
        : await (async () => {
            ask.said?.(signInLine(ask.login));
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

  /** What `k` asks signed in: an aws profile's SSO login (by its keys), or `k` itself; null: none. */
  const askOf = (k: Kept & Waiter, config: string): LoginAsk | null => {
    if ('login' in k) return k;
    const { awsProfile: profile, ...waiter } = k;
    const login = awsLoginOfProfile(config, profile);

    return login === null
      ? null
      : { ...waiter, login, awsProfile: profile, works: async () => (await o.keys(profile)).ok };
  };

  const expired: LoginRefresh['expired'] = (k, why) => {
    const ask = askOf(k, o.awsConfig());

    if (o.signIns === undefined || ask === null) return null;
    const ensured = signedIn(ask, why);

    return { login: ask.login, browser: pending.get(ask.login)?.browser ?? null, ensured };
  };

  const reading: LoginRefresh['reading'] = (ask) => {
    const p = pendingFor(ask);

    return p === undefined ? null : { login: ask.login, browser: p.browser, state: p.state };
  };

  const keep: LoginRefresh['keep'] = async (kept) => {
    const config = o.awsConfig();
    const looked = new Set<LoginId>();
    const looks = kept.flatMap((k) => {
      const ask = askOf(k, config);

      if (ask === null || looked.has(ask.login) || pending.has(ask.login)) return [];
      looked.add(ask.login);

      return [ensure(ask, `${ask.login} is not signed in`)];
    });

    await Promise.all(looks);
  };

  return {
    ensure,
    awsKeys,
    expired,
    reading,
    keep,
    again: (login) => {
      const p = pending.get(login);

      if (p === undefined) return false;
      open(p);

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

/** `abe login again` (the balloon's Sign in, Sign in again) and `abe login pending`. */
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
          refused('no-sign-in', `no sign-in to ${login.data} is asked of you here`),
        );

      return Promise.resolve({ ok: true, data: { login: login.data } });
    },
    'login pending': (_, ctx) =>
      Promise.resolve({
        ok: true,
        data: {
          signIns: (ctx.serve.loginRefresh?.waiting() ?? []).map((w) => ({
            login: w.login,
            state: w.state,
            awsProfile: w.awsProfile,
            browser: w.browser,
          })),
        },
      }),
  }) satisfies HandlersFor<
    Pick<typeof LOGIN_COMMANDS, 'login again' | 'login pending'>,
    LoginRefreshCtx
  >;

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

export type LoginKeeper = {
  /** The logins in use looked at now (the timer does every `every` ms). */
  look: () => Promise<void>;
  close: () => void;
};

/**
 * Keeps the logins in use fresh: every `every` ms (default `LOGIN_KEEP_EVERY_MS`) the logins
 * `inUse` names are looked at (`LoginRefresh.keep`), one look at a time.
 */
export const startLoginKeeper = (o: {
  refresh: LoginRefresh;
  inUse: () => Promise<readonly Kept[]>;
  every?: number;
}): LoginKeeper => {
  let looking: Promise<void> | undefined;
  const look = () =>
    (looking ??= o
      .inUse()
      .then((kept) => o.refresh.keep(kept))
      .catch(() => undefined)
      .finally(() => {
        looking = undefined;
      }));
  const timer = setInterval(() => void look(), o.every ?? LOGIN_KEEP_EVERY_MS);

  return {
    look,
    close: () => {
      clearInterval(timer);
    },
  };
};

/** How az's login is checked in a folder (`$AZURE_CONFIG_DIR`; undefined: serve's own). */
export type AzWorks = (azureConfigDir: string | undefined) => Promise<boolean>;

/** az's login folder at `repo`, as a sign-in and a check are given it; undefined: az's own. */
const azDirAt = (settings: SettingsService, repo: string): string | undefined =>
  azureFolderAt(settings, repo).dir ?? undefined;

/**
 * The logins the checkout `repo` uses, to keep fresh (core's `loginsToKeep`): az when its board is
 * on Azure DevOps or its `logins:` names az (and serve can check az), and the aws profiles of its
 * `logins:`, `box.profile` and the environments `abe run` and its agents reach (dev, and those on
 * for agents).
 */
export const keptAt = (
  o: {
    settings: SettingsService;
    azWorks: AzWorks | undefined;
    awsConfig: string;
  },
  repo: string,
): Kept[] => {
  const values = o.settings.at(repo).values;
  const facts = o.settings.facts(repo);
  const needs = loginNeeds(values.logins);
  const board = boardOf(values.board);
  const envs: readonly AbeEnv[] = ['dev', ...facts.agentEnvs];
  const kept = loginsToKeep({
    az:
      o.azWorks !== undefined &&
      ((board.ok && board.board.provider === undefined) || needs.some((n) => n.tool === 'az')),
    awsProfiles: [
      ...needs.map((n) => (n.tool === 'aws' ? n.profile : null)),
      facts.boxProfile,
      ...envs.map((e) => values.credentials[e]?.awsProfile),
    ],
    awsConfig: o.awsConfig,
  });
  const azWorks = o.azWorks;

  return kept.flatMap((k): Kept[] => {
    if (k.awsProfile !== null) return [{ awsProfile: k.awsProfile, cwd: repo }];
    if (azWorks === undefined) return [];
    const dir = azDirAt(o.settings, repo);

    return [
      {
        login: k.login,
        cwd: repo,
        ...(dir === undefined ? {} : { azureConfigDir: dir }),
        works: () => azWorks(dir),
      },
    ];
  });
};

/** A session whose agent's command met an expired login, and what serve does once it is late. */
export type ExpiredSession = {
  id: string;
  /** Its checkout (its settings) and where its agent works. */
  repo: string;
  /** Its quiet line while it waits (a run's), null once it stops. */
  said?: (line: string | null) => void;
  /** Past the wait: its Needs you, cleared by itself once `late.landed`. */
  late: (why: string, late: { login: LoginId; landed: Promise<void> }) => void;
  /** Signed in within the wait: its agent, told to end its turn, is told to go on. */
  landed: (login: LoginId) => void;
};

/**
 * A tool hook's payload (PostToolUse / PostToolUseFailure) read for a login its Bash command met
 * expired (core's `expiredLoginOf`): serve asks you for that login's sign-in (or joins the one
 * asked) and gives the words its agent is told beside the result (`expiredLoginWords`: the person
 * was asked, it is told when it lands); none: undefined.
 * An aws command that names no profile takes the checkout's own when it uses one SSO login.
 */
export const expiredInSession = (
  o: {
    refresh: LoginRefresh | undefined;
    settings: SettingsService | undefined;
    azWorks: AzWorks | undefined;
  },
  session: ExpiredSession,
  payload: unknown,
): string | undefined => {
  const e = expiredLoginOf(payload);

  if (e === null) return undefined;
  const config = o.settings === undefined ? '' : awsConfigText(o.settings);
  const theirs =
    o.settings === undefined
      ? []
      : keptAt({ settings: o.settings, azWorks: o.azWorks, awsConfig: config }, session.repo);
  const ownAws = theirs.flatMap((k) => ('login' in k ? [] : [k.awsProfile]));
  const profile =
    e.tool === 'aws' ? (e.profile ?? (ownAws.length === 1 ? (ownAws[0] ?? null) : null)) : null;
  const said = e.tool === 'aws' ? { tool: 'aws' as const, profile } : e;
  const waiter: Waiter = {
    cwd: session.repo,
    for: session.id,
    ...(session.said === undefined ? {} : { said: session.said }),
  };
  const azWorks = o.azWorks;
  const kept = ((): (Kept & Waiter) | null => {
    if (e.tool === 'az') {
      // its own az folder there, whether or not the checkout's board reads through az
      const dir = o.settings === undefined ? undefined : azDirAt(o.settings, session.repo);

      return azWorks === undefined
        ? null
        : {
            login: 'az',
            ...(dir === undefined ? {} : { azureConfigDir: dir }),
            works: () => azWorks(dir),
            ...waiter,
            cwd: session.repo,
          };
    }

    return profile === null ? null : { awsProfile: profile, ...waiter, cwd: session.repo };
  })();
  const asked =
    kept === null
      ? null
      : (o.refresh?.expired(kept, `the ${e.tool} login expired in session ${session.id}`) ?? null);

  if (asked === null) return expiredLoginWords(said, { asked: false });
  void asked.ensured.then((ensured) => {
    if (ensured.ok) session.landed(asked.login);
    else if (ensured.landed !== null && ensured.login !== null)
      session.late(ensured.why, { login: ensured.login, landed: ensured.landed });
  });

  return expiredLoginWords(said, { asked: true });
};

/** A board read's refusal as its az sign-in stands: asked of you, open, past its wait. */
const SIGN_IN_CODES = {
  asked: 'sign-in-asked',
  waiting: 'signing-in',
  late: 'not-signed-in',
} as const satisfies Record<SignInOpen, string>;

/**
 * The board as serve reads it (ADR 0044): a call the port refused `az-login` (az's login expired
 * or missing) asks you for az's sign-in, or joins the one asked (`LoginRefresh.reading`, in the az
 * folder the board reads with), and answers `sign-in-asked` until you open it, `signing-in` while
 * it is open, `not-signed-in` past its wait; `moved` tells each move and its landing, and the
 * reader reads again. Every call goes to the port first, so one after the login landed (or signed
 * in in Terminal) reads as ever. No sign-ins here: as the port.
 */
export const signedInBoard = (
  board: Board,
  o: {
    refresh: () => LoginRefresh | undefined;
    azWorks: () => AzWorks | undefined;
    /** The az folder a read of `b` signs in (serve's own `$AZURE_CONFIG_DIR` first); default the board's. */
    azDir?: (b: BoardRef) => string | undefined;
  },
): Board => {
  const via = async <T>(b: BoardRef, call: Promise<Boarded<T>>): Promise<Boarded<T>> => {
    const got = await call;

    if (got.ok || got.error.code !== 'az-login') return got;
    const refresh = o.refresh();
    const azWorks = o.azWorks();

    if (refresh === undefined || azWorks === undefined) return got;
    const dir = o.azDir === undefined ? b.azureConfigDir : o.azDir(b);
    const at = refresh.reading({
      login: 'az',
      ...(dir === undefined ? {} : { azureConfigDir: dir }),
      works: () => azWorks(dir),
    });

    if (at === null) return got;

    return {
      ok: false,
      error: { code: SIGN_IN_CODES[at.state], message: boardSignInWords(at.state, at.browser) },
    };
  };

  return {
    list: (b, query) => via(b, board.list(b, query)),
    currentSprint: (b) => via(b, board.currentSprint(b)),
    changes: (b, since) => via(b, board.changes(b, since)),
    show: (b, id) => via(b, board.show(b, id)),
    image: (b, url) => via(b, board.image(b, url)),
    comment: (b, id, markdown) => via(b, board.comment(b, id, markdown)),
    tag: (b, id, change) => via(b, board.tag(b, id, change)),
    move: (b, id, state) => via(b, board.move(b, id, state)),
    assign: (b, id, who) => via(b, board.assign(b, id, who)),
    members: (b) => via(b, board.members(b)),
    me: (b) => via(b, board.me(b)),
    create: (b, card) => via(b, board.create(b, card)),
    attach: (b, id, file) => via(b, board.attach(b, id, file)),
    write: (b, id, text) => via(b, board.write(b, id, text)),
  };
};
