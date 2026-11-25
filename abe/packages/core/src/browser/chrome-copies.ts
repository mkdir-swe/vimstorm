/**
 * Copies of your real Chrome profiles: Chrome's own profiles on this Mac, as its `Local State`
 * names them (`profile.info_cache`: folder → name and account), copied into an Abe Chrome folder
 * `<config>/chrome/<name>` as that folder's `Default`, with a `Local State` of its own. A copy
 * takes the sign-ins and the profile's own data (cookies, Login Data, Local / Session Storage,
 * IndexedDB, Preferences, Web Data, Extensions…) and skips what Chrome makes again (caches,
 * logs, locks, the open tabs). Where it came from is written beside it (`ChromeCopy`).
 */
import { z } from 'zod';

/** Chrome's `Local State`, as far as a copy reads it. */
const LocalState = z.looseObject({
  profile: z
    .looseObject({
      info_cache: z
        .record(
          z.string(),
          z.looseObject({
            name: z.string().optional(),
            user_name: z.string().optional(),
            gaia_name: z.string().optional(),
          }),
        )
        .optional(),
      profiles_order: z.array(z.string()).optional(),
    })
    .optional(),
});

/** One of your real Chrome profiles: its folder (`Profile 3`), its name, its account. */
export const RealProfile = z.object({
  dir: z.string(),
  name: z.string(),
  /** The account it is signed in to Chrome as (`user_name`, else the Google name); none: `null`. */
  user: z.string().nullable(),
});
export type RealProfile = z.infer<typeof RealProfile>;

/** A profile folder Chrome makes itself: `Default`, `Profile 3`. Never the guest or system one. */
const PROFILE_DIR = /^(Default|Profile [0-9]+)$/;

const profileNumber = (dir: string) => (dir === 'Default' ? 0 : Number(dir.slice(8)));

/**
 * Your real Chrome profiles in Chrome's own order (its profile menu's, else by folder), or why
 * `Local State` could not be read.
 */
export const realProfiles = (
  localState: string,
): { ok: true; profiles: RealProfile[] } | { ok: false; message: string } => {
  let json: unknown;

  try {
    json = JSON.parse(localState);
  } catch {
    return { ok: false, message: "Chrome's Local State is no JSON" };
  }
  const read = LocalState.safeParse(json);

  if (!read.success) return { ok: false, message: "Chrome's Local State names no profiles" };
  const cache = read.data.profile?.info_cache ?? {};
  const order = read.data.profile?.profiles_order ?? [];
  const rank = (dir: string) => {
    const at = order.indexOf(dir);

    return at === -1 ? order.length + profileNumber(dir) : at;
  };
  const filled = (s: string | undefined) => (s === undefined || s.trim() === '' ? null : s.trim());

  return {
    ok: true,
    profiles: Object.entries(cache)
      .filter(([dir]) => PROFILE_DIR.test(dir))
      .sort(([a], [b]) => rank(a) - rank(b) || profileNumber(a) - profileNumber(b))
      .map(([dir, p]) => ({
        dir,
        name: filled(p.name) ?? dir,
        user: filled(p.user_name) ?? filled(p.gaia_name),
      })),
  };
};

/**
 * What Chrome makes again, by path in the profile folder (`/` between folders): caches, logs,
 * locks, crash and metrics state, and the tabs it would reopen (a copy opens on a new tab, never
 * on the tabs of the Chrome it came from).
 */
const SKIPS: readonly string[] = [
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'GrShaderCache',
  'ShaderCache',
  'GraphiteDawnCache',
  'Service Worker/CacheStorage',
  'Service Worker/ScriptCache',
  'Shared Dictionary',
  'Favicons',
  'Top Sites',
  'Network Action Predictor',
  'Download Service',
  'blob_storage',
  'Sessions',
  'Sessions_Encrypted',
  'Current Session',
  'Current Tabs',
  'Last Session',
  'Last Tabs',
  'BrowserMetrics',
  'Crashpad',
  'Safe Browsing',
  'optimization_guide_hint_cache_store',
  'optimization_guide_model_and_features_store',
  'VideoDecodeStats',
  'LOCK',
  'LOG',
  'LOG.old',
  'DevToolsActivePort',
];

