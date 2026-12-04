/**
 * Google Chrome on the Mac on a browser profile's own folder (#103), IO only, 1.0's rules
 * (`app/src/abe_command/browser.rs`): `open -n [-g] -a "Google Chrome" --args --user-data-dir=<dir>
 * --remote-debugging-port=0 …`, which hands Chrome to launchd; Chrome picks the debugging port
 * and writes it first in the folder's `DevToolsActivePort`. A second start on a running folder
 * opens its URLs there; `front` raises the running one (its first tab activated through DevTools)
 * instead of a second window. Its sign-ins are read through DevTools (`readSignIns`); a folder
 * no Chrome is open on is read by a headless Chrome started on it for the read, quit after.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { type Answered, type Chrome } from '@abe/core';
import { z } from 'zod';
import { readSignIns } from './browser-devtools';

const MAC_APP = '/Applications/Google Chrome.app';
/** Chrome itself: a folder's read runs it headless here, never handed to launchd. */
const MAC_BINARY: readonly string[] = [`${MAC_APP}/Contents/MacOS/Google Chrome`];
const HEADLESS: readonly string[] = ['--headless=new', 'about:blank'];
const OPEN: readonly string[] = ['open', '-n', '-a', MAC_APP, '--args'];
const FLAGS: readonly string[] = [
  '--remote-debugging-port=0',
  '--no-first-run',
  '--no-default-browser-check',
];
const START_MS = 15_000;
/** How long a Chrome whose DevTools closed is given to be seen gone, and its words to arrive. */
const QUIT_WAIT_MS = 2_000;

/**
 * How Chrome quit, for a message: its signal (a crash: SIGTRAP is its own CHECK) or exit code,
 * and its last fatal line when it printed one. Never a cookie: Chrome logs none.
 */
export const chromeQuit = (
  how: { exitCode: number | null; signalCode: string | number | null },
  stderr: string,
): string => {
  const fatal = stderr
    .split('\n')
    .filter((l) => /FATAL|Check failed/.test(l))
    .at(-1)
    ?.trim();
  const ended =
    how.signalCode !== null
      ? `Chrome crashed (${String(how.signalCode)}; its report in ~/Library/Logs/DiagnosticReports)`
      : `Chrome quit (exit ${String(how.exitCode)})`;

  return fatal === undefined ? ended : `${ended}: ${fatal}`;
};
const POLL_MS = 200;

export type ChromeOptions = {
  /** What runs Chrome, before its flags (default `open -n -a "Google Chrome" --args`). */
  command?: readonly string[];
  /** Chrome in front; otherwise `-g` after `open -n` keeps it behind the window in front. */
  front?: boolean;
  /** What runs Chrome for a folder's headless read, before its flags (default Chrome's binary). */
  headless?: readonly string[];
  /** More of Chrome's flags, after Abe's own. */
  flags?: readonly string[];
};

/** The command that starts the Chrome of `dir`, or hands `urls` to the one running on it. */
export const chromeArgv = (dir: string, urls: readonly string[], o: ChromeOptions = {}) => {
  const command = [...(o.command ?? OPEN)];
  const n = command.indexOf('-n');

  if (o.front !== true && n !== -1 && command[0] === 'open') command.splice(n + 1, 0, '-g');

  return [...command, `--user-data-dir=${dir}`, ...FLAGS, ...(o.flags ?? []), ...urls];
};

/** DevTools' HTTP endpoint the folder's `DevToolsActivePort` names, when it answers. */
const answering = async (dir: string): Promise<string | undefined> => {
  const file = join(dir, 'DevToolsActivePort');

  if (!existsSync(dir) || !existsSync(file)) return undefined;
  let port: number;

  try {
    port = Number(readFileSync(file, 'utf8').split('\n')[0]?.trim());
  } catch {
    return undefined;
  }
  if (!Number.isInteger(port) || port <= 0) return undefined;
  const endpoint = `http://127.0.0.1:${String(port)}`;

  try {
    const res = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(1000) });

    return res.ok ? endpoint : undefined;
  } catch {
    return undefined;
  }
};

/** Starts `argv` apart from this process: its own process group, nothing inherited, not waited on. */
const spawnApart = (argv: readonly string[]): Promise<boolean> =>
  new Promise((resolve) => {
    const [bin, ...args] = argv;

    if (bin === undefined) {
      resolve(false);

      return;
    }
    const child = spawn(bin, args, { detached: true, stdio: 'ignore' });

    child.once('error', () => {
      resolve(false);
    });
    child.once('spawn', () => {
      child.unref();
      resolve(true);
    });
  });

const Pages = z.array(z.object({ id: z.string(), type: z.string() }));

