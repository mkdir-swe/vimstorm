/**
 * A card's launch with an enabled environment's aws login expired or missing: serve signs it in
 * (`LoginRefresh`, the login's page in its Chrome) and the launch waits quietly up to the wait,
 * then goes on. One still not signed in is left to the launch: a Factory run starts at Needs you
 * and goes on by itself once it lands. Each environment on for agents (prod too when `--prod` turns
 * it on for the run) whose aws profile your Layer names is read once per profile, all at once,
 * each within `timeoutMs`; one with no profile is skipped, and one with no answer in time is left
 * alone (nothing was learnt). A box's launch is read on the Mac too: its keys are synced from here.
 * With nothing to sign in with (no sign-ins here, a profile with no SSO login) the launch is
 * refused as before: a session can't sign in to it.
 */
import {
  type AbeEnv,
  type Credentials,
  type LoginId,
  type Outcome,
  loginFix,
  refused,
  syncedEnvs,
  withOwnReach,
} from '@abe/core';
import { type LoginRefresh, type Waiter } from '../logins';

/** Whether a profile gives keys now (`InstallRepo.awsCredentials`); why not, an expired login. */
export type AwsLoginCheck = (profile: string) => Promise<{ ok: true } | { ok: false; why: string }>;

/** How long one profile's read may take before the launch goes on without its answer. */
export const AWS_LOGIN_TIMEOUT_MS = 8_000;

/** The environments a launch's session reaches: those `on` for agents, prod when `prodOn`. */
export const launchEnvs = (
  on: (env: AbeEnv) => boolean | undefined,
  prodOn: boolean,
): readonly AbeEnv[] => withOwnReach(syncedEnvs(on), prodOn);

/** An aws login a launch goes on without: its environments, why, and its sign-in's landing. */
export type AwsLoginLeft = {
  envs: readonly AbeEnv[];
  profile: string;
  login: LoginId;
  why: string;
  landed: Promise<void>;
};

/** Why a run waits on the aws logins `left` (its Needs you); null: none. */
export const awsLoginsReason = (left: readonly AwsLoginLeft[]): string | null =>
  left.length === 0 ? null : left.map((l) => `${l.envs.join(' and ')}: ${l.why}`).join('\n');

/**
 * Each enabled environment's aws login, signed in when expired (`refresh`, waited on up to its
 * wait, all at once): the ones left not signed in, their sign-ins open; refused
 * `aws-login-expired` when one has nothing to sign in with, naming each and its sign-in.
 */
export const awsLoginsSignedIn = async (o: {
  check: AwsLoginCheck | undefined;
  refresh?: Pick<LoginRefresh, 'awsKeys'> | undefined;
  credentials: Credentials | undefined;
  envs: readonly AbeEnv[];
  timeoutMs?: number;
  /** Where it launches, and who waits (its line said while it does). */
  waiter?: Waiter;
}): Promise<Outcome<readonly AwsLoginLeft[]>> => {
  const { check } = o;

  if (check === undefined) return { ok: true, data: [] };
  const byProfile = new Map<string, AbeEnv[]>();

  for (const env of o.envs) {
    const profile = o.credentials?.[env]?.awsProfile;

    if (profile !== undefined && profile !== null)
      byProfile.set(profile, [...(byProfile.get(profile) ?? []), env]);
  }
  const timeoutMs = o.timeoutMs ?? AWS_LOGIN_TIMEOUT_MS;
  const read = await Promise.all(
    [...byProfile].map(async ([profile, envs]) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<'late'>((done) => {
        timer = setTimeout(() => {
          done('late');
        }, timeoutMs);
      });
      const said = await Promise.race([check(profile).catch(() => 'late' as const), late]);

      clearTimeout(timer);
      if (said === 'late' || said.ok) return { profile, envs, left: null };
      const signed = await o.refresh?.awsKeys(profile, o.waiter);

      if (signed === undefined || signed.ok)
        return { profile, envs, left: signed === undefined ? { why: said.why } : null };

      return {
        profile,
        envs,
        left:
          signed.landed === null || signed.login === null
            ? { why: said.why }
            : { why: signed.why, open: { login: signed.login, landed: signed.landed } },
      };
    }),
  );
  const failed = read.filter((r) => r.left !== null && !('open' in r.left));

  if (failed.length > 0)
    return refused(
      'aws-login-expired',
      `the aws login of ${failed.map((f) => `${f.envs.join(' and ')} (${f.profile})`).join(', ')} is expired or missing, and a run can't sign in: sign in yourself in Terminal, then launch again: ${failed.map((f) => loginFix('aws', null, f.profile)).join('; ')}`,
    );

  return {
    ok: true,
    data: read.flatMap((r) =>
      r.left !== null && 'open' in r.left
        ? [{ envs: r.envs, profile: r.profile, why: r.left.why, ...r.left.open }]
        : [],
    ),
  };
};
