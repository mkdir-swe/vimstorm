/**
 * Copies of your real Chrome profiles (IO only; what is taken, core's `copyTakes`). Chrome's own
 * folder is only read: each SQLite file through SQLite (one consistent snapshot, while Chrome
 * runs: `VACUUM INTO`, else, under Chrome's exclusive lock, an `immutable` read checked whole),
 * every other file cloned (APFS `clonefile`, a plain copy elsewhere). The copy is made in a
 * hidden folder beside its place, 0700, and renamed into place whole.
 *
 * Chrome 158 on the Mac keeps the cookies of a folder other than its own under a key of that
 * folder (its `KeychainKeyProviderUserDataDirProtection`): copied as they are, Chrome cannot read
 * them and deletes them at its first start. So the copy's Chrome is started once with that
 * protection off to read them, and once more with it on to set them again, now under the copy's
 * own key; from then on it is an ordinary Chrome folder.
 */
import { Database } from 'bun:sqlite';
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  type Answered,
  COPY_FILE,
  type ChromeCopies,
  copyLocalState,
  copyTakes,
  type SignIns,
  SQLITE_COMPANIONS,
} from '@abe/core';
import { connectDevtools, readSignIns, restoreState } from './browser-devtools';
import { type ChromeOptions, macChrome } from './chrome';
import { runOwn } from './process';
import { z } from 'zod';

const Empty = z.object({});

/** Chrome's own folder on the Mac. */
export const macChromeFolder = (home: string): string =>
  join(home, 'Library', 'Application Support', 'Google', 'Chrome');

/** Chrome 158's per-folder cookie key, off for the one start that reads the copied cookies. */
export const FOLDER_KEY_OFF = '--disable-features=KeychainKeyProviderUserDataDirProtection';

const SQLITE_HEADER = 'SQLite format 3\0';
const IMMUTABLE_TRIES = 3;
const QUIT_MS = 15_000;

const fail = (code: string, message: string) => ({ ok: false, error: { code, message } }) as const;

const why = (err: unknown) => (err instanceof Error ? err.message : String(err));

const isSqlite = (file: string): boolean => {
  const fd = openSync(file, 'r');

  try {
    const head = Buffer.alloc(16);

    return readSync(fd, head, 0, 16, 0) === 16 && head.toString('latin1') === SQLITE_HEADER;
  } finally {
    closeSync(fd);
  }
};

/** `src` written whole into `dst` as one consistent snapshot, never through a lock on `src`. */
const snapshot = (src: string, dst: string, immutable: boolean) => {
  const db = new Database(immutable ? `${pathToFileURL(src).href}?immutable=1` : src, {
    readonly: true,
  });

  try {
    if (!immutable) db.run('PRAGMA busy_timeout = 2000');
    db.run('VACUUM INTO ?', [dst]);
  } finally {
    db.close();
  }
};

const whole = (file: string): boolean => {
  const db = new Database(file, { readonly: true });

  try {
    return db.query<{ quick_check: string }, []>('PRAGMA quick_check').get()?.quick_check === 'ok';
  } finally {
    db.close();
  }
};

/**
 * A SQLite file copied consistently while Chrome may write it: a read transaction where Chrome
 * shares the file, else (its exclusive lock) an `immutable` read, checked whole and tried again.
 */
const copySqlite = async (src: string, dst: string): Promise<void> => {
  try {
    snapshot(src, dst, false);

    return;
  } catch {
    rmSync(dst, { force: true });
  }
  for (let tried = 1; ; tried += 1) {
    try {
      snapshot(src, dst, true);
      if (whole(dst)) return;
    } catch (err) {
      if (tried >= IMMUTABLE_TRIES) throw err;
    }
    rmSync(dst, { force: true });
    if (tried >= IMMUTABLE_TRIES)
      throw new Error(`${basename(src)} changed while it was copied: copy again`);
    await Bun.sleep(200);
  }
};

/** `src` (a profile folder) into `dst`, what `copyTakes` takes, `rel` its path in the profile. */
const copyTree = async (src: string, dst: string, rel: string): Promise<void> => {
  mkdirSync(dst, { recursive: true, mode: 0o700 });
  const entries = readdirSync(src, { withFileTypes: true });
  const sqlite = new Set<string>();

  for (const e of entries) {
    const path = rel === '' ? e.name : `${rel}/${e.name}`;

    if (!copyTakes(path) || e.isSymbolicLink()) continue;
    const from = join(src, e.name);
    const to = join(dst, e.name);

    if (e.isDirectory()) await copyTree(from, to, path);
    else if (e.isFile() && isSqlite(from)) {
      await copySqlite(from, to);
      sqlite.add(e.name);
    }
  }
  for (const e of entries) {
    const path = rel === '' ? e.name : `${rel}/${e.name}`;

    if (!e.isFile() || sqlite.has(e.name) || !copyTakes(path)) continue;
    const companion = SQLITE_COMPANIONS.find((c) => e.name.endsWith(c));

    if (companion !== undefined && sqlite.has(e.name.slice(0, -companion.length))) continue;
    copyFileSync(join(src, e.name), join(dst, e.name), constants.COPYFILE_FICLONE);
  }
};

