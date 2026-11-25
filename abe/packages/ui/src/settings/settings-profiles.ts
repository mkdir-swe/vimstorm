/**
 * Settings › Browser profiles (#103 S4; #345 split of `settings.ts`): the profiles' table, add /
 * rename / remove / default, a profile proposed for the repo, and Open: the profile's Chrome on
 * its own folder in front (the one open brought to the front), stored on its own when it closes.
 * Copy from Chrome…: one of your real Chrome profiles (`browser chrome-profiles`) picked, named,
 * and copied into a profile of yours (`browser copy`); a copy's row says where it came from and
 * is copied again (c, its ↻) or removed with its folder (⌫, its ✕).
 */
import { type ChromeProfilesData, type RealProfile, type SettingsDialogRules } from '@abe/core';
import { copiedText, copyName } from '@abe/core/chrome-copies';

import { type Node, type Table, type TableCell, type TableRow } from '../runtime/components';
import { menuMove, movedRow, PAGE_ROWS } from '../runtime/list-moves';
import { type Answer, type Refused } from '../runtime/runtime';
import { type ComboChoice, type SettingRow } from './settings-components';
import { type Line, pageLines } from './settings-rows';

import {
  type Adding,
  type Copying,
  type Out,
  PROFILES_KEY,
  PROFILES_PAGE,
  type ProfileLine,
  type SettingsState,
  addMode,
  addingOf,
  copyMode,
  copyingOf,
  downOf,
  edited,
  proposeMode,
  refusal,
  removingOf,
  same,
  status,
  typedChar,
} from './settings-state';
import { empty, page, settingNode } from './settings-view';

/** The page shown: the profiles' list and your real Chrome profiles, read at once. */
export const readProfiles = (s: SettingsState): Out => {
  const list = readList({ ...s, profiles: { ...s.profiles } });
  const chrome = readChrome(list.state);

  return { state: chrome.state, commands: [...list.commands, ...chrome.commands] };
};

const readList = (s: SettingsState): Out => {
  const runs = s.runs + 1;

  return {
    state: { ...s, runs },
    commands: [{ kind: 'run', id: `settings:profiles:${runs}`, argv: ['browser', 'list'] }],
  };
};

/** Your real Chrome profiles, each with the copies made of it: read again after a copy or removal. */
const readChrome = (s: SettingsState): Out => {
  const runs = s.runs + 1;

  return {
    state: { ...s, runs },
    commands: [
      { kind: 'run', id: `settings:profiles:${runs}`, argv: ['browser', 'chrome-profiles'] },
    ],
  };
};

/** A browser write (`add`, `remove`, `default`): its answer carries the list after it. */
const profileWrite = (s: SettingsState, argv: string[]): Out => {
  const runs = s.runs + 1;

  return {
    state: { ...s, runs },
    commands: [{ kind: 'run', id: `settings:profiles:${runs}`, argv: ['browser', ...argv] }],
  };
};

export const yours = (p: ProfileLine) => p.layer === 'individual';

const whose = (s: SettingsState, p: ProfileLine) => {
  switch (p.layer) {
    case 'built-in':
      return 'built-in';
    case 'individual':
      return 'yours';
    case 'repo':
      return `repo ${s.list?.scope.repo ?? '?'}`;
    default:
      return p.layer;
  }
};

/**
 * A profile's sign-ins as the table says them: its Chrome open now, when they were stored for
 * your boxes (its Chrome folder keeps them here either way), a store on its own that failed.
 */
const signInsOf = (s: SettingsState, p: ProfileLine): TableCell => {
  if (p.layer === 'built-in') return { text: 'none · a fresh profile every start', hue: 'dim' };
  const c = s.copying;

  if (c?.name === p.name) return { text: `copying ${c.from} again…`, hue: 'accent' };
  const stored =
    p.storedAt === null ? 'not stored' : `stored ${p.storedAgo ?? p.storedAt.slice(0, 10)}`;
  const failed = p.storeFailed === null ? '' : ` · last store failed: ${p.storeFailed}`;
  // a copy: where its sign-ins came from first, what was stored after (the whole on hover)
  const copied = p.copied === null ? '' : `${copiedText(p.copied)} · `;
  const text = `${p.open === true ? 'open now · ' : ''}${copied}${stored}${failed}`;
  const hover = p.copied === null ? {} : { tooltip: text };

  if (p.open === true) return { text, hue: 'accent', ...hover };

  return {
    text,
    // a copy is signed in where you are: not stored only matters to your boxes
    hue: p.storeFailed !== null || (p.storedAt === null && p.copied === null) ? 'warn' : 'dim',
    ...hover,
  };
};

