import { describe, expect, test } from 'bun:test';
import {
  addProfiles,
  BrowserProfile,
  type ChromeFolder,
  migrationPlan,
  profileList,
  ProfileName,
  sourcedProfiles,
} from './browser-profiles';
import {
  copiedText,
  copyLocalState,
  copyName,
  copyTakes,
  readCopy,
  realProfiles,
} from './chrome-copies';
import { mergeSettings } from '../layer/settings/layers';

const dir = (name: string): ChromeFolder => ({ name, link: false });
const link = (name: string): ChromeFolder => ({ name, link: true });
const none = { profiles: [], default: null };

describe('a profile name', () => {
  test.each([
    ['work', true],
    ['work-admin', true],
    ['po-review2', true],
    ['Work', false],
    ['work_admin', false],
    ['-work', false],
    ['work-', false],
    ['', false],
    ['default', false],
  ])('%p is %p', (name, ok) => {
    expect(ProfileName.safeParse(name).success).toBe(ok);
  });

  test('a purpose is one non-empty line', () => {
    expect(BrowserProfile.safeParse({ name: 'work', purpose: '  ' }).success).toBe(false);
  });
});

describe('merging browser.profiles', () => {
  test('a lower Layer adds; a name given above keeps the upper purpose', () => {
    expect(
      addProfiles(
        [{ name: 'work', purpose: 'app user' }],
        [
          { name: 'work', purpose: 'mine' },
          { name: 'po-review', purpose: "product owner's login" },
        ],
      ),
    ).toEqual([
      { name: 'work', purpose: 'app user' },
      { name: 'po-review', purpose: "product owner's login" },
    ]);
  });

  test("the repo's first, then yours, each with its Layer", () => {
    const merged = mergeSettings([
      {
        place: 'repo',
        file: 'r.yaml',
        doc: { browser: { profiles: [{ name: 'work', purpose: 'app user' }] } },
      },
      {
        place: 'machine',
        file: 'm.yaml',
        doc: {
          browser: {
            profiles: [
              { name: 'work', purpose: 'dropped' },
              { name: 'po-review', purpose: 'po' },
            ],
          },
        },
      },
    ]);

    expect(merged.problems).toEqual([]);
    expect(sourcedProfiles(merged.explain('browser.profiles').layers)).toEqual([
      { name: 'work', purpose: 'app user', layer: 'repo' },
      { name: 'po-review', purpose: 'po', layer: 'individual' },
    ]);
  });

  test('a Layer naming the built-in default is refused', () => {
    const merged = mergeSettings([
      {
        place: 'machine',
        file: 'm.yaml',
        doc: { browser: { profiles: [{ name: 'default', purpose: 'x' }] } },
      },
    ]);

    expect(merged.problems.map((p) => p.code)).toEqual(['invalid-setting']);
  });
});

describe("1.0's two Chromes", () => {
  test('a folder and its -admin twin become work and work-admin, with links and your Layer', () => {
    expect(migrationPlan([dir('acme'), dir('acme-admin')], none)).toEqual({
      renames: [
        { from: 'acme', to: 'work' },
        { from: 'acme-admin', to: 'work-admin' },
      ],
      links: [
        { from: 'acme', to: 'work' },
        { from: 'acme-admin', to: 'work-admin' },
      ],
      profiles: [
        { name: 'work', purpose: 'app user' },
        { name: 'work-admin', purpose: 'admin' },
      ],
      default: 'work',
    });
  });

  test.each<[string, ChromeFolder[]]>([
    ['after the migration', [dir('work'), dir('work-admin'), link('acme'), link('acme-admin')]],
    ['work already there', [dir('work'), dir('acme'), dir('acme-admin')]],
    ['no twin', [dir('acme'), dir('other')]],
    ['one folder', [dir('acme')]],
    ['a third folder', [dir('acme'), dir('acme-admin'), dir('po')]],
    ['nothing', []],
  ])('%s: nothing renamed', (_, folders) => {
    expect(migrationPlan(folders, none).renames).toEqual([]);
  });

  test('your Layer keeps what it names already', () => {
    const plan = migrationPlan([dir('acme'), dir('acme-admin')], {
      profiles: [{ name: 'work', purpose: 'mine' }],
      default: 'work',
    });

    expect(plan.profiles).toEqual([{ name: 'work-admin', purpose: 'admin' }]);
    expect(plan.default).toBeNull();
  });
});

describe('the list', () => {
  test('nothing set anywhere: only the built-in default', () => {
    expect(
      profileList({ profiles: [], default: null, folders: null, stored: () => null, migrated: [] }),
    ).toEqual({
      profiles: [
        {
          name: 'default',
          purpose: 'empty · a fresh profile every start',
          layer: 'built-in',
          default: true,
          storedAt: null,
          folder: null,
          open: null,
          storedAgo: null,
          storeFailed: null,
          copied: null,
        },
      ],
      unlisted: [],
      migrated: [],
      missingDefault: null,
    });
  });

  test('a default no Layer has is said, and the built-in is in force', () => {
    const list = profileList({
      profiles: [{ name: 'work', purpose: 'app user', layer: 'repo' }],
      default: 'po-review',
      folders: [dir('work'), dir('old'), link('acme')],
      stored: () => null,
      migrated: [],
    });

    expect(list.missingDefault).toBe('po-review');
    expect(list.profiles.map((p) => [p.name, p.default, p.folder])).toEqual([
      ['work', false, true],
      ['default', true, null],
    ]);
    expect(list.unlisted).toEqual(['old']);
  });
});

