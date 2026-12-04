import { afterEach, expect, test } from 'bun:test';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { fakeClaude, scriptClaude } from '../claude';

const made: string[] = [];

afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

const Call = z.object({
  hook_event_name: z.string(),
  tool_name: z.string(),
  tool_use_id: z.string(),
});

/** Runs the fake once on `steps` in a trusted folder, stdin closed. Returns its tool hook payloads. */
const toolHooks = async (steps: Parameters<typeof scriptClaude>[1]) => {
  const root = mkdtempSync(join(tmpdir(), 'fake-claude-ids-'));
  const fake = fakeClaude();

  made.push(root, fake.dir);
  const out = join(root, 'hooks.jsonl');
  const settings = join(root, 'settings.json');
  const command = `cat >> ${out}; echo >> ${out}`;
  const hooks = { hooks: [{ type: 'command', command }] };

  writeFileSync(settings, JSON.stringify({ hooks: { PreToolUse: [hooks], PostToolUse: [hooks] } }));
  writeFileSync(
    join(root, '.claude.json'),
    JSON.stringify({ projects: { [root]: { hasTrustDialogAccepted: true } } }),
  );
  scriptClaude(root, steps);
  const child = Bun.spawn([join(fake.dir, 'claude'), '--settings', settings, 'go'], {
    cwd: root,
    env: { PATH: fake.path, HOME: root },
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
  });

  await child.exited;

  return readFileSync(out, 'utf8')
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => Call.parse(JSON.parse(l)));
};

test('each tool call gets its own tool_use_id, shared by its PreToolUse and PostToolUse', async () => {
  const read = { tool_name: 'Read', tool_input: { file_path: 'src/cart.ts' } };
  const calls = await toolHooks([
    { hook: 'PreToolUse', payload: read },
    { hook: 'PostToolUse', payload: read },
    { hook: 'PreToolUse', payload: { tool_name: 'AskUserQuestion' } },
    { hook: 'PreToolUse' },
    { hook: 'PostToolUse' },
    { hook: 'PreToolUse', payload: { tool_name: 'Grep', tool_use_id: 'toolu_given' } },
  ]);
  expect(calls).toHaveLength(6);
  const [readPre, readPost, ask, bashPre, bashPost, given] = calls;

  expect(readPost?.tool_use_id).toBe(readPre?.tool_use_id ?? '');
  expect(bashPost?.tool_use_id).toBe(bashPre?.tool_use_id ?? '');
  expect(given?.tool_use_id).toBe('toolu_given');
  expect(new Set([readPre, ask, bashPre, given].map((c) => c?.tool_use_id)).size).toBe(4);
});

test.each([
  ['in `.fake-claude/` there', false],
  ['beside, in the folder `$HOME/fake-claude-out` names', true],
])('a run step runs its command in its folder; its log kept %s', async (_, beside) => {
  const root = mkdtempSync(join(tmpdir(), 'fake-claude-run-'));
  const kept = mkdtempSync(join(tmpdir(), 'fake-claude-out-'));
  const fake = fakeClaude();
  const as = ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com'];

  made.push(root, kept, fake.dir);
  writeFileSync(
    join(root, '.claude.json'),
    JSON.stringify({ projects: { [root]: { hasTrustDialogAccepted: true } } }),
  );
  if (beside) writeFileSync(join(root, 'fake-claude-out'), `${kept}\n`);
  scriptClaude(root, [
    { run: ['git', 'init', '-q', '-b', 'main'] },
    { write: { path: 'src/cart.ts', text: 'export const total = 0;\n' } },
    { run: ['git', 'add', '-A', 'src'] },
    { run: ['git', ...as, 'commit', '-qm', 'Fix the cart total.'] },
  ]);
  const child = Bun.spawn([join(fake.dir, 'claude'), 'go'], {
    cwd: root,
    env: { PATH: fake.path, HOME: root },
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
  });

  await child.exited;
  const log = Bun.spawnSync(['git', 'log', '--format=%s', '--name-only'], { cwd: root });
  const name = realpathSync(root).replace(/[^A-Za-z0-9]/g, '-');
  const out = beside ? join(kept, name) : join(root, '.fake-claude');
  const ran = readFileSync(join(out, 'run.jsonl'), 'utf8').trim().split('\n');

  expect(log.stdout.toString().trim().split('\n')).toEqual([
    'Fix the cart total.',
    '',
    'src/cart.ts',
  ]);
  expect(ran).toHaveLength(3);
  expect(existsSync(join(root, '.fake-claude'))).toBe(!beside);
});

test('`claude auth status` answers signed in and runs no turn: its script is left for a session', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fake-claude-auth-'));
  const fake = fakeClaude();

  made.push(root, fake.dir);
  scriptClaude(root, [{ write: { path: 'touched', text: 'a turn ran\n' } }]);
  const child = Bun.spawn([join(fake.dir, 'claude'), 'auth', 'status', '--json'], {
    cwd: root,
    env: { PATH: fake.path, HOME: root },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'ignore',
  });
  const said = await new Response(child.stdout).text();

  expect(await child.exited).toBe(0);
  expect(JSON.parse(said)).toMatchObject({ loggedIn: true });
  expect(existsSync(join(root, 'touched'))).toBe(false);
  expect(existsSync(join(root, '.fake-claude'))).toBe(false);
});