/** Its first page's tab activated through DevTools (`/json/activate`), which raises its window. */
const activate = async (endpoint: string): Promise<'activated' | 'no-page' | 'failed'> => {
  try {
    const listed = Pages.safeParse(
      await (await fetch(`${endpoint}/json/list`, { signal: AbortSignal.timeout(2000) })).json(),
    );
    const page = listed.success ? listed.data.find((t) => t.type === 'page') : undefined;

    if (page === undefined) return listed.success ? 'no-page' : 'failed';
    const res = await fetch(`${endpoint}/json/activate/${encodeURIComponent(page.id)}`, {
      signal: AbortSignal.timeout(2000),
    });

    return res.ok ? 'activated' : 'failed';
  } catch {
    return 'failed';
  }
};

export const macChrome = (
  o: ChromeOptions & { startMs?: number; pollMs?: number } = {},
): Chrome => {
  const startMs = o.startMs ?? START_MS;
  const pollMs = o.pollMs ?? POLL_MS;
  const fail = (message: string) =>
    ({ ok: false, error: { code: 'chrome-failed', message } }) as const;

  return {
    running: answering,
    open: async ({
      dir,
      urls,
      front,
    }): Promise<Answered<{ endpoint: string; started: boolean }>> => {
      const running = await answering(dir);

      if (running === undefined) {
        mkdirSync(dir, { recursive: true });
        rmSync(join(dir, 'DevToolsActivePort'), { force: true });
      }
      const argv = chromeArgv(dir, urls, front === undefined ? o : { ...o, front });

      if (!(await spawnApart(argv))) return fail(`${argv.slice(0, 4).join(' ')} did not start`);
      if (running !== undefined) return { ok: true, data: { endpoint: running, started: false } };
      for (let waited = 0; waited < startMs; waited += pollMs) {
        const endpoint = await answering(dir);

        if (endpoint !== undefined) return { ok: true, data: { endpoint, started: true } };
        await Bun.sleep(pollMs);
      }

      return fail(`Chrome did not start for ${dir}`);
    },
    // a Mac Chrome with every window closed still runs: a start on its folder opens one there
    front: async ({ dir, endpoint }) => {
      const done = await activate(endpoint);

      if (done === 'activated') return { ok: true, data: null };
      if (done === 'failed') return fail(`${endpoint} did not bring ${dir}'s Chrome to the front`);
      const argv = chromeArgv(dir, [], { ...o, front: true });

      return (await spawnApart(argv))
        ? { ok: true, data: null }
        : fail(`${argv.slice(0, 4).join(' ')} did not start`);
    },
    read: readSignIns,
    readFolder: async (dir, r = {}) => {
      if (!existsSync(dir)) return fail(`${dir} is no Chrome folder`);
      const open = await answering(dir);

      // yours open on it: its cookies, no tab opened in your window
      if (open !== undefined) return readSignIns(open, { cookiesOnly: true });
      rmSync(join(dir, 'DevToolsActivePort'), { force: true });
      const [bin, ...args] = [
        ...(o.headless ?? MAC_BINARY),
        `--user-data-dir=${dir}`,
        ...FLAGS,
        ...HEADLESS,
      ];

      if (bin === undefined) return fail('no Chrome to read with');
      let child: Bun.Subprocess<'ignore', 'ignore', 'pipe'>;

      try {
        child = Bun.spawn([bin, ...args], { stdin: 'ignore', stdout: 'ignore', stderr: 'pipe' });
      } catch {
        return fail(`${bin} did not start`);
      }
      // drained as it comes, so Chrome never blocks on it; its last words say why it quit
      const said = new Response(child.stderr).text().catch(() => '');
      const quitWhy = async (): Promise<string | undefined> => {
        await Promise.race([child.exited, Bun.sleep(QUIT_WAIT_MS)]);
        if (child.exitCode === null && child.signalCode === null) return undefined;

        return chromeQuit(
          child,
          await Promise.race([said, Bun.sleep(QUIT_WAIT_MS).then(() => '')]),
        );
      };

      try {
        for (let waited = 0; waited < startMs; waited += pollMs) {
          const endpoint = await answering(dir);

          if (endpoint !== undefined) {
            const read = await readSignIns(endpoint, { sites: r.sites });

            if (read.ok) return read;
            const quit = await quitWhy();

            return quit === undefined
              ? read
              : { ok: false, error: { ...read.error, message: `${read.error.message}; ${quit}` } };
          }
          if (child.exitCode !== null || child.signalCode !== null) break;
          await Bun.sleep(pollMs);
        }

        return fail(
          `Chrome did not start headless for ${dir}${await quitWhy().then((q) => (q === undefined ? '' : `: ${q}`))}`,
        );
      } finally {
        child.kill('SIGTERM');
        await Promise.race([child.exited, Bun.sleep(5_000)]);
        if (child.exitCode === null) child.kill('SIGKILL');
        rmSync(join(dir, 'DevToolsActivePort'), { force: true });
      }
    },
  };
};
