import { describe, expect, test } from 'bun:test';
import { type KeysEnsured } from '../logins';
import { awsLoginsReason, awsLoginsSignedIn } from './launch-aws';

const CREDENTIALS = {
  dev: { awsProfile: 'shop-test' },
  test: { awsProfile: 'shop-test' },
  prod: { awsProfile: 'shop-slow' },
};

/** What serve's sign-in did with `shop-test` (expired): none here, in time, late, nothing to sign in to. */
type Refresh = 'none' | 'in-time' | 'late' | 'no-sso';

const refreshOf = (how: Refresh, asked: string[]) =>
  how === 'none'
    ? undefined
    : {
        awsKeys: (profile: string): Promise<KeysEnsured> => {
          asked.push(profile);
          if (how === 'in-time') return Promise.resolve({ ok: true, env: {}, signedIn: true });

          return Promise.resolve(
            how === 'late'
              ? {
                  ok: false,
                  why: 'the aws login of shop-test is not signed in yet',
                  login: 'aws:shop',
                  landed: Promise.resolve(),
                }
              : { ok: false, why: 'Token has expired', login: null, landed: null },
          );
        },
      };

describe('aws logins at launch: one read per profile, all at once; a slow one left alone', () => {
  const rows: {
    name: string;
    refresh: Refresh;
    said: Record<string, unknown>;
    reason?: string | null;
  }[] = [
    {
      name: 'nothing signs in here: refused as before, naming the sign-in',
      refresh: 'none',
      said: {
        ok: false,
        error: {
          code: 'aws-login-expired',
          message:
            "the aws login of dev and test (shop-test) is expired or missing, and a run can't sign in: sign in yourself in Terminal, then launch again: abe login aws --profile shop-test",
        },
      },
    },
    {
      name: 'a profile with no SSO login: refused as before',
      refresh: 'no-sso',
      said: { ok: false, error: { code: 'aws-login-expired' } },
    },
    {
      name: 'serve signed it in within the wait: the launch goes on',
      refresh: 'in-time',
      said: { ok: true, data: [] },
      reason: null,
    },
    {
      name: 'not signed in within the wait: left to the launch, its sign-in open',
      refresh: 'late',
      said: {
        ok: true,
        data: [
          {
            envs: ['dev', 'test'],
            profile: 'shop-test',
            login: 'aws:shop',
            why: 'the aws login of shop-test is not signed in yet',
          },
        ],
      },
      reason: 'dev and test: the aws login of shop-test is not signed in yet',
    },
  ];

  for (const row of rows)
    test(row.name, async () => {
      const read: string[] = [];
      const signed: string[] = [];
      const said = await awsLoginsSignedIn({
        check: (profile) => {
          read.push(profile);
          if (profile === 'shop-slow') return new Promise(() => undefined);

          return Promise.resolve(
            profile === 'shop-test' ? { ok: false, why: 'Token has expired' } : { ok: true },
          );
        },
        refresh: refreshOf(row.refresh, signed),
        credentials: CREDENTIALS,
        envs: ['dev', 'test', 'prod'],
        timeoutMs: 20,
      });

      expect(read).toEqual(['shop-test', 'shop-slow']);
      expect(signed).toEqual(row.refresh === 'none' ? [] : ['shop-test']);
      expect(said).toMatchObject(row.said);
      if (row.reason !== undefined)
        expect(awsLoginsReason(said.ok ? said.data : [])).toBe(row.reason);
    });
});
