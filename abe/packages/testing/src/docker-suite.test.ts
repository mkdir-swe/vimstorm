import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dockerSays, dockerState } from './docker-suite';

const root = mkdtempSync(join(tmpdir(), 'abe-docker-suite-'));

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A `docker` first on PATH running `body`. */
const fakeDocker = (name: string, body: string) => {
  const dir = join(root, name);

  mkdirSync(dir);
  writeFileSync(join(dir, 'docker'), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, 'docker'), 0o755);

  return { PATH: `${dir}:/usr/bin:/bin`, HOME: root };
};

describe('whether the Docker suites can run', () => {
  test.each([
    ['answers, image there', 'exit 0', null],
    [
      'down',
      'echo "Cannot connect to the Docker daemon" >&2; exit 1',
      'Docker is not running (`<bin> info` failed). Start it (OrbStack: `orb start`), then run `bun run test:docker`.',
    ],
    [
      'hangs',
      'exec sleep 30',
      'Docker did not answer `<bin> info` in 0.3s. Restart it (OrbStack: `orb restart`), then run `bun run test:docker`.',
    ],
    [
      'answers, no image',
      '[ "$1" = info ] && exit 0; exit 1',
      'Docker has no postgres:17-alpine: run `<bin> pull postgres:17-alpine`, or `bun run test:docker`, which pulls it.',
    ],
  ])('%s', (name, body, said) => {
    const env = fakeDocker(name.replace(/\W+/g, '-'), body);
    const started = Date.now();
    const d = dockerState(env, { image: 'postgres:17-alpine', ms: 300 });
    const bin = join(root, name.replace(/\W+/g, '-'), 'docker');

    expect(dockerSays(d)).toBe(said === null ? null : said.replace('<bin>', bin));
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
