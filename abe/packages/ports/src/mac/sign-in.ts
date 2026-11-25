/**
 * Sign-ins on the Mac, IO only (core's `browser/sign-in.ts` has the rules): a process's argv by
 * `ps`, the aws config, a sign-in tool run to its end, and Abe's opener written where `$BROWSER`
 * names it.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type SignInTools } from '@abe/core';
import { type Env } from './locations';
import { runOwn, runProcess } from './process';

export const macSignInTools = (env: Env): SignInTools => ({
  argsOf: async (pid) => {
    if (!Number.isInteger(pid) || pid <= 0) return undefined;
    const ps = await runOwn(['ps', '-o', 'args=', '-p', String(pid)]);
    const line = ps.stdout.trim();

    return ps.exit === 0 && line !== '' ? line.split(/\s+/) : undefined;
  },
  awsConfig: () => {
    try {
      return readFileSync(env.AWS_CONFIG_FILE ?? join(env.HOME ?? '', '.aws', 'config'), 'utf8');
    } catch {
      return '';
    }
  },
  run: async (argv, e, timeoutMs) => {
    const [bin, ...args] = argv;
    const found = bin === undefined ? null : Bun.which(bin, { PATH: e.PATH ?? '' });

    if (found === null)
      return { exit: 127, stdout: '', stderr: `${bin ?? ''} is not installed (not on PATH)` };

    return runProcess([found, ...args], e, undefined, timeoutMs);
  },
});

/** Writes the opener `script` at `path` (mode 755) unless it holds it already; atomically. */
export const writeSignInOpener = (path: string, script: string): void => {
  try {
    if (readFileSync(path, 'utf8') === script) return;
  } catch {
    // none yet
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const aside = `${path}.${String(process.pid)}`;

  writeFileSync(aside, script, { mode: 0o755 });
  renameSync(aside, path);
};