/** A SQLite file's companions, copied with it as one consistent file, never on their own. */
export const SQLITE_COMPANIONS: readonly string[] = ['-journal', '-wal', '-shm'];

/**
 * Whether a copy takes `path` (in the profile folder, `/` between folders): everything but what
 * Chrome makes again; a skipped folder is skipped whole.
 */
export const copyTakes = (path: string): boolean => {
  const parts = path.split('/');

  return !SKIPS.some((skip) => {
    const s = skip.split('/');

    return s.every((part, i) => parts[i] === part);
  });
};

/** A copy's `Local State`: one profile, `Default`, under the copy's name. */
export const copyLocalState = (name: string): string =>
  `${JSON.stringify(
    {
      profile: {
        info_cache: { Default: { name, is_using_default_name: false } },
        last_used: 'Default',
        profiles_order: ['Default'],
      },
    },
    null,
    2,
  )}\n`;

/** Where a copy came from, written beside it: the real profile's folder, its name and account, when. */
export const ChromeCopy = z.object({
  from: z.string(),
  name: z.string(),
  user: z.string().nullable(),
  at: z.iso.datetime(),
});
export type ChromeCopy = z.infer<typeof ChromeCopy>;

/** The file in a copy's folder that says where it came from. */
export const COPY_FILE = 'abe-copy.json';

/** A copy's record as its file holds it; anything else (none, unreadable): `null`. */
export const readCopy = (text: string | undefined): ChromeCopy | null => {
  if (text === undefined) return null;
  try {
    const read = ChromeCopy.safeParse(JSON.parse(text));

    return read.success ? read.data : null;
  } catch {
    return null;
  }
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `copied from Profile 3 · admin_stena_user · 25 Nov` (the day on this machine's clock). */
export const copiedText = (c: ChromeCopy): string => {
  const at = new Date(c.at);
  const day = `${String(at.getDate())} ${MONTHS[at.getMonth()] ?? ''}`;

  return `copied from ${c.from} · ${c.name} · ${day}`;
};

/** One row of `abe browser chrome-profiles`, with the copies made of it. */
export const ChromeProfileRow = RealProfile.extend({ copies: z.array(z.string()) });
export type ChromeProfileRow = z.infer<typeof ChromeProfileRow>;

export const ChromeProfilesData = z.object({
  /** Chrome's own folder on this Mac; `null` where there is no Chrome (a box). */
  folder: z.string().nullable(),
  profiles: z.array(ChromeProfileRow),
});
export type ChromeProfilesData = z.infer<typeof ChromeProfilesData>;

export const chromeProfilesText = (d: ChromeProfilesData): string => {
  if (d.folder === null) return 'no Chrome on this machine\n';
  if (d.profiles.length === 0) return `no Chrome profiles in ${d.folder}\n`;
  const width = Math.max(...d.profiles.map((p) => p.dir.length));

  return d.profiles
    .map((p) => {
      const user = p.user === null ? '' : ` · ${p.user}`;
      const copies = p.copies.length === 0 ? '' : ` · copied as ${p.copies.join(', ')}`;

      return `${p.dir.padEnd(width)}  ${p.name}${user}${copies}\n`;
    })
    .join('');
};

/** The purpose a copy gets when none is given: `copy of admin_stena_user`. */
export const copyPurpose = (p: RealProfile): string => `copy of ${p.name}`;

/** A copy's own name from the real profile's (`admin_stena_user` → `admin-stena-user`). */
export const copyName = (p: RealProfile): string => {
  const name = p.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  return name === '' || name === 'default'
    ? `chrome-${p.dir.toLowerCase().replace(/ /g, '-')}`
    : name;
};