/** Whether a Chrome runs on `dir` now (its `--user-data-dir` among the processes). */
const runsOn = async (dir: string): Promise<boolean> => {
  const ps = await runOwn(['ps', '-axo', 'args=']);

  return ps.exit === 0 && ps.stdout.includes(`--user-data-dir=${dir}`);
};

/** The Chrome on `dir` (DevTools on `endpoint`) closed, and waited for until it is gone. */
const quit = async (dir: string, endpoint: string): Promise<Answered<null>> => {
  try {
    const dt = await connectDevtools(endpoint);

    await dt.call(Empty, 'Browser.close').catch(() => undefined);
    dt.close();
  } catch {
    // gone already
  }
  for (let waited = 0; waited < QUIT_MS; waited += 200) {
    if (!(await runsOn(dir))) {
      rmSync(join(dir, 'DevToolsActivePort'), { force: true });

      return { ok: true, data: null };
    }
    await Bun.sleep(200);
  }

  return fail('chrome-running', `the Chrome on ${dir} did not close`);
};

/** Carries a copy's cookies over to its own key: what its Chrome reads after. */
export type Carry = (dir: string) => Promise<Answered<{ cookies: number; signIns: SignIns }>>;

/**
 * The copy's Chrome started on `dir` with the folder key off, its cookies read; then its cookie
 * file dropped and Chrome started as always, the cookies set again, read back. Closed after each.
 */
export const carryCookies =
  (o: ChromeOptions = {}): Carry =>
  async (dir) => {
    const once = async <T>(
      flags: readonly string[],
      work: (endpoint: string) => Promise<Answered<T>>,
    ): Promise<Answered<T>> => {
      const opened = await macChrome({ ...o, flags: [...(o.flags ?? []), ...flags] }).open({
        dir,
        urls: [],
      });

      if (!opened.ok) return opened;
      const done = await work(opened.data.endpoint);
      const closed = await quit(dir, opened.data.endpoint);

      return done.ok && !closed.ok ? closed : done;
    };
    const read = await once([FOLDER_KEY_OFF], (endpoint) =>
      readSignIns(endpoint, { cookiesOnly: true }),
    );

    if (!read.ok) return read;
    for (const f of ['Cookies', 'Cookies-journal'])
      rmSync(join(dir, 'Default', f), { force: true });
    const cookies = read.data.cookies;
    const again = await once([], async (endpoint) => {
      const set = await restoreState(endpoint, {
        v: 1,
        storedAt: new Date(0).toISOString(),
        cookies,
        origins: [],
      });

      return set.ok ? readSignIns(endpoint, { cookiesOnly: true }) : set;
    });

    return again.ok
      ? { ok: true, data: { cookies: again.data.cookies.length, signIns: again.data } }
      : again;
  };

/** The Mac's copies: Chrome's folder `folder`, cookies carried over by `carry`. */
export const macChromeCopies = (o: { folder: string; carry?: Carry }): ChromeCopies => {
  const carry = o.carry ?? carryCookies();

  return {
    folder: o.folder,
    localState: () => {
      const file = join(o.folder, 'Local State');

      try {
        return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
      } catch {
        return undefined;
      }
    },
    copy: async ({ from, to, record }) => {
      const src = join(o.folder, from);

      if (basename(from) !== from || from.startsWith('.') || !existsSync(src))
        return fail('no-chrome-profile', `${from} is no Chrome profile in ${o.folder}`);
      const parent = dirname(to);
      const aside = join(parent, `.${basename(to)}.copying-${String(process.pid)}`);

      mkdirSync(parent, { recursive: true, mode: 0o700 });
      rmSync(aside, { recursive: true, force: true });
      try {
        mkdirSync(aside, { mode: 0o700 });
        await copyTree(src, join(aside, 'Default'), '');
        writeFileSync(join(aside, 'Local State'), copyLocalState(basename(to)), { mode: 0o600 });
        writeFileSync(join(aside, COPY_FILE), `${JSON.stringify(record, null, 2)}\n`, {
          mode: 0o600,
        });
      } catch (err) {
        rmSync(aside, { recursive: true, force: true });

        return fail('copy-failed', `${from} could not be copied: ${why(err)}`);
      }
      const carried = await carry(aside);

      if (!carried.ok) {
        rmSync(aside, { recursive: true, force: true });

        return carried;
      }
      // in place whole: a copy there before is moved aside first, then deleted
      const old = `${aside}.old`;

      try {
        rmSync(old, { recursive: true, force: true });
        if (existsSync(to)) renameSync(to, old);
        renameSync(aside, to);
        chmodSync(to, 0o700);
      } catch (err) {
        if (!existsSync(to) && existsSync(old)) renameSync(old, to);
        rmSync(aside, { recursive: true, force: true });

        return fail('copy-failed', `the copy could not be put in ${to}: ${why(err)}`);
      }
      rmSync(old, { recursive: true, force: true });

      return carried;
    },
  };
};
