/**
 * A run's login made usable at its interface (`startLoginRefresh`): a fake aws (profiles signed in
 * or not), fake sign-ins (each started one finished by the row) and a fake timeline for the wait
 * and the sparse look. Nothing here reads `~/.aws` or opens a browser.
 */
import { describe, expect, test } from 'bun:test';
import { type Board, type Boarded, boardSignInWords, type LoginId } from '@abe/core';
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
const POLL = 60_000;

type Started = { login: LoginId; awsProfile?: string; cwd?: string; again?: boolean };

/** A fake world: aws, sign-ins, a timeline. */
const world = (o: { signIns?: boolean; signedIn?: readonly string[] } = {}) => {
  const signedIn = new Set(o.signedIn ?? []);
  const started: Started[] = [];
  /** What the sign-ins serve's own reads wait on said as they moved. */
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
    moved: (login, state) => moved.push(`${login} ${state}`),
  });
  const settle = async () => {
    for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0));
  };

  return {
    refresh,
    started,
    moved,
    settle,
    /** The tool signs in (its profiles too), or ends without. */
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

describe('a run’s aws keys, signing in when they expired', () => {
  const rows: {
    name: string;
    world?: Parameters<typeof world>[0];
    /** The profile asked; default `dev`. */
    profile?: string;
    /** What happens while the run waits. */
    meanwhile?: (w: W) => Promise<void>;
    /** What it answered, its `landed` as whether the sign-in is left open. */
    keys: Record<string, unknown>;
    started: Started[];
    /** The lines `said` got: its line as it waited, null once it stopped. */
    said?: (string | null)[];
  }[] = [
    {
      name: 'signed in: keys at once, no sign-in',
      world: { signedIn: ['dev'] },
      keys: { ok: true, env: { AWS_ACCESS_KEY_ID: 'id-dev' }, signedIn: false },
      started: [],
    },
    {
      name: 'expired, finished in Chrome within the wait: the run goes on',
      meanwhile: async (w) => {
        await w.advance(20_000);
        await w.finish(true, 'dev');
      },
      keys: { ok: true, env: { AWS_ACCESS_KEY_ID: 'id-dev' }, signedIn: true },
      started: [{ login: 'aws:corp', awsProfile: 'dev', cwd: '/r' }],
      said: ['SSO · finish in Chrome (work)', null],
    },
    {
      name: 'expired, not finished in the wait: Needs you, the sign-in left open',
      meanwhile: (w) => w.advance(WAIT),
      keys: { ok: false, why: LATE, login: 'aws:corp', landed: true },
      started: [{ login: 'aws:corp', awsProfile: 'dev', cwd: '/r' }],
      said: ['SSO · finish in Chrome (work)', null],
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
    });
});

describe('a late sign-in lands later: the run resumes by itself', () => {
  const rows: { name: string; lands: (w: W) => Promise<void> }[] = [
    {
      name: 'finished in Chrome after the wait',
      lands: (w) => w.finish(true, 'dev'),
    },
    {
      name: 'the tool gave up, the person signed in in Terminal: the sparse look finds it',
      lands: async (w) => {
        await w.finish(false);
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
          awsProfile: 'dev',
          browser: 'work',
          line: 'SSO · finish in Chrome (work)',
          for: [],
          late: ['run-1'],
        },
      ]);
      await row.lands(w);
      expect(resumed).toBe(true);
      expect(w.refresh.waiting()).toEqual([]);
    });
});

test('two runs on one SSO session join one sign-in; Sign in again starts it anew', async () => {
  const w = world();
  const a = w.refresh.awsKeys('dev', { for: 'run-1' });
  const b = w.refresh.awsKeys('test', { for: 'run-2' });

  await w.settle();
  expect(w.started).toEqual([{ login: 'aws:corp', awsProfile: 'dev' }]);
  expect(w.refresh.again('aws:corp')).toBe(true);
  expect(w.refresh.again('az')).toBe(false);
  expect(w.started).toEqual([
    { login: 'aws:corp', awsProfile: 'dev' },
    { login: 'aws:corp', awsProfile: 'dev', again: true },
  ]);
  await w.finish(true, 'dev', 'test');
  expect((await a).ok && (await b).ok).toBe(true);
});

test('work picked up at serve’s start opens no sign-in: late at once, resumed when it lands, Sign in again starts one', async () => {
  const w = world();
  const got = await w.refresh.awsKeys('dev', { for: 'run-1', start: false });

  if (got.ok || got.landed === null) throw new Error('expected a late sign-in');
  expect(w.started).toEqual([]);
  expect(w.refresh.lateFor('run-1')?.login).toBe('aws:corp');
  let resumed = false;

  void got.landed.then(() => {
    resumed = true;
  });
  expect(w.refresh.again('aws:corp')).toBe(true);
  expect(w.started).toEqual([{ login: 'aws:corp', awsProfile: 'dev', again: true }]);
  w.signIn('dev');
  await w.advance(POLL);
  expect(resumed).toBe(true);
});

test('az: signed in by its own sign-in, as aws is', async () => {
  const w = world();
  let az = false;
  const asked = w.refresh.ensure(
    { login: 'az', works: () => Promise.resolve(az) },
    'az is not signed in',
  );

  await w.settle();
  az = true;
  await w.finish(true);
  expect(await asked).toEqual({ ok: true, signedIn: true });
  expect(w.started).toEqual([{ login: 'az' }]);
});