/**
 * Open (⏎, or its button): the profile's Chrome in front on its own folder, the one open on it
 * brought to the front; it is stored on its own when it closes.
 */
export const openProfile = (s: SettingsState, p: ProfileLine): Out =>
  p.layer === 'built-in'
    ? {
        state: s,
        commands: [status('default is the built-in empty profile: nothing to sign in to')],
      }
    : profileWrite(s, ['open', p.name, '--front']);

/**
 * A key on a profile line: Space default, r rename and ⌫ remove (yours; a copy's folder with it),
 * c a copy copied again, ⌘⏎ propose for the repo.
 */
export const profileKey = (
  r: SettingsDialogRules,
  s: SettingsState,
  p: ProfileLine,
  key: string,
): Out | undefined => {
  if (key === 'r') {
    if (!yours(p))
      return {
        state: s,
        commands: [status(`${p.name} is ${whose(s, p)}'s: only yours are renamed here`)],
      };

    return same({ ...s, mode: addMode({ name: null, text: p.name, from: p.name }) });
  }
  if (key === '<Space>')
    return p.default
      ? same(s)
      : profileWrite(s, ['default', p.layer === 'built-in' ? 'none' : p.name]);
  if (key === '<BS>' || key === '<Del>') {
    if (!yours(p))
      return {
        state: s,
        commands: [
          status(`${p.name} is ${whose(s, p)}'s: ⌘⏎ on a value of yours proposes a change`),
        ],
      };

    return same({
      ...s,
      mode: { kind: 'remove', name: p.name, ...(p.copied === null ? {} : { copied: p.copied }) },
    });
  }
  if (key === 'c') return copyAgain(s, p);
  if (key === '<D-CR>') return proposeProfile(r, s, p);

  return undefined;
};

/** `Remove po-review? y / n`; a copy's Chrome folder goes with it (`--forget`). */
export const removeKey = (s: SettingsState, name: string, copy: boolean, key: string): Out => {
  if (key === 'y' || key === 'Y')
    return profileWrite({ ...s, mode: undefined }, ['remove', name, ...(copy ? ['--forget'] : [])]);
  if (key === 'n' || key === 'N' || key === '<Esc>') return same({ ...s, mode: undefined });

  return same(s);
};

/**
 * Add profile…: the name, ⏎, the purpose, ⏎ adds it to your Layer; a rename: the new name, ⏎.
 * Esc leaves it.
 */
export const addKey = (s: SettingsState, a: Adding, key: string): Out => {
  if (key === '<Esc>') return same({ ...s, mode: undefined });
  if (key !== '<CR>')
    return same({ ...s, mode: addMode({ ...a, text: edited(a.text, key), error: undefined }) });
  const text = a.text.trim();

  if (a.name === null) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(text) || text === 'default')
      return same({
        ...s,
        mode: addMode({ ...a, error: 'a profile is a name of a-z, 0-9 and -' }),
      });
    if (a.from !== undefined)
      return text === a.from
        ? same({ ...s, mode: undefined })
        : profileWrite({ ...s, mode: undefined }, ['rename', a.from, text]);

    return same({ ...s, mode: addMode({ name: text, text: '' }) });
  }
  if (text === '') return same({ ...s, mode: addMode({ ...a, error: 'a purpose, one line' }) });

  return profileWrite({ ...s, mode: undefined }, ['add', a.name, `--purpose=${text}`]);
};

/**
 * `browser list`, `browser chrome-profiles` or a write answered: the list kept (a write's `list`),
 * or why not. A copy's answer lands with the dialog closed too: its status alone then.
 */