/** Chrome's own `Local State` as it names its profiles (folder → name, account). */
const LOCAL_STATE = JSON.stringify({
  browser: { enabled_labs_experiments: [] },
  profile: {
    info_cache: {
      'Profile 3': { name: 'admin_stena_user', user_name: '', gaia_name: '' },
      Default: { name: 'Ada', user_name: 'ada@example.test', gaia_name: 'Ada Lovelace' },
      'Profile 2': { name: 'stena_user', user_name: '', gaia_name: 'Stena User' },
      'Guest Profile': { name: 'Guest' },
      'System Profile': { name: 'System' },
      '../escape': { name: 'nope' },
    },
  },
});

describe('your real Chrome profiles', () => {
  test("Local State's profiles by folder, never the guest or system one", () => {
    expect(realProfiles(LOCAL_STATE)).toEqual({
      ok: true,
      profiles: [
        { dir: 'Default', name: 'Ada', user: 'ada@example.test' },
        { dir: 'Profile 2', name: 'stena_user', user: 'Stena User' },
        { dir: 'Profile 3', name: 'admin_stena_user', user: null },
      ],
    });
  });

  test.each<[string, string, string[] | string]>([
    [
      "the profile menu's order first",
      JSON.stringify({
        profile: {
          info_cache: { Default: { name: 'a' }, 'Profile 10': { name: 'b' }, 'Profile 2': {} },
          profiles_order: ['Profile 10'],
        },
      }),
      ['Profile 10', 'Default', 'Profile 2'],
    ],
    ['no profiles yet', JSON.stringify({ profile: {} }), []],
    ['no JSON', '{', "Chrome's Local State is no JSON"],
    ['no profile object', JSON.stringify({ profile: 3 }), "Chrome's Local State names no profiles"],
  ])('%s', (_, text, want) => {
    const read = realProfiles(text);

    expect(read.ok ? read.profiles.map((p) => p.dir) : read.message).toEqual(want);
  });
});

describe('what a copy takes', () => {
  test.each<[string, boolean]>([
    ['Cookies', true],
    ['Extension Cookies', true],
    ['Login Data', true],
    ['Login Data For Account', true],
    ['Local Storage/leveldb/000003.log', true],
    ['Session Storage/MANIFEST-000001', true],
    ['IndexedDB/https_app.example.test_0.indexeddb.leveldb/CURRENT', true],
    ['Preferences', true],
    ['Secure Preferences', true],
    ['Web Data', true],
    ['Extensions/abc/1.0/manifest.json', true],
    ['Local Extension Settings/abc/000003.log', true],
    ['Service Worker/Database/CURRENT', true],
    ['History', true],
    ['Cache', false],
    ['Cache/Cache_Data/index', false],
    ['Code Cache/js/index', false],
    ['GPUCache', false],
    ['DawnWebGPUCache/data_0', false],
    ['Service Worker/CacheStorage/abc/index', false],
    ['Service Worker/ScriptCache/index', false],
    ['Shared Dictionary/cache', false],
    ['Sessions/Session_1', false],
    ['Favicons', false],
    ['LOCK', false],
    ['LOG.old', false],
    ['CacheX', true],
  ])('%s: %p', (path, takes) => {
    expect(copyTakes(path)).toBe(takes);
  });

  test("a copy's Local State: its one profile, Default, under the copy's name", () => {
    expect(JSON.parse(copyLocalState('work-admin'))).toEqual({
      profile: {
        info_cache: { Default: { name: 'work-admin', is_using_default_name: false } },
        last_used: 'Default',
        profiles_order: ['Default'],
      },
    });
  });
});

describe("a copy's record", () => {
  const at = new Date(2026, 10, 25, 12).toISOString();
  const record = { from: 'Profile 3', name: 'admin_stena_user', user: null, at };

  test.each<[string, string | undefined, typeof record | null]>([
    ['written by a copy', JSON.stringify(record), record],
    ['none', undefined, null],
    ['no JSON', '{', null],
    ['another shape', JSON.stringify({ from: 3 }), null],
  ])('%s', (_, text, want) => {
    expect(readCopy(text)).toEqual(want);
  });

  test('said as where from and when', () => {
    expect(copiedText(record)).toBe('copied from Profile 3 · admin_stena_user · 25 Nov');
  });

  test.each<[string, string]>([
    ['admin_stena_user', 'admin-stena-user'],
    ['Ada Lovelace', 'ada-lovelace'],
    ['Default', 'chrome-profile-3'],
    ['ÅÄÖ', 'chrome-profile-3'],
  ])("a copy's name from %p: %p", (name, want) => {
    expect(copyName({ dir: 'Profile 3', name, user: null })).toBe(want);
  });
});
