/**
 * The Mac's Chrome adapter against the fake Chromium as a real process, started apart as `open`
 * would: its argv, a start waited for through `DevToolsActivePort`, a second open handed to the
 * one running, and the sign-ins read through DevTools from cookies shaped as a real Chrome's
 * `Storage.getCookies` answers them, an origin whose setup tab lands elsewhere skipped.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ChromeCopy, type StateCookie } from '@abe/core';
import { fakeChromiumArgv } from '@abe/testing';
import { z } from 'zod';
import { chromeArgv, macChrome } from './chrome';
import { type Carry, carryCookies, FOLDER_KEY_OFF, macChromeCopies } from './chrome-copies';

/** As a real Chrome's `Storage.getCookies` answered (values made up). */
const COOKIES: StateCookie[] = [
  {
    name: '__Host-sid',
    value: 'cookie-value-sid',
    domain: 'app.example.test',
    path: '/',
    expires: 1_793_000_000.123_456,
    size: 26,
    httpOnly: true,
    secure: true,
    session: false,
    sameSite: 'Lax',
    priority: 'Medium',
    sourceScheme: 'Secure',
    sourcePort: 443,
  },
  {
    name: 'csrf',
    value: 'cookie-value-csrf',
    domain: '.example.test',
    path: '/',
    expires: -1,
    size: 21,
    httpOnly: false,
    secure: false,
    session: true,
    priority: 'Medium',
    sourceScheme: 'NonSecure',
    sourcePort: 80,
  },
  {
    name: 'embed',
    value: 'cookie-value-embed',
    domain: 'widget.example.test',
    path: '/',
    expires: 1_793_000_000,
    size: 23,
    httpOnly: true,
    secure: true,
    session: false,
    sameSite: 'None',
    priority: 'Medium',
    sourceScheme: 'Secure',
    sourcePort: 443,
    partitionKey: { topLevelSite: 'https://example.test', hasCrossSiteAncestor: true },
  },
];

const dirs: string[] = [];
const endpoints: string[] = [];

const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'abe-chrome-'));

  dirs.push(dir);

  return dir;
};