export const profilesAnswered = (s0: SettingsState, input: Answer | Refused): Out => {
  const s =
    input.command === 'browser copy' && s0.copying?.id === input.id
      ? { ...s0, copying: undefined }
      : s0;

  if (!input.reply.ok) {
    const why = refusal(input.reply.error);
    const down = downOf(input.reply.error);

    if (input.command === 'browser list') return same({ ...s, profiles: { ...s.profiles, down } });
    if (input.command === 'browser chrome-profiles')
      return same({ ...s, profiles: { ...s.profiles, chrome: { down } } });

    return { state: s, commands: [status(why)] };
  }
  if (input.command === 'browser list')
    return same({ ...s, profiles: { ...s.profiles, data: input.reply.data, down: undefined } });
  if (input.command === 'browser chrome-profiles')
    return same(
      pickKept({ ...s, profiles: { ...s.profiles, chrome: { data: input.reply.data } } }),
    );
  if (input.command === 'browser copy' && !s.open)
    return { state: s, commands: [status(input.reply.data.done)] };
  if (
    input.command === 'browser add' ||
    input.command === 'browser rename' ||
    input.command === 'browser remove' ||
    input.command === 'browser default' ||
    input.command === 'browser copy'
  ) {
    const listed = {
      ...s,
      profiles: { ...s.profiles, data: input.reply.data.list, down: undefined },
    };
    // the copies made of each real profile changed: read again
    const chrome =
      input.command === 'browser add' || input.command === 'browser default'
        ? same(listed)
        : readChrome(listed);

    return { state: chrome.state, commands: [status(input.reply.data.done), ...chrome.commands] };
  }
  if (input.command === 'browser open') {
    const d = input.reply.data;
    const again = readList(s);

    return {
      state: again.state,
      commands: [
        status(
          `${d.name}'s Chrome is ${d.started ? 'open' : 'in front'}: sign in there; its sign-ins are kept in its folder and stored when it closes`,
        ),
        ...again.commands,
      ],
    };
  }

  return same(s);
};

/** A profile's Chrome opened, closed or stored on its own: the table read again while shown. */
export const profilesChanged = (s: SettingsState): Out =>
  s.profiles?.data === undefined ? same(s) : readList(s);

// ---------------------------------------------------------------- Copy from Chrome…

/** `browser copy`: the real profile `from` into `name` (`again`: its copy replaced). */
const copyRun = (s: SettingsState, from: string, name: string, again: boolean): Out => {
  if (s.copying !== undefined)
    return {
      state: s,
      commands: [status(`${s.copying.from} is being copied into ${s.copying.name}: one at a time`)],
    };
  const runs = s.runs + 1;
  const id = `settings:copy:${runs}`;

  return {
    state: { ...s, runs, copying: { id, from, name } },
    commands: [
      status(`Copying ${from} into ${name}…`),
      {
        kind: 'run',
        id,
        argv: [
          'browser',
          'copy',
          `--from=${from}`,
          `--name=${name}`,
          ...(again ? ['--again'] : []),
        ],
      },
    ],
  };
};

/** c (or its ↻): a copy's real profile copied into it again, its Chrome closed. */
export const copyAgain = (s: SettingsState, p: ProfileLine): Out =>
  p.copied === null
    ? {
        state: s,
        commands: [status(`${p.name} is no copy of a Chrome profile: Copy from Chrome… makes one`)],
      }
    : copyRun(s, p.copied.from, p.name, true);

/** A real profile as the pick says it: `Profile 3 · admin_stena_user · you@… · copied as x`. */
const realText = (p: ChromeProfilesData['profiles'][number]): string => {
  const words = [
    p.dir,
    ...(p.name === p.dir ? [] : [p.name]),
    ...(p.user === null ? [] : [p.user]),
  ];
  const copies = p.copies.length === 0 ? '' : ` · copied as ${p.copies.join(', ')}`;

  return `${words.join(' · ')}${copies}`;
};

/** The real profiles the pick shows, filtered as typed. */
const realShown = (s: SettingsState, filter: string) => {
  const f = filter.toLowerCase();

  return (s.profiles?.chrome?.data?.profiles ?? []).filter((p) =>
    realText(p).toLowerCase().includes(f),
  );
};

/** Your real profiles read again under an open pick: its cursor kept on the list. */
const pickKept = (s: SettingsState): SettingsState => {
  const c = copyingOf(s);

  if (c?.step !== 'pick') return s;
  const n = realShown(s, c.filter).length;

  return { ...s, mode: copyMode({ ...c, cursor: Math.max(0, Math.min(c.cursor, n - 1)) }) };
};

/** ⏎ on Copy from Chrome… (or a click): the pick open, your real profiles read when not yet. */
export const copyOpened = (s: SettingsState): Out => {
  const c = copyingOf(s);

  // open: a click on its combo again closes it; a name being typed stays
  if (c !== undefined) return same(c.step === 'pick' ? { ...s, mode: undefined } : s);
  if (s.copying !== undefined)
    return {
      state: s,
      commands: [status(`${s.copying.from} is being copied into ${s.copying.name}: one at a time`)],
    };
  const opened = { ...s, mode: copyMode({ step: 'pick', cursor: 0, filter: '' }) };

  return s.profiles?.chrome?.data === undefined ? readChrome(opened) : same(opened);
};

