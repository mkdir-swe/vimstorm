/**
 * Your browser profiles' sign-ins on this Mac, IO only: the Chrome folder each profile has under
 * `<config>/chrome/<name>` is where they live; beside it, `<config>/chrome/.sign-ins/<name>.json`
 * (yours alone: 0600, its folder 0700) keeps them as the state a run's browser restores, the same
 * text a box's secret holds. Chrome is its source: what the profile watch and `abe browser store`
 * read from the open Chrome is written here, and a read that finds the Chrome folder newer than
 * the file (or no file) reads the folder now (`Chrome.readFolder`: the open Chrome's cookies, else
 * a headless Chrome started on it) and keeps that: only the profile's sites' when it has them
 * (`sitesOf`). No AWS: boxes off, nothing here leaves the Mac.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  type Answered,
  type Chrome,
  type ProfileStore,
  readState,
  stateText,
  storageState,
  type StoredProfile,
} from '@abe/core';

/** The folder beside the Chrome folders that keeps their states (a dot name: no profile's). */
export const SIGN_INS_DIR = '.sign-ins';

const fail = (code: string, message: string) => ({ ok: false, error: { code, message } }) as const;

const why = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** A file's mtime in ms, or `undefined` when there is none. */
const mtimeOf = (path: string): number | undefined => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
};

/** When Chrome last wrote a folder's cookies (`Default/Network/Cookies`, older Chromes `Default/Cookies`). */
const cookiesAt = (dir: string): number | undefined => {
  const times = [join(dir, 'Default', 'Network', 'Cookies'), join(dir, 'Default', 'Cookies')]
    .map(mtimeOf)
    .filter((t): t is number => t !== undefined);

  return times.length === 0 ? undefined : Math.max(...times);
};

const iso = (ms: number) => new Date(ms).toISOString();

export const localProfileStore = (o: {
  /** `<config>/chrome`: the profiles' Chrome folders. */
  root: string;
  /** The Mac's Chrome, which reads a folder; none: only what was kept is read. */
  chrome?: Chrome | undefined;
  /** The sites whose sign-ins profile `name` keeps (`profileSites`); `undefined`: every site's. */
  sitesOf?: ((name: string) => readonly string[] | undefined) | undefined;
  now?: () => number;
}): ProfileStore => {
  const now = o.now ?? (() => Date.now());
  const kept = join(o.root, SIGN_INS_DIR);
  const fileOf = (name: string) => join(kept, `${name}.json`);
  const folderOf = (name: string) => join(o.root, name);

  /** Writes `text` whole (a rename), readable by you only, its folder too. */
  const keep = (name: string, text: string): Answered<{ secret: string }> => {
    const path = fileOf(name);

    try {
      mkdirSync(kept, { recursive: true, mode: 0o700 });
      chmodSync(kept, 0o700);
      const tmp = `${path}.abe-${String(process.pid)}`;

      writeFileSync(tmp, text, { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, path);

      return { ok: true, data: { secret: path } };
    } catch (err) {
      return fail('profile-unwritable', `${path}: ${why(err)}`);
    }
  };

  /** What was kept of `name`, as written. */
  const keptOf = (name: string) => {
    const path = fileOf(name);
    const at = mtimeOf(path);

    if (at === undefined) return undefined;
    try {
      return { secret: path, text: readFileSync(path, 'utf8'), at };
    } catch {
      return undefined;
    }
  };

  return {
    list: () => {
      const at = new Map<string, number>();
      const later = (name: string, ms: number | undefined) => {
        if (ms !== undefined) at.set(name, Math.max(at.get(name) ?? 0, ms));
      };

      try {
        if (existsSync(kept))
          for (const f of readdirSync(kept))
            if (f.endsWith('.json') && !f.includes('.abe-'))
              later(f.slice(0, -'.json'.length), mtimeOf(join(kept, f)));
        if (existsSync(o.root))
          for (const name of readdirSync(o.root))
            if (!name.startsWith('.')) later(name, cookiesAt(folderOf(name)));
      } catch (err) {
        return Promise.resolve(fail('profile-unreadable', `${o.root}: ${why(err)}`));
      }

      return Promise.resolve({
        ok: true,
        data: [...at]
          .map(([name, ms]): StoredProfile => ({
            name,
            secret: existsSync(fileOf(name)) ? fileOf(name) : folderOf(name),
            storedAt: iso(ms),
          }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      });
    },
    read: async (name) => {
      const had = keptOf(name);
      const dir = folderOf(name);
      const changed = cookiesAt(dir);
      const sites = o.sitesOf?.(name);
      // as kept, only its sites' (kept before they were named, it may hold more)
      const asKept = (k: { secret: string; text: string; at: number }) => {
        const state = sites === undefined ? undefined : readState(k.text);
        const text =
          state === undefined ? k.text : stateText(storageState(state, state.storedAt, sites));

        return { ok: true as const, data: { secret: k.secret, text, storedAt: iso(k.at) } };
      };

      // kept since Chrome last wrote its cookies (or no Chrome folder to read): as kept
      if (
        changed === undefined ||
        o.chrome === undefined ||
        (had !== undefined && had.at >= changed)
      )
        return had === undefined ? { ok: true, data: null } : asKept(had);
      const read = await o.chrome.readFolder(dir, { sites });

      if (!read.ok)
        return had === undefined
          ? fail('profile-unreadable', `${dir}: ${read.error.message}`)
          : asKept(had);
      // the open Chrome's cookies alone: the local storage kept before stays
      const origins =
        read.data.origins.length > 0 || had === undefined
          ? read.data.origins
          : (readState(had.text)?.origins ?? []);
      const at = now();
      const text = stateText(storageState({ cookies: read.data.cookies, origins }, iso(at), sites));
      const written = keep(name, text);

      if (!written.ok) return written;

      return {
        ok: true,
        data: { secret: written.data.secret, text, storedAt: iso(at) },
      };
    },
    write: (name, text) => Promise.resolve(keep(name, text)),
    remove: (name) => {
      try {
        rmSync(fileOf(name), { force: true });

        return Promise.resolve({ ok: true, data: null });
      } catch (err) {
        return Promise.resolve(fail('profile-unwritable', `${fileOf(name)}: ${why(err)}`));
      }
    },
  };
};
