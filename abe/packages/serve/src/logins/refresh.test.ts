/**
 * A run's login made usable at its interface (`startLoginRefresh`): a fake aws (profiles signed in
 * or not), fake sign-ins (each one the person opened finished by the row) and a fake timeline for
 * the wait and the sparse look. Nothing opens until the row presses Sign in (`again`). Nothing here
 * reads `~/.aws` or opens a browser.
 */
import { describe, expect, test } from 'bun:test';
import {
  type Board,
  type Boarded,
  boardSignInWords,
  type LoginId,
  type SignInOpen,
} from '@abe/core';
import { type LoginRefresh, signedInBoard, signInLate, startLoginRefresh } from './refresh';

const CONFIG = `[sso-session corp]
sso_start_url = https://corp.awsapps.com/start

[profile dev]
sso_session = corp

[profile test]
sso_session = corp

[profile keys]
region = eu-north-1
`;

const WAIT = 60_000;
const POLL = 30_000;

type Started = { login: LoginId; awsProfile?: string; cwd?: string; again?: boolean };

/** A fake world: aws, sign-ins, a timeline. */
const world = (o: { signIns?: boolean; signedIn?: readonly string[] } = {}) => {
  const signedIn = new Set(o.signedIn ?? []);
  const started: Started[] = [];
  /** Each sign-in's moves as told (`login.signin`). */
  const moved: string[] = [];
  const ends: ((r: { landed: boolean }) => void)[] = [];
  let now = 0;
  const timers: { at: number; done: () => void }[] = [];
  const refresh: LoginRefresh = startLoginRefresh({
    signIns:
      o.signIns === false
        ? undefined
        : {
            start: (ask) => {
              started.push({
                login: ask.login,
                ...(ask.awsProfile === undefined ? {} : { awsProfile: ask.awsProfile }),
                ...(ask.cwd === undefined ? {} : { cwd: ask.cwd }),
                ...(ask.again === undefined ? {} : { again: ask.again }),
              });

              return {
                login: ask.login,
                profile: 'work',
                done: new Promise((done) => ends.push(done)),
              };
            },
            browserOf: () => 'work',
          },
    awsConfig: () => CONFIG,
    keys: (profile) =>
      Promise.resolve(
        signedIn.has(profile)
          ? { ok: true, env: { AWS_ACCESS_KEY_ID: `id-${profile}` } }
          : { ok: false, why: `${profile} gave no credentials (its login expired?)` },
      ),
    sleep: (ms) => new Promise((done) => timers.push({ at: now + ms, done })),
    waitMs: WAIT,
    pollMs: POLL,
    moved: (m) => {
      // what the window's balloon names it by
      expect([m.awsProfile, m.browser]).toEqual([m.login === 'az' ? null : 'dev', 'work']);
      moved.push(`${m.login} ${m.state}`);
    },
  });
  const settle = async () => {
    for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0));
  };

  return {
    refresh,
    started,
    moved,
    settle,
    /** The opened sign-in's tool signs in (its profiles too), or ends without. */
    finish: async (landed: boolean, ...profiles: string[]) => {
      for (const p of profiles) signedIn.add(p);
      for (const end of ends.splice(0)) end({ landed });
      await settle();
    },
    /** The person signs in in Terminal: no tool of serve's says so. */
    signIn: (profile: string) => signedIn.add(profile),
    advance: async (ms: number) => {
      now += ms;
      for (const t of timers.filter((x) => x.at <= now)) {
        timers.splice(timers.indexOf(t), 1);
        t.done();
      }
      await settle();
    },
  };
};

type W = ReturnType<typeof world>;

const LATE = signInLate('the aws login of dev', 'work');
const LINE = 'SSO · waiting on your sign-in';

/** The person presses Sign in (the balloon's, Sign in again): `abe login again`. */
const press = async (w: W, login: LoginId = 'aws:corp') => {
  expect(w.refresh.again(login)).toBe(true);
  await w.settle();
};