/** The pick's click on its `i`th real profile: picked as ⏎ picks it. */
export const copyChoice = (s: SettingsState, c: Copying, at: number): Out =>
  c.step === 'pick'
    ? copyKey({ ...s, mode: copyMode({ ...c, cursor: at }) }, { ...c, cursor: at }, '<CR>')
    : same(s);

/** Text pasted into the pick's filter or the name. */
export const copyText = (s: SettingsState, c: Copying, text: string): SettingsState =>
  c.step === 'pick'
    ? { ...s, mode: copyMode({ ...c, filter: c.filter + text, cursor: 0 }) }
    : { ...s, mode: copyMode({ ...c, text: c.text + text, error: undefined }) };

/**
 * Copy from Chrome…'s keys: the pick filters as typed (↑ ↓ ⌃P ⌃N move), ⏎ takes the profile and
 * types its copy's name in place, ⏎ copies; Esc leaves.
 */
export const copyKey = (s: SettingsState, c: Copying, key: string): Out => {
  if (key === '<Esc>') return same({ ...s, mode: undefined });
  if (c.step === 'pick') {
    const shown = realShown(s, c.filter);
    const m = menuMove(key, PAGE_ROWS);

    if (m !== undefined)
      return same({ ...s, mode: copyMode({ ...c, cursor: movedRow(m, c.cursor, shown.length) }) });
    if (key === '<CR>') {
      const p = shown[c.cursor];

      if (p === undefined) return same(s);
      const from: RealProfile = { dir: p.dir, name: p.name, user: p.user };

      return same({ ...s, mode: copyMode({ step: 'name', from, text: copyName(from) }) });
    }
    if (key === '<BS>')
      return same({ ...s, mode: copyMode({ ...c, filter: c.filter.slice(0, -1), cursor: 0 }) });
    const typed = typedChar(key);

    return typed === undefined
      ? same(s)
      : same({ ...s, mode: copyMode({ ...c, filter: c.filter + typed, cursor: 0 }) });
  }
  if (key !== '<CR>')
    return same({ ...s, mode: copyMode({ ...c, text: edited(c.text, key), error: undefined }) });
  const name = c.text.trim();
  const refused = (error: string) => same({ ...s, mode: copyMode({ ...c, error }) });

  if (!/^[a-z0-9][a-z0-9-]*$/.test(name) || name === 'default')
    return refused('a profile is a name of a-z, 0-9 and -');
  const there = s.profiles?.data?.profiles.find((p) => p.name === name);

  if (there !== undefined)
    return refused(
      there.copied === null
        ? `${name} is a profile already`
        : `${name} is a profile already: c on its row copies it again`,
    );

  return copyRun({ ...s, mode: undefined }, c.from.dir, name, false);
};

/** Copy from Chrome…'s row: its combo of your real profiles, then the copy's name typed in place. */
const copyNode = (s: SettingsState, at: number): SettingRow => {
  const c = copyingOf(s);
  const focused = s.focus === 'page' && s.row === at;
  const chrome = s.profiles?.chrome;
  const running = s.copying;
  const control = ((): SettingRow['props']['control'] => {
    if (c?.step === 'name') return { kind: 'field', text: c.text, editing: true, size: 'short' };
    if (running !== undefined)
      return { kind: 'value', text: `copying ${running.from} into ${running.name}…` };
    const value = (() => {
      if (chrome?.down !== undefined) return "Chrome's profiles not read";
      if (chrome?.data === undefined) return "reading Chrome's profiles…";

      return chrome.data.profiles.length === 0 ? 'no Chrome profiles' : 'Choose a profile…';
    })();

    if (c?.step !== 'pick') return { kind: 'combo', value };
    const choices: ComboChoice[] = realShown(s, c.filter).map((p, i) => ({
      id: `settings:choice:${i}`,
      text: realText(p),
    }));

    return { kind: 'combo', value, open: { choices, cursor: c.cursor, filter: c.filter } };
  })();
  const hint = (() => {
    if (c?.step === 'name') return '⏎ copy · Esc leave';
    if (c?.step === 'pick') return '⏎ choose · Esc leave';

    return '⏎ choose a Chrome profile to copy';
  })();

  return {
    kind: 'SettingRow',
    id: `settings:line:${at}`,
    props: {
      label: c?.step === 'name' ? `Copy ${c.from.dir} as` : 'Copy from Chrome',
      control,
      help: 'its sign-ins, not its caches; Chrome itself untouched',
      source:
        chrome?.down === undefined
          ? { text: chrome?.data?.folder ?? '' }
          : { text: chrome.down, tone: 'warn' },
      ...(focused ? { focused, hint } : {}),
      ...(c?.step === 'name' && c.error !== undefined ? { error: c.error } : {}),
    },
  };
};