afterEach(async () => {
  for (const e of endpoints.splice(0)) await fetch(`${e}/fake/quit`).catch(() => undefined);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const Hits = z.object({ siteHits: z.number() });
const Seen = z.object({ activated: z.array(z.string()), tabsMade: z.number() });

describe('chromeArgv', () => {
  test('open hands Chrome to launchd, behind the window in front unless asked', () => {
    const tail = [
      '--user-data-dir=/p/work',
      '--remote-debugging-port=0',
      '--no-first-run',
      '--no-default-browser-check',
      'https://app.example.test/',
    ];

    expect(chromeArgv('/p/work', ['https://app.example.test/'])).toEqual([
      'open',
      '-n',
      '-g',
      '-a',
      '/Applications/Google Chrome.app',
      '--args',
      ...tail,
    ]);
    expect(chromeArgv('/p/work', ['https://app.example.test/'], { front: true })).toEqual([
      'open',
      '-n',
      '-a',
      '/Applications/Google Chrome.app',
      '--args',
      ...tail,
    ]);
    expect(chromeArgv('/p/work', [], { command: ['chrome'] })).toEqual([
      'chrome',
      ...tail.slice(0, 4),
    ]);
    expect(chromeArgv('/p/work', [], { command: ['chrome'], flags: [FOLDER_KEY_OFF] })).toEqual([
      'chrome',
      ...tail.slice(0, 4),
      FOLDER_KEY_OFF,
    ]);
  });
});

describe('macChrome', () => {
  test('starts on a folder, waits for it, hands a second open to it and reads its sign-ins', async () => {
    const dir = temp();
    const preload = join(temp(), 'state.json');

    writeFileSync(
      preload,
      JSON.stringify({
        cookies: COOKIES,
        localStorage: {
          'https://app.example.test': { token: 'storage-value-token' },
          'http://localhost:4300': { dev: 'storage-value-dev' },
        },
      }),
    );
    const chrome = macChrome({ command: [...fakeChromiumArgv(), `--fake-state=${preload}`] });

    expect(await chrome.running(dir)).toBeUndefined();
    const first = await chrome.open({ dir, urls: [] });

    if (!first.ok) throw new Error(first.error.message);
    endpoints.push(first.data.endpoint);
    expect(first.data.started).toBe(true);
    const port = readFileSync(join(dir, 'DevToolsActivePort'), 'utf8').split('\n')[0];

    expect(first.data.endpoint).toBe(`http://127.0.0.1:${port}`);
    expect(await chrome.running(dir)).toBe(first.data.endpoint);

    const second = await chrome.open({ dir, urls: ['http://localhost:4300/board'] });

    expect(second).toEqual({ ok: true, data: { endpoint: first.data.endpoint, started: false } });
    // The running one opens the tab (the hand-off is apart from this process: wait for it).
    for (let i = 0; i < 50; i++) {
      const hits = Hits.parse(await (await fetch(`${first.data.endpoint}/fake/state`)).json());

      if (hits.siteHits === 1) break;
      await Bun.sleep(50);
    }

    const read = await chrome.read(first.data.endpoint);

    if (!read.ok) throw new Error(read.error.message);
    // Every cookie as Chrome answered it: HttpOnly, session, Secure and partitioned ones.
    expect(read.data.cookies).toEqual(COOKIES);
    expect(read.data.origins).toEqual([
      {
        origin: 'http://localhost:4300',
        localStorage: [{ name: 'dev', value: 'storage-value-dev' }],
      },
      {
        origin: 'https://app.example.test',
        localStorage: [{ name: 'token', value: 'storage-value-token' }],
      },
      { origin: 'https://example.test', localStorage: [] },
      { origin: 'https://widget.example.test', localStorage: [] },
    ]);
    // The csrf cookie's http origin Chrome opens as https: skipped and named, the rest read.
    expect(read.data.skipped).toEqual([
      { origin: 'http://example.test', reason: 'Chrome opens it as https://example.test' },
    ]);
    // Reading reached no site, the upgraded tab's neither: only the tab the second open asked for did.
    const after = Hits.parse(await (await fetch(`${first.data.endpoint}/fake/state`)).json());

    expect(after.siteHits).toBe(1);
    // The cookies alone open no tab; front activates the open tab, never a second Chrome.
    const made = Seen.parse(await (await fetch(`${first.data.endpoint}/fake/state`)).json());
    const cookies = await chrome.read(first.data.endpoint, { cookiesOnly: true });

    expect(cookies).toEqual({ ok: true, data: { cookies: COOKIES, origins: [] } });
    expect(await chrome.front({ dir, endpoint: first.data.endpoint })).toEqual({
      ok: true,
      data: null,
    });
    const seen = Seen.parse(await (await fetch(`${first.data.endpoint}/fake/state`)).json());

    expect(seen.tabsMade).toBe(made.tabsMade);
    expect(seen.activated).toHaveLength(1);
  });

  test('a folder no Chrome is open on: read by a headless one started for it, quit after', async () => {
    const dir = temp();
    const preload = join(temp(), 'state.json');

    writeFileSync(preload, JSON.stringify({ cookies: COOKIES, localStorage: {} }));
    const chrome = macChrome({
      headless: [...fakeChromiumArgv(), `--fake-state=${preload}`],
      startMs: 10_000,
      pollMs: 50,
    });
    const read = await chrome.readFolder(dir);

    if (!read.ok) throw new Error(read.error.message);
    expect(read.data.cookies).toEqual(COOKIES);
    // gone once read: no Chrome left on the folder, nor its port file
    expect(await chrome.running(dir)).toBeUndefined();
    expect(existsSync(join(dir, 'DevToolsActivePort'))).toBe(false);
    expect(await chrome.readFolder(join(dir, 'none'))).toMatchObject({
      ok: false,
      error: { code: 'chrome-failed' },
    });
  });

  test.each([
    {
      why: "Chrome's own site: no setup tab opens there, the read goes through",
      crashOn: 'chromewebstore.google.com',
      said: undefined,
    },
    {
      why: 'a crash on a read: said as the crash, its signal and fatal line, never DevTools closed alone',
      crashOn: 'app.example.test',
      said: [
        'Chrome quit with setup tabs open on ',
        'https://app.example.test',
        'Chrome crashed (SIGTRAP; its report in ~/Library/Logs/DiagnosticReports): [0:0:FATAL:navigation_request.cc] Check failed: intercepted app.example.test',
      ],
    },
  ])('$why', async ({ crashOn, said }) => {
    const dir = temp();
    const preload = join(temp(), 'state.json');
    const first = COOKIES[0];

    if (first === undefined) throw new Error('no cookie');
    const store: StateCookie = { ...first, domain: 'chromewebstore.google.com' };

    writeFileSync(preload, JSON.stringify({ cookies: [...COOKIES, store], localStorage: {} }));
    const chrome = macChrome({
      headless: [...fakeChromiumArgv(), `--fake-state=${preload}`, `--crash-on=${crashOn}`],
      startMs: 10_000,
      pollMs: 50,
    });
    const read = await chrome.readFolder(dir);

    if (said === undefined) {
      if (!read.ok) throw new Error(read.error.message);
      expect(read.data.cookies).toHaveLength(COOKIES.length + 1);
    } else {
      if (read.ok) throw new Error('read despite the crash');
      for (const words of said) expect(read.error.message).toContain(words);
    }
  });

  test('a Chrome that never answers is chrome-failed; a stale DevToolsActivePort is removed', async () => {
    const dir = temp();

    writeFileSync(join(dir, 'DevToolsActivePort'), '1\n/devtools/browser/old\n');
    const chrome = macChrome({ command: ['/usr/bin/true'], startMs: 300, pollMs: 50 });
    const opened = await chrome.open({ dir, urls: [] });

    expect(opened).toEqual({
      ok: false,
      error: { code: 'chrome-failed', message: `Chrome did not start for ${dir}` },
    });
    expect(existsSync(join(dir, 'DevToolsActivePort'))).toBe(false);
  });

  test('a command that is not there is chrome-failed', async () => {
    const chrome = macChrome({ command: ['/no/such/chrome'], startMs: 300, pollMs: 50 });
    const opened = await chrome.open({ dir: join(temp(), 'work'), urls: [] });

    if (opened.ok) throw new Error('expected a refusal');
    expect(opened.error.code).toBe('chrome-failed');
    expect(opened.error.message).toContain('did not start');
  });

  test('reading a Chrome that is gone is devtools-failed', async () => {
    const read = await macChrome().read('http://127.0.0.1:1');

    if (read.ok) throw new Error('expected a refusal');
    expect(read.error.code).toBe('devtools-failed');
  });
});

/** Every file under `dir`, relative, sorted. */
const files = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name).slice(dir.length + 1))
    .sort();