describe('a run’s aws keys, its sign-in asked when they expired: nothing opens until you press', () => {
  const rows: {
    name: string;
    world?: Parameters<typeof world>[0];
    /** The profile asked; default `dev`. */
    profile?: string;
    /** What happens while the run waits. */
    meanwhile?: (w: W) => Promise<void>;
    /** What it answered, its `landed` as whether the sign-in is left asked. */
    keys: Record<string, unknown>;
    started: Started[];
    /** The lines `said` got: its line as it waited, null once it stopped. */
    said?: (string | null)[];
    moved?: string[];
  }[] = [
    {
      name: 'signed in: keys at once, nothing asked',
      world: { signedIn: ['dev'] },
      keys: { ok: true, env: { AWS_ACCESS_KEY_ID: 'id-dev' }, signedIn: false },
      started: [],
    },
    {
      name: 'expired, nothing pressed: asked, nothing opened; past the wait Needs you, still asked',
      meanwhile: (w) => w.advance(WAIT),
      keys: { ok: false, why: LATE, login: 'aws:corp', landed: true },
      started: [],
      said: [LINE, null],
      moved: ['aws:corp asked'],
    },
    {
      name: 'Sign in pressed within the wait, finished in Chrome: looked at as its tool ends, the run goes on',
      meanwhile: async (w) => {
        await w.advance(20_000);
        await press(w);
        await w.finish(true, 'dev');
      },
      keys: { ok: true, env: { AWS_ACCESS_KEY_ID: 'id-dev' }, signedIn: true },
      started: [{ login: 'aws:corp', awsProfile: 'dev', cwd: '/r', again: true }],
      said: [LINE, null],
      moved: ['aws:corp asked', 'aws:corp waiting', 'aws:corp landed'],
    },
    {
      name: 'signed in in Terminal within the wait: the sparse look finds it, nothing opened',
      meanwhile: async (w) => {
        w.signIn('dev');
        await w.advance(POLL);
      },
      keys: { ok: true, env: { AWS_ACCESS_KEY_ID: 'id-dev' }, signedIn: true },
      started: [],
      said: [LINE, null],
      moved: ['aws:corp asked', 'aws:corp landed'],
    },
    {
      name: 'a profile with no SSO login: said as before, nothing to sign in to',
      profile: 'keys',
      keys: {
        ok: false,
        why: 'keys gave no credentials (its login expired?)',
        login: null,
        landed: false,
      },
      started: [],
    },
    {
      name: 'no sign-ins here: said as before',
      world: { signIns: false },
      keys: {
        ok: false,
        why: 'dev gave no credentials (its login expired?)',
        login: 'aws:corp',
        landed: false,
      },
      started: [],
    },
  ];

  for (const row of rows)
    test(row.name, async () => {
      const w = world(row.world);
      const profile = row.profile ?? 'dev';
      const said: (string | null)[] = [];
      const asked = w.refresh.awsKeys(profile, {
        cwd: '/r',
        for: 'run-1',
        said: (l) => said.push(l),
      });

      await w.settle();
      await row.meanwhile?.(w);
      const got = await asked;
      const { landed, ...rest } = got.ok ? { ...got, landed: undefined } : got;
      const shown: Record<string, unknown> = {
        ...rest,
        ...(landed === undefined ? {} : { landed: landed !== null }),
      };

      expect(shown).toEqual(row.keys);
      expect(w.started).toEqual(row.started);
      expect(said).toEqual(row.said ?? []);
      expect(w.moved).toEqual(row.moved ?? []);
    });
});