/** ⌘⏎ on a profile of yours: the repo's list with it added, proposed as one pull request. */
const proposeProfile = (r: SettingsDialogRules, s: SettingsState, p: ProfileLine): Out => {
  if (!yours(p)) return { state: s, commands: [status(`${p.name} is ${whose(s, p)}'s already`)] };
  const listed = s.list?.rows.find((l) => l.key === PROFILES_KEY);

  if (listed === undefined || s.list === undefined)
    return { state: s, commands: [status('Settings are not read yet')] };
  const offer = r.offer(listed, s.list.scope);

  if (!offer.ok) return { state: s, commands: [status(`Browser profiles: ${offer.message}`)] };
  const repo = (s.profiles?.data?.profiles ?? []).filter((x) => x.layer === 'repo');
  const value = [...repo, p].map((x) => ({ name: x.name, purpose: x.purpose }));
  const names = (xs: readonly { name: string }[]) =>
    xs.length === 0 ? 'none' : xs.map((x) => x.name).join(', ');

  return same({
    ...s,
    mode: proposeMode({
      row: PROFILES_KEY,
      key: PROFILES_KEY,
      field: null,
      label: 'Browser profiles',
      from: names(repo),
      words: null,
      value: { kind: 'fixed', text: names(value), typed: JSON.stringify(value) },
      reason: '',
      focus: 'reason',
    }),
  });
};

/** What is typed in place: `Name: qa▏`, `qa · Purpose: …`, `Rename: po-review▏`, its error after. */
const typing = (a: Adding): TableCell => {
  const what = a.name === null ? 'Name' : `${a.name} · Purpose`;

  return {
    text: `${a.from === undefined ? what : 'Rename'}: ${a.text}▏${
      a.error === undefined ? '' : `  ${a.error}`
    }`,
    hue: a.error === undefined ? 'accent' : 'bad',
  };
};

/** A profile's Open button: its Chrome started, or the open one brought to the front. */
const openCell = (p: ProfileLine, at: number): TableCell =>
  p.layer === 'built-in'
    ? {}
    : {
        id: `settings:open:${at}`,
        text: 'Open',
        hue: 'accent',
        tooltip:
          p.open === true
            ? `Bring ${p.name}'s Chrome to the front`
            : `${p.name}'s Chrome on its own folder, to sign in`,
      };

/** A copy's ↻: its real profile copied into it again. */
const againCell = (p: ProfileLine, at: number): TableCell =>
  p.copied === null
    ? {}
    : {
        id: `settings:again:${at}`,
        text: '↻',
        hue: 'accent',
        tooltip: `Copy ${p.copied.from} (${p.copied.name}) into ${p.name} again, its Chrome closed`,
      };

/** A profile of yours' ✕: removed from your Layer (a copy's folder with it), after y. */
const removeCell = (p: ProfileLine, at: number): TableCell =>
  !yours(p)
    ? {}
    : {
        id: `settings:remove:${at}`,
        text: '✕',
        hue: 'dim',
        tooltip:
          p.copied === null
            ? `Remove ${p.name} from your Layer`
            : `Remove ${p.name} and its Chrome folder; ${p.copied.from} can be copied again`,
      };

/** A click on a profile row's button: `settings:open|again|remove:<at>`. */
export const profileButton = (
  r: SettingsDialogRules,
  s: SettingsState,
  id: string,
  line: (at: number) => Line | undefined,
): Out | undefined => {
  const m = /^settings:(open|again|remove):(\d+)$/.exec(id);

  if (m === null) return undefined;
  const at = Number(m[2]);
  const l = line(at);

  if (l?.kind !== 'profile') return same(s);
  const next: SettingsState = { ...s, focus: 'page', row: at, moved: true, mode: undefined };

  if (m[1] === 'open') return openProfile(next, l.profile);
  if (m[1] === 'again') return copyAgain(next, l.profile);

  return profileKey(r, next, l.profile, '<BS>') ?? same(next);
};

