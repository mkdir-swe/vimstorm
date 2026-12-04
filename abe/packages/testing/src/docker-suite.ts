/**
 * The Docker suites: the tests that run a real Docker. They run only under `ABE_DOCKER_TESTS=1`,
 * which `bun run test:docker` sets after the parallel run (OrbStack stops answering under its
 * load), and only the tests whose names carry `DOCKER_SUITE`. There, a Docker that is installed but
 * does not answer fails the file at once with what to do, instead of each test timing out.
 */
import { findDocker } from '@abe/ports';

/** In the name of every describe that needs a real Docker: `bun run test:docker` picks them by it. */
export const DOCKER_SUITE = '(Docker)';

/** How long `docker info` may take before Docker counts as hung. */
export const DOCKER_ANSWER_MS = 20_000;

export type DockerState =
  | { state: 'missing' }
  | { state: 'down' | 'up'; bin: string }
  | { state: 'hung'; bin: string; ms: number }
  | { state: 'no-image'; bin: string; image: string };

/** What a Docker that cannot run the suites is told to do, or null when it can. */
export const dockerSays = (d: DockerState): string | null => {
  switch (d.state) {
    case 'missing':
      return 'No docker on PATH: the Docker suites are skipped.';
    case 'down':
      return `Docker is not running (\`${d.bin} info\` failed). Start it (OrbStack: \`orb start\`), then run \`bun run test:docker\`.`;
    case 'hung':
      return `Docker did not answer \`${d.bin} info\` in ${d.ms / 1000}s. Restart it (OrbStack: \`orb restart\`), then run \`bun run test:docker\`.`;
    case 'no-image':
      return `Docker has no ${d.image}: run \`${d.bin} pull ${d.image}\`, or \`bun run test:docker\`, which pulls it.`;
    case 'up':
      return null;
  }
};

/** `docker info` within `ms` (`DOCKER_ANSWER_MS`); with `image`, whether Docker has it too. */
export const dockerState = (
  env: Record<string, string | undefined>,
  o: { image?: string; ms?: number } = {},
): DockerState => {
  const { image, ms = DOCKER_ANSWER_MS } = o;
  const bin = findDocker(env);

  if (bin === null) return { state: 'missing' };
  const run = (args: readonly string[]) =>
    Bun.spawnSync([bin, ...args], {
      env,
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
      timeout: ms,
    });
  const info = run(['info', '--format', '{{.ServerVersion}}']);

  if (info.exitedDueToTimeout === true) return { state: 'hung', bin, ms };
  if (info.exitCode !== 0) return { state: 'down', bin };
  if (image === undefined) return { state: 'up', bin };
  const inspect = run(['image', 'inspect', image]);

  if (inspect.exitedDueToTimeout === true) return { state: 'hung', bin, ms };

  return inspect.exitCode === 0 ? { state: 'up', bin } : { state: 'no-image', bin, image };
};

const seen = new Map<string, DockerState>();

/**
 * Whether a Docker suite on `image` runs: false outside `bun run test:docker` and where there is
 * no Docker; throws `dockerSays`' message where Docker is down, hung or lacks the image.
 */
export const dockerSuite = (image: string): boolean => {
  if (process.env.ABE_DOCKER_TESTS !== '1') return false;
  const d = seen.get(image) ?? dockerState(process.env, { image });

  seen.set(image, d);
  if (d.state === 'missing') return false;
  const said = dockerSays(d);

  if (said !== null) throw new Error(said);

  return true;
};