describe('a late sign-in lands later: the run resumes by itself', () => {
  const rows: { name: string; lands: (w: W) => Promise<void> }[] = [
    {
      name: 'Sign in again pressed, finished in Chrome',
      lands: async (w) => {
        await press(w);
        await w.finish(true, 'dev');
      },
    },
    {
      name: 'opened, its tool gave up: asked again; the person signed in in Terminal, the sparse look finds it',
      lands: async (w) => {
        await press(w);
        await w.finish(false);
        expect(w.refresh.waiting()[0]?.state).toBe('asked');
        w.signIn('dev');
        await w.advance(POLL);
      },
    },
  ];

  for (const row of rows)
    test(row.name, async () => {
      const w = world();
      const asked = w.refresh.awsKeys('dev', { for: 'run-1' });

      await w.settle();
      await w.advance(WAIT);
      const got = await asked;

      if (got.ok || got.landed === null) throw new Error('expected a late sign-in');
      let resumed = false;

      void got.landed.then(() => {
        resumed = true;
      });
      expect(w.refresh.waiting()).toEqual([
        {
          login: 'aws:corp',
          state: 'asked',
          awsProfile: 'dev',
          browser: 'work',
          line: LINE,
          for: [],
          late: ['run-1'],
        },
      ]);
      await row.lands(w);
      expect(resumed).toBe(true);
      expect(w.refresh.waiting()).toEqual([]);
    });
});

test('two runs on one SSO session join one sign-in; Sign in opens it, again its page again', async () => {
  const w = world();
  const a = w.refresh.awsKeys('dev', { for: 'run-1' });
  const b = w.refresh.awsKeys('test', { for: 'run-2' });

  await w.settle();
  expect(w.started).toEqual([]);
  expect(w.moved).toEqual(['aws:corp asked']);
  await press(w);
  await press(w);
  expect(w.refresh.again('az')).toBe(false);
  expect(w.started).toEqual([
    { login: 'aws:corp', awsProfile: 'dev', again: true },
    { login: 'aws:corp', awsProfile: 'dev', again: true },
  ]);
  await w.finish(true, 'dev', 'test');
  expect((await a).ok && (await b).ok).toBe(true);
});

test('work picked up at serve’s start: asked, late at once, resumed when it lands', async () => {
  const w = world();
  const got = await w.refresh.awsKeys('dev', { for: 'run-1', start: false });

  if (got.ok || got.landed === null) throw new Error('expected a late sign-in');
  expect(w.started).toEqual([]);
  expect(w.moved).toEqual(['aws:corp asked']);
  expect(w.refresh.lateFor('run-1')?.login).toBe('aws:corp');
  let resumed = false;

  void got.landed.then(() => {
    resumed = true;
  });
  await press(w);
  expect(w.started).toEqual([{ login: 'aws:corp', awsProfile: 'dev', again: true }]);
  w.signIn('dev');
  await w.advance(POLL);
  expect(resumed).toBe(true);
});

test('az: asked, signed in by its own sign-in once pressed, as aws is', async () => {
  const w = world();
  let az = false;
  const asked = w.refresh.ensure(
    { login: 'az', works: () => Promise.resolve(az) },
    'az is not signed in',
  );

  await w.settle();
  expect(w.started).toEqual([]);
  await press(w, 'az');
  az = true;
  await w.finish(true);
  expect(await asked).toEqual({ ok: true, signedIn: true });
  expect(w.started).toEqual([{ login: 'az', again: true }]);
  expect(w.moved).toEqual(['az asked', 'az waiting', 'az landed']);
});