const sqlite = (file: string, rows: number) => {
  const db = new Database(file, { create: true });

  db.run('CREATE TABLE cookies (name TEXT, encrypted_value BLOB)');
  for (let i = 0; i < rows; i++) db.run('INSERT INTO cookies VALUES (?, ?)', [`c${i}`, 'v10…']);
  db.close();
};

const rowsIn = (file: string) => {
  const db = new Database(file, { readonly: true });

  try {
    return db.query<{ n: number }, []>('SELECT count(*) AS n FROM cookies').get()?.n;
  } finally {
    db.close();
  }
};

/** Chrome's own folder as a fake: `Profile 3` with sign-ins, caches, locks and a link. */
const realChrome = () => {
  const folder = temp();
  const p = join(folder, 'Profile 3');

  for (const d of [
    'Local Storage/leveldb',
    'Cache/Cache_Data',
    'Code Cache/js',
    'Service Worker/CacheStorage',
    'Service Worker/Database',
    'Extensions/abc/1.0',
  ])
    mkdirSync(join(p, d), { recursive: true });
  sqlite(join(p, 'Cookies'), 3);
  writeFileSync(join(p, 'Cookies-journal'), '');
  sqlite(join(p, 'Login Data'), 1);
  writeFileSync(join(p, 'Preferences'), '{}');
  writeFileSync(join(p, 'LOCK'), '');
  writeFileSync(join(p, 'Local Storage/leveldb/000003.log'), 'ls');
  writeFileSync(join(p, 'Cache/Cache_Data/index'), 'cache');
  writeFileSync(join(p, 'Code Cache/js/index'), 'cache');
  writeFileSync(join(p, 'Service Worker/CacheStorage/x'), 'cache');
  writeFileSync(join(p, 'Service Worker/Database/CURRENT'), 'sw');
  writeFileSync(join(p, 'Extensions/abc/1.0/manifest.json'), '{}');
  symlinkSync('/etc/hosts', join(p, 'Hosts'));
  writeFileSync(join(folder, 'Local State'), '{"profile":{}}');

  return { folder, profile: p };
};

const RECORD: ChromeCopy = {
  from: 'Profile 3',
  name: 'admin_stena_user',
  user: null,
  at: '2026-11-25T12:00:00.000Z',
};

/** A carry that reads nothing: the folder it was given kept, its cookies counted. */
const carried =
  (seen: string[], answer?: 'fail'): Carry =>
  (dir) => {
    seen.push(dir);
    if (answer === 'fail')
      return Promise.resolve({ ok: false, error: { code: 'chrome-failed', message: 'no Chrome' } });

    return Promise.resolve({
      ok: true,
      data: {
        cookies: rowsIn(join(dir, 'Default', 'Cookies')) ?? 0,
        signIns: { cookies: [], origins: [] },
      },
    });
  };