describe('the logins in use kept fresh: one look per login, a sign-in once one no longer works', () => {
  const az = (works: boolean) => ({
    login: 'az',
    cwd: '/r',
    works: () => Promise.resolve(works),
  });
  const rows: {
    name: string;
    world?: Parameters<typeof world>[0];
    /** A sign-in already open before the look. */
    before?: (w: W) => void;
    kept: Parameters<LoginRefresh['keep']>[0];
    started: Started[];
  }[] = [
    {
      name: 'all signed in: their reads renew them, no sign-in',
      world: { signedIn: ['dev', 'test'] },
      kept: [{ awsProfile: 'dev', cwd: '/r' }, { awsProfile: 'test', cwd: '/s' }, az(true)],
      started: [],
    },
    {
      name: 'expired: one sign-in per login, az’s too, before any agent meets it',
      kept: [{ awsProfile: 'dev', cwd: '/r' }, { awsProfile: 'test', cwd: '/s' }, az(false)],
      started: [
        { login: 'az', cwd: '/r' },
        { login: 'aws:corp', awsProfile: 'dev', cwd: '/r' },
      ],
    },
    {
      name: 'a login whose sign-in is open is left to its own watch: no page again',
      before: (w) => void w.refresh.awsKeys('dev', { for: 'run-1' }),
      kept: [{ awsProfile: 'test', cwd: '/r' }],
      started: [{ login: 'aws:corp', awsProfile: 'dev' }],
    },
    {
      name: 'a profile with its own keys: nothing to sign in to',
      kept: [{ awsProfile: 'keys', cwd: '/r' }],
      started: [],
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
      expect(w.started).toEqual(row.started);
    });
});

describe('a session’s command met an expired login: its sign-in at once, joined, anew once stale', () => {
  test('started at once with its browser; late past the wait, its landing given', async () => {
    const w = world();
    const said: (string | null)[] = [];
    const asked = w.refresh.expired(
      { awsProfile: 'dev', cwd: '/r', for: 's-1', said: (l) => said.push(l) },
      'expired',
    );

    expect(asked?.login).toBe('aws:corp');
    expect(asked?.browser).toBe('work');
    expect(w.started).toEqual([{ login: 'aws:corp', awsProfile: 'dev', cwd: '/r' }]);
    await w.settle();
    await w.advance(WAIT);
    const got = await asked?.ensured;

    expect(got?.ok === false && got.landed !== null).toBe(true);
    expect(w.refresh.lateFor('s-1')?.login).toBe('aws:corp');
    expect(said).toEqual(['SSO · finish in Chrome (work)', null]);
  });

  test('a second meets it while its sign-in runs: joined; once its tool gave up: started anew', async () => {
    const w = world();

    w.refresh.expired({ awsProfile: 'dev', cwd: '/r', for: 's-1' }, 'expired');
    w.refresh.expired({ awsProfile: 'test', cwd: '/r', for: 's-2' }, 'expired');
    expect(w.started).toHaveLength(1);
    await w.finish(false);
    w.refresh.expired({ awsProfile: 'dev', cwd: '/r', for: 's-3' }, 'expired');
    expect(w.started).toEqual([
      { login: 'aws:corp', awsProfile: 'dev', cwd: '/r' },
      { login: 'aws:corp', awsProfile: 'dev', cwd: '/r' },
    ]);
  });

  test.each<[string, Parameters<typeof world>[0], string]>([
    ['no sign-ins here', { signIns: false }, 'dev'],
    ['a profile with no SSO login', {}, 'keys'],
  ])('%s: none started', (_, o, profile) => {
    const w = world(o);

    expect(w.refresh.expired({ awsProfile: profile, cwd: '/r' }, 'expired')).toBeNull();
    expect(w.started).toEqual([]);
  });
});

describe('serve’s own board reads that met az’s login: its sign-in, said, read again once it lands', () => {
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
      name: 'signed in: read as ever, no sign-in',
      az: 'ok',
      reads: ['ok', 'ok'],
      started: [],
      moved: [],
    },
    {
      name: 'expired: its sign-in in az’s folder, the read says so; one meanwhile joins it',
      reads: ['signing-in', 'signing-in'],
      started: [{ login: 'az' }],
      moved: [],
    },
    {
      name: 'past the wait: not signed in, said once',
      meanwhile: (w) => w.advance(WAIT),
      reads: ['signing-in', 'not-signed-in'],
      started: [{ login: 'az' }],
      moved: ['az late'],
    },
    {
      name: 'finished in Chrome: landed is said, the read again reads',
      meanwhile: async (w, az) => {
        az.now = 'ok';
        await w.finish(true);
      },
      reads: ['signing-in', 'ok'],
      started: [{ login: 'az' }],
      moved: ['az landed'],
    },
    {
      name: 'Sign in again past the wait: its page anew, waited on anew',
      meanwhile: async (w) => {
        await w.advance(WAIT);
        w.refresh.again('az');
        await w.settle();
      },
      reads: ['signing-in', 'signing-in'],
      started: [{ login: 'az' }, { login: 'az', again: true }],
      moved: ['az late', 'az waiting'],
    },
    {
      name: 'no sign-ins here: the port’s refusal as it was',
      world: { signIns: false },
      reads: ['az-login', 'az-login'],
      started: [],
      moved: [],
    },
    {
      name: 'a refusal no sign-in fixes: the port’s, no sign-in',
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
        // its words as core says them, the browser the sign-in opened in
        if (got.error.code === 'signing-in' || got.error.code === 'not-signed-in')
          expect(got.error.message).toBe(
            boardSignInWords(got.error.code === 'not-signed-in', 'work'),
          );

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
