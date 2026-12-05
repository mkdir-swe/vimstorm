import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type BoardErrorCode } from '@abe/core';
import { azTokens } from './az';

let bin: string;

beforeAll(() => {
  bin = mkdtempSync(join(tmpdir(), 'az-tokens-'));
  // a fake az: says the row's words and exits with its code
  writeFileSync(
    join(bin, 'az'),
    `#!/bin/sh
echo "$FAKE_AZ_SAYS" >&2
exit "$FAKE_AZ_EXIT"
`,
    { mode: 0o755 },
  );
});

afterAll(() => {
  rmSync(bin, { recursive: true, force: true });
});

describe('Azure DevOps tokens: why az gave none, by its code', () => {
  test.each<[string, { says: string; exit: number; path?: string }, BoardErrorCode, string]>([
    [
      "Entra's refusal is named with what to do: no sign-in helps",
      {
        says: 'ERROR: AADSTS53003: Access has been blocked by Conditional Access policies.',
        exit: 1,
      },
      'auth',
      "no Azure DevOps token from az: Microsoft Entra's Conditional Access blocked this sign-in (AADSTS53003): a policy refuses this device or place. An Entra admin must allow it.",
    ],
    [
      'no account: a sign-in to az fixes it',
      { says: "ERROR: Please run 'az login' to setup account.", exit: 1 },
      'az-login',
      'no Azure DevOps token from az (az exited 1): run `az login --allow-no-subscriptions` and retry',
    ],
    [
      'its refresh token expired: a sign-in to az fixes it',
      { says: 'ERROR: AADSTS700082: The refresh token has expired due to inactivity.', exit: 1 },
      'az-login',
      'no Azure DevOps token from az (az exited 1): run `az login --allow-no-subscriptions` and retry',
    ],
    [
      'az not installed: no sign-in helps',
      { says: '', exit: 0, path: '/nowhere' },
      'auth',
      'no Azure DevOps token from az (az is not installed (not on PATH)): run `az login --allow-no-subscriptions` and retry',
    ],
  ])('%s', async (_, az, code, message) => {
    const got = await azTokens({
      PATH: az.path ?? `${bin}:/usr/bin:/bin`,
      FAKE_AZ_SAYS: az.says,
      FAKE_AZ_EXIT: String(az.exit),
    }).get();

    expect(got).toEqual({ ok: false, error: { code, message } });
  });
});