describe('the logins in use kept fresh: one look per login, asked once one no longer works', () => {
  const az = (works: boolean) => ({
    login: 'az',
    cwd: '/r',
    works: () => Promise.resolve(works),
  });
  const rows: {
    name: string;
    world?: Parameters<typeof world>[0];
    /** A sign-in already asked before the look. */
    before?: (w: W) => void;
    kept: Parameters<LoginRefresh['keep']>[0];
    moved: string[];
  }[] = [
    {
      name: 'all signed in: their reads renew them, nothing asked',
      world: { signedIn: ['dev', 'test'] },
      kept: [{ awsProfile: 'dev', cwd: '/r' }, { awsProfile: 'test', cwd: '/s' }, az(true)],
      moved: [],
    },
    {
      name: 'expired: one sign-in asked per login, az’s too, nothing opened',
      kept: [{ awsProfile: 'dev', cwd: '/r' }, { awsProfile: 'test', cwd: '/s' }, az(false)],
      moved: ['az asked', 'aws:corp asked'],
    },
    {
      name: 'a login already asked is left to its own watch: not asked again',
      before: (w) => void w.refresh.awsKeys('dev', { for: 'run-1' }),
      kept: [{ awsProfile: 'test', cwd: '/r' }],
      moved: ['aws:corp asked'],
    },
    {
      name: 'a profile with its own keys: nothing to sign in to',
      kept: [{ awsProfile: 'keys', cwd: '/r' }],
      moved: [],
    },
  ];

  for (const row of rows)
    test(row.name, async () => {
      const w = world(row.world);

      row.before?.(w);
      await w.settle();
      const looked = w.refresh.keep(row.kept);

      await w.settle();
      await w.advance(WAIT);
      await looked;
      expect(w.started).toEqual([]);
      expect(w.moved).toEqual(row.moved);
    });
});

describe('a session’s command met an expired login: its sign-in asked at once, joined, asked again once its tool gave up', () => {
  test('asked at once with its browser, nothing opened; late past the wait, its landing given', async () => {
    const w = world();
    const said: (string | null)[] = [];
    const asked = w.refresh.expired(
      { awsProfile: 'dev', cwd: '/r', for: 's-1', said: (l) => said.push(l) },
      'expired',
    );

    expect(asked?.login).toBe('aws:corp');
    expect(asked?.browser).toBe('work');
    expect(w.started).toEqual([]);
    await w.settle();
    await w.advance(WAIT);
    const got = await asked?.ensured;

    expect(got?.ok === false && got.landed !== null).toBe(true);
    expect(w.refresh.lateFor('s-1')?.login).toBe('aws:corp');
    expect(said).toEqual([LINE, null]);
  });

  test('a second meets it: joined; opened and its tool gave up: asked again, a third joins that', async () => {
    const w = world();

    w.refresh.expired({ awsProfile: 'dev', cwd: '/r', for: 's-1' }, 'expired');
    w.refresh.expired({ awsProfile: 'test', cwd: '/r', for: 's-2' }, 'expired');
    await w.settle();
    await press(w);
    await w.finish(false);
    w.refresh.expired({ awsProfile: 'dev', cwd: '/r', for: 's-3' }, 'expired');
    expect(w.started).toEqual([{ login: 'aws:corp', awsProfile: 'dev', cwd: '/r', again: true }]);
    expect(w.moved).toEqual(['aws:corp asked', 'aws:corp waiting', 'aws:corp asked']);
  });

  test.each<[string, Parameters<typeof world>[0], string]>([
    ['no sign-ins here', { signIns: false }, 'dev'],
    ['a profile with no SSO login', {}, 'keys'],
  ])('%s: none asked', (_, o, profile) => {
    const w = world(o);

    expect(w.refresh.expired({ awsProfile: profile, cwd: '/r' }, 'expired')).toBeNull();
    expect(w.moved).toEqual([]);
  });
});