/**
 * Browser profiles' table: Name · Purpose · Sign-ins (a copy's source first) · Default · Open ·
 * ↻ (a copy's Copy again) · ✕ (yours removed), then Add profile…; a rename typed in its own row,
 * the whole row given to it.
 */
const profilesTable = (s: SettingsState, ls: readonly { line: Line; at: number }[]): Table => {
  const a = addingOf(s);
  const rows: TableRow[] = ls.map(({ line, at }) => {
    if (line.kind !== 'profile')
      return {
        id: `settings:line:${at}`,
        cells: [
          a === undefined || a.from !== undefined
            ? { text: 'Add profile…', hue: 'accent' }
            : typing(a),
        ],
      };
    const p = line.profile;

    if (a?.from === p.name) return { id: `settings:line:${at}`, cells: [typing(a)] };

    return {
      id: `settings:line:${at}`,
      cells: [
        { text: p.name },
        { text: p.purpose, hue: 'dim' },
        signInsOf(s, p),
        p.default ? { mark: '●', hue: 'accent', tooltip: 'the default' } : {},
        openCell(p, at),
        againCell(p, at),
        removeCell(p, at),
      ],
    };
  });
  const focused = ls.find(({ at }) => s.focus === 'page' && s.row === at);

  return {
    kind: 'Table',
    id: 'settings:profiles',
    props: {
      columns: [
        { label: 'Name', width: { fixed: 120 } },
        { label: 'Purpose', width: { fixed: 150 } },
        { label: 'Sign-ins', width: { flex: 1 } },
        { label: 'Default', width: { fixed: 60 }, align: 'end' },
        { label: '', width: { fixed: 44 }, align: 'end' },
        { label: '', width: { fixed: 24 }, align: 'end' },
        { label: '', width: { fixed: 24 }, align: 'end' },
      ],
      rows,
      ...(focused === undefined ? {} : { selected: `settings:line:${focused.at}` }),
      foot:
        focused?.line.kind === 'add-profile'
          ? [{ keys: '⏎', label: 'add a profile of yours' }]
          : [
              { keys: '⏎', label: 'open' },
              ...(focused?.line.kind === 'profile' && focused.line.profile.copied !== null
                ? [{ keys: 'c', label: 'copy again' }]
                : []),
              { keys: 'r', label: 'rename' },
              { keys: 'Space', label: 'set default' },
              { keys: '⌫', label: 'remove' },
              { keys: '⌘⏎', label: 'propose for the repo' },
            ],
    },
  };
};

/** Browser profiles' page: the table in the Profiles row's place, then the default's row. */
export const profilesPage = (
  r: SettingsDialogRules,
  s: SettingsState,
  crumbs: string[],
  scope: string,
): Node => {
  const ls = pageLines(r, s, PROFILES_PAGE).map((line, at) => ({ line, at }));
  const table = ls.filter(({ line }) => line.kind === 'profile' || line.kind === 'add-profile');
  const settings = ls.flatMap(({ line, at }) =>
    line.kind === 'setting' ? [settingNode(r, s, line, at)] : [],
  );
  const copy = ls.flatMap(({ line, at }) => (line.kind === 'copy-chrome' ? [copyNode(s, at)] : []));
  const down = s.profiles?.down;
  const top: Node[] =
    table.length > 0
      ? [profilesTable(s, table)]
      : [
          empty(
            down === undefined
              ? 'Reading browser profiles…'
              : `${down} · profiles read when it is back`,
          ),
        ];
  const removing = removingOf(s);
  const ask: Node[] =
    removing === undefined
      ? []
      : [
          {
            kind: 'SettingsNote',
            props: {
              text:
                removing.copied === undefined
                  ? `Remove ${removing.name} from your Layer?  y / n`
                  : `Remove ${removing.name} from your Layer and delete its Chrome folder? ${removing.copied.from} can be copied again.  y / n`,
            },
          },
        ];

  return page(
    crumbs,
    scope,
    [
      {
        kind: 'SettingsGroup',
        id: 'settings:group:0',
        props: { caption: 'Browser profiles', note: "the repo's shared ones, then yours" },
        children: [...top, ...ask, ...copy],
      },
      {
        kind: 'SettingsGroup',
        id: 'settings:group:1',
        props: { note: 'A verify step names its profile; Before and After use the same one' },
        children: settings,
      },
    ],
    s.row,
  );
};