describe('macChromeCopies', () => {
  test('takes the sign-ins, skips caches, locks and links, 0700, in place whole; Chrome untouched', async () => {
    const { folder, profile } = realChrome();
    const before = files(profile);
    const to = join(temp(), 'chrome', 'work-admin');
    const seen: string[] = [];
    const copies = macChromeCopies({ folder, carry: carried(seen) });

    expect(copies.localState()).toBe('{"profile":{}}');
    const done = await copies.copy({ from: 'Profile 3', to, record: RECORD });

    expect(done).toMatchObject({ ok: true, data: { cookies: 3 } });
    expect(files(to)).toEqual([
      'Default/Cookies',
      'Default/Extensions/abc/1.0/manifest.json',
      'Default/Local Storage/leveldb/000003.log',
      'Default/Login Data',
      'Default/Preferences',
      'Default/Service Worker/Database/CURRENT',
      'Local State',
      'abe-copy.json',
    ]);
    expect(rowsIn(join(to, 'Default', 'Cookies'))).toBe(3);
    expect(statSync(to).mode & 0o777).toBe(0o700);
    expect(JSON.parse(readFileSync(join(to, 'abe-copy.json'), 'utf8'))).toEqual(RECORD);
    // the cookies were carried over in the folder aside, before it was put in place
    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toBe(to);
    expect(readdirSync(join(to, '..'))).toEqual(['work-admin']);
    expect(files(profile)).toEqual(before);
  });

  test('copy again replaces the copy whole; a failed carry leaves the one there', async () => {
    const { folder, profile } = realChrome();
    const to = join(temp(), 'work-admin');
    const seen: string[] = [];

    expect(
      (
        await macChromeCopies({ folder, carry: carried(seen) }).copy({
          from: 'Profile 3',
          to,
          record: RECORD,
        })
      ).ok,
    ).toBe(true);
    writeFileSync(join(to, 'Default', 'mine'), 'made in the copy');
    sqlite(join(profile, 'Web Data'), 0);
    const failed = await macChromeCopies({ folder, carry: carried(seen, 'fail') }).copy({
      from: 'Profile 3',
      to,
      record: RECORD,
    });

    expect(failed).toEqual({ ok: false, error: { code: 'chrome-failed', message: 'no Chrome' } });
    expect(existsSync(join(to, 'Default', 'mine'))).toBe(true);
    expect(
      (
        await macChromeCopies({ folder, carry: carried(seen) }).copy({
          from: 'Profile 3',
          to,
          record: RECORD,
        })
      ).ok,
    ).toBe(true);
    expect(existsSync(join(to, 'Default', 'mine'))).toBe(false);
    expect(existsSync(join(to, 'Default', 'Web Data'))).toBe(true);
    expect(readdirSync(join(to, '..'))).toEqual(['work-admin']);
  });

  test('a database Chrome holds under its exclusive lock is still copied whole', async () => {
    const { folder, profile } = realChrome();
    const held = new Database(join(profile, 'Cookies'));

    held.run('PRAGMA locking_mode = EXCLUSIVE');
    held.run('INSERT INTO cookies VALUES (?, ?)', ['c3', 'v10…']);
    try {
      const to = join(temp(), 'work-admin');
      const done = await macChromeCopies({ folder, carry: carried([]) }).copy({
        from: 'Profile 3',
        to,
        record: RECORD,
      });

      expect(done).toMatchObject({ ok: true, data: { cookies: 4 } });
    } finally {
      held.close();
    }
  });

  test.each([['Profile 9'], ['../Profile 3'], ['.']])('%p is no Chrome profile', async (from) => {
    const { folder } = realChrome();
    const done = await macChromeCopies({ folder, carry: carried([]) }).copy({
      from,
      to: join(temp(), 'x'),
      record: RECORD,
    });

    expect(done).toMatchObject({ ok: false, error: { code: 'no-chrome-profile' } });
  });

  test('carrying the cookies: read, the cookie file dropped, set again, Chrome closed after', async () => {
    const dir = temp();
    const preload = join(temp(), 'state.json');

    mkdirSync(join(dir, 'Default'), { recursive: true });
    sqlite(join(dir, 'Default', 'Cookies'), 2);
    writeFileSync(preload, JSON.stringify({ cookies: COOKIES, localStorage: {} }));
    const carry = carryCookies({ command: [...fakeChromiumArgv(), `--fake-state=${preload}`] });
    const done = await carry(dir);

    if (!done.ok) throw new Error(done.error.message);
    expect(done.data.cookies).toBe(COOKIES.length);
    expect(done.data.signIns.origins).toEqual([]);
    expect(existsSync(join(dir, 'Default', 'Cookies'))).toBe(false);
    expect(existsSync(join(dir, 'DevToolsActivePort'))).toBe(false);
    expect(await macChrome().running(dir)).toBeUndefined();
  });
});