describe('serve’s own board reads that met az’s login: its sign-in asked, said, read again once it lands', () => {
  /** A fake board: each call answers as az stands (`ok`: you, else refused with that code). */
  const fakeBoard = (az: { now: 'ok' | 'az-login' | 'auth' }): Board => {
    const answer = <T>(data: T): Promise<Boarded<T>> =>
      Promise.resolve(
        az.now === 'ok'
          ? { ok: true, data }
          : { ok: false, error: { code: az.now, message: 'no Azure DevOps token from az' } },
      );
    const no = <T>(): Promise<Boarded<T>> =>
      Promise.resolve({ ok: false, error: { code: 'unsupported', message: 'not in this fake' } });

    return {
      list: no,
      currentSprint: no,
      changes: no,
      show: no,
      image: no,
      comment: no,
      tag: no,
      move: no,
      assign: no,
      members: no,
      me: () => answer({ name: 'Ada', email: 'ada@example.com' }),
      create: no,
      attach: no,
      write: no,
    };
  };
  /** Each sign-in code's state, as its words are said. */
  const STATES = new Map<string, SignInOpen>([
    ['sign-in-asked', 'asked'],
    ['signing-in', 'waiting'],
    ['not-signed-in', 'late'],
  ]);
  const rows: {
    name: string;
    world?: Parameters<typeof world>[0];
    /** How az answers the first read (`az-login` default); signed in, it answers. */
    az?: 'ok' | 'az-login' | 'auth';
    /** What happens between the two reads. */
    meanwhile?: (w: W, az: { now: 'ok' | 'az-login' | 'auth' }) => Promise<void>;
    /** Each read's answer: `ok`, else its code. */
    reads: [string, string];
    started: Started[];
    moved: string[];
  }[] = [
    {
      name: 'signed in: read as ever, nothing asked',
      az: 'ok',
      reads: ['ok', 'ok'],
      started: [],
      moved: [],
    },
    {
      name: 'expired: its sign-in asked (az’s folder), nothing opened, the read says so; one meanwhile joins it',
      reads: ['sign-in-asked', 'sign-in-asked'],
      started: [],
      moved: ['az asked'],
    },
    {
      name: 'Sign in pressed: its page opened, the read says it signs in',
      meanwhile: (w) => press(w, 'az'),
      reads: ['sign-in-asked', 'signing-in'],
      started: [{ login: 'az', again: true }],
      moved: ['az asked', 'az waiting'],
    },
    {
      name: 'opened, past the wait: not signed in, said once',
      meanwhile: async (w) => {
        await press(w, 'az');
        await w.advance(WAIT);
      },
      reads: ['sign-in-asked', 'not-signed-in'],
      started: [{ login: 'az', again: true }],
      moved: ['az asked', 'az waiting', 'az late'],
    },
    {
      name: 'finished in Chrome: landed is said, the read again reads',
      meanwhile: async (w, az) => {
        await press(w, 'az');
        az.now = 'ok';
        await w.finish(true);
      },
      reads: ['sign-in-asked', 'ok'],
      started: [{ login: 'az', again: true }],
      moved: ['az asked', 'az waiting', 'az landed'],
    },
    {
      name: 'Sign in again past the wait: its page anew, waited on anew',
      meanwhile: async (w) => {
        await press(w, 'az');
        await w.advance(WAIT);
        await press(w, 'az');
      },
      reads: ['sign-in-asked', 'signing-in'],
      started: [
        { login: 'az', again: true },
        { login: 'az', again: true },
      ],
      moved: ['az asked', 'az waiting', 'az late', 'az waiting'],
    },
    {
      name: 'no sign-ins here: the port’s refusal as it was',
      world: { signIns: false },
      reads: ['az-login', 'az-login'],
      started: [],
      moved: [],
    },
    {
      name: 'a refusal no sign-in fixes: the port’s, nothing asked',
      az: 'auth',
      reads: ['auth', 'auth'],
      started: [],
      moved: [],
    },
  ];

  for (const row of rows)
    test(row.name, async () => {
      const w = world(row.world);
      const az = { now: row.az ?? 'az-login' };
      const board = signedInBoard(fakeBoard(az), {
        refresh: () => w.refresh,
        azWorks: () => () => Promise.resolve(az.now === 'ok'),
      });
      const ref = { organization: 'https://dev.azure.com/o', project: 'P', team: 'T', types: [] };
      const read = async () => {
        const got = await board.me(ref);

        if (got.ok) return 'ok';
        // its words as core says them, the browser the sign-in opens in
        const state = STATES.get(got.error.code);

        if (state !== undefined) expect(got.error.message).toBe(boardSignInWords(state, 'work'));

        return got.error.code;
      };
      const first = await read();

      await w.settle();
      await row.meanwhile?.(w, az);
      const second = await read();

      expect([first, second]).toEqual(row.reads);
      expect(w.started).toEqual(row.started);
      expect(w.moved).toEqual(row.moved);
    });
});
