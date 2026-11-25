/**
 * Sign-ins in their login's browser profile on the Mac's serve: a fake `aws` whose `sso login`
 * opens its page through `$BROWSER` (Abe's opener, which runs this checkout's `abe login browser`
 * on the scenario's socket), the fake Chrome on the profile's folder, a fake default browser.
 */
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LoginBrowserData, readEnvelope, SIGN_IN_OPENER } from '@abe/core';
import { macSignInTools } from '@abe/ports';
import {
  fakeChrome,
  type FakeChrome,
  scenario,
  SELF,
  type ServeScenario,
  tempState,
} from '@abe/testing';
import { openSignIns } from './index';

const PAGE = 'https://device.sso.example.test/?user_code=ABCD-EFGH';

const AWS_CONFIG = `[sso-session work]
sso_start_url = https://d-1234567890.awsapps.com/start
sso_region = eu-north-1

[profile dev]
sso_session = work

[sso-session abe]
sso_start_url = https://abe.awsapps.com/start

[profile abe-tooling]
sso_session = abe
`;

const SETTINGS = `browser:
  profiles:
    - { name: work, purpose: app user }
    - { name: admin, purpose: AWS and GitHub admin }
  logins:
    aws:work: admin
`;

type Mac = AsyncDisposable & {
  s: ServeScenario;
  chrome: FakeChrome;
  config: string;
  env: { HOME: string; PATH: string };
  socket: string;
  tools: string;
  opener: string;
  /** The URLs the fake default browser was handed. */
  defaults: () => string[];
};

const mac = async (): Promise<Mac> => {
  const state = tempState();
  const config = join(state.dir, '.config', 'abe');
  const tools = join(state.dir, 'tools');
  const opened = join(state.dir, 'default-browser');

  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, 'settings.yaml'), SETTINGS);
  mkdirSync(join(state.dir, '.aws'), { recursive: true });
  writeFileSync(join(state.dir, '.aws', 'config'), AWS_CONFIG);
  mkdirSync(tools, { recursive: true });
  // aws's SSO login: its page through $BROWSER, as Python's webbrowser does with one path
  writeFileSync(
    join(tools, 'aws'),
    `#!/bin/sh\ncase "$*" in *"sso login"*) "$BROWSER" '${PAGE}' || exit 3;; *) exit 2;; esac\n`,
    { mode: 0o755 },
  );
  writeFileSync(join(tools, 'open'), `#!/bin/sh\necho "$1" >> '${opened}'\n`, { mode: 0o755 });
  const env = { HOME: state.dir, PATH: `${tools}:/usr/bin:/bin` };
  const chrome = fakeChrome();
  const opener = join(state.dir, 'bin', SIGN_IN_OPENER);
  const s = await scenario({
    state,
    browserProfiles: { chrome, watchMs: 3_600_000 },
    signIns: {
      opener,
      self: SELF,
      defaultBrowser: [join(tools, 'open')],
      env,
      tools: macSignInTools(env),
    },
  });

  return {
    s,
    chrome,
    config,
    env,
    socket: state.socket,
    tools,
    opener,
    defaults: () =>
      existsSync(opened)
        ? readFileSync(opened, 'utf8')
            .split('\n')
            .filter((l) => l !== '')
        : [],
    [Symbol.asyncDispose]: () => s.close(),
  };
};

/** A sign-in run as serve runs it (`ctx.serve.signIns`), on the scenario's opener. */
const signInsOf = (m: Mac) =>
  openSignIns({
    opener: m.opener,
    self: SELF,
    socket: m.socket,
    defaultBrowser: [join(m.tools, 'open')],
    env: m.env,
    tools: macSignInTools(m.env),
    settings: undefined,
    chrome: undefined,
    watch: undefined,
    home: m.env.HOME,
  });

describe('a sign-in opens in its login’s browser profile', () => {
  test('a mapped login: its page in that profile’s Chrome, in front', async () => {
    await using m = await mac();
    const run = signInsOf(m).start({ login: 'aws:work', awsProfile: 'dev' });

    expect(await run.done).toEqual({ landed: true });
    expect(m.chrome.opened).toEqual([
      { dir: join(m.config, 'chrome', 'admin'), urls: [PAGE], front: true },
    ]);
    expect(m.defaults()).toEqual([]);
  });

  test('an unmapped login: the default browser', async () => {
    await using m = await mac();

    expect(await signInsOf(m).start({ login: 'aws:abe' }).done).toEqual({ landed: true });
    expect(m.chrome.opened).toEqual([]);
    expect(m.defaults()).toEqual([PAGE]);
  });

  test('one sign-in per login: a second start joins the running one', async () => {
    await using m = await mac();
    const signIns = signInsOf(m);
    const first = signIns.start({ login: 'aws:work', awsProfile: 'dev' });

    expect(signIns.start({ login: 'aws:work' })).toBe(first);
    expect(signIns.running('aws:work')).toBe(first);
    await first.done;
    expect(signIns.running('aws:work')).toBeUndefined();
    expect(await signIns.start({ login: 'github' }).done).toMatchObject({ landed: false });
  });

  test("an agent's own aws sso login: the login read off its command line", async () => {
    await using m = await mac();
    const own = Bun.spawn(['aws', 'sso', 'login', '--profile', 'dev'], {
      env: { ...m.env, BROWSER: m.opener },
      stdout: 'ignore',
      stderr: 'ignore',
    });

    expect(await own.exited).toBe(0);
    expect(m.chrome.opened.map((o) => o.dir)).toEqual([join(m.config, 'chrome', 'admin')]);
  });

  test.each([
    [['--login', 'az'], { login: 'az', profile: null }],
    [['--login', 'aws:work'], { login: 'aws:work', profile: 'admin' }],
    [[], { login: null, profile: null }],
  ])('abe login browser %p → %p', async (flags, data) => {
    await using m = await mac();
    const reply = await m.s.request('login', 'browser', PAGE, ...flags, '--json');

    expect(readEnvelope(LoginBrowserData, JSON.parse(reply.stdout))).toEqual({ ok: true, data });
  });

  test.each([
    ['javascript:alert(1)', []],
    [PAGE, ['--login', 'claude']],
  ])('abe login browser %p %p: a usage failure', async (url, flags) => {
    await using m = await mac();

    expect((await m.s.request('login', 'browser', url, ...flags, '--json')).exit).toBe(2);
  });
});
