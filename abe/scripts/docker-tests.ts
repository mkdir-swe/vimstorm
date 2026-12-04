/**
 * `bun run test:docker`: the Docker suites, one file after another, after the parallel run in
 * `bun run check` (OrbStack stops answering under its load). It runs the tests named with
 * `DOCKER_SUITE` in the files that call `dockerSuite`, under `ABE_DOCKER_TESTS=1`, and pulls the
 * Postgres image they run first. With no docker here (a macOS CI runner) it says so and passes,
 * unless `ABE_DOCKER_REQUIRED=1`; a Docker that is down or does not answer fails at once with what
 * to do.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { POSTGRES_IMAGE } from '../packages/core/src/box/workspace';
import { DOCKER_SUITE, dockerSays, dockerState } from '../packages/testing/src/docker-suite';

const ROOT = resolve(import.meta.dir, '..');

const files = [...new Bun.Glob('packages/*/src/**/*.test.ts').scanSync({ cwd: ROOT })]
  .filter((file) => readFileSync(join(ROOT, file), 'utf8').includes('dockerSuite('))
  .sort();

const d = dockerState(process.env);

if (d.state === 'missing') {
  console.log(dockerSays(d));
  // the Linux CI job, whose runner has Docker: none is a failure
  process.exit(process.env.ABE_DOCKER_REQUIRED === '1' ? 1 : 0);
}
const said = dockerSays(d);

if (said !== null) {
  console.error(said);
  process.exit(1);
}
if (dockerState(process.env, { image: POSTGRES_IMAGE }).state === 'no-image') {
  const pulled = Bun.spawnSync([d.bin, 'pull', '--quiet', POSTGRES_IMAGE], {
    stdout: 'inherit',
    stderr: 'inherit',
  });

  if (pulled.exitCode !== 0) process.exit(pulled.exitCode);
}
const ran = Bun.spawnSync(
  [
    process.execPath,
    'test',
    '--test-name-pattern',
    DOCKER_SUITE.replace(/[()]/g, '\\$&'),
    ...files.map((file) => `./${file}`),
  ],
  {
    cwd: ROOT,
    env: { ...process.env, ABE_DOCKER_TESTS: '1' },
    stdin: 'ignore',
    stdout: 'inherit',
    stderr: 'inherit',
  },
);

process.exit(ran.exitCode);
