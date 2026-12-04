import { describe, expect, test } from 'bun:test';
import {
  awsLoginOfProfile,
  awsSsoLogins,
  browserOfLogin,
  LoginId,
  loginOfCommand,
  loginSignInArgv,
  profileSites,
  signInOpenerScript,
} from './sign-in';

const CONFIG = `[default]
region = eu-north-1

[sso-session work]
sso_start_url = https://d-1234567890.awsapps.com/start
sso_region = eu-north-1

[profile dev]
sso_session = work
sso_account_id = 111111111111

[profile  test ]
sso_session = work

[sso-session abe]
sso_start_url = https://abe.awsapps.com/start

[profile abe-tooling]
sso_session = abe

[profile legacy]
sso_start_url = https://old.awsapps.com/start
sso_account_id = 222222222222

[profile keys]
region = eu-west-1

[profile orphan]
sso_session = gone
`;

const PY =
  '/opt/homebrew/Cellar/python@3.13/3.13.1/Frameworks/Python.framework/Versions/3.13/Resources/Python.app/Contents/MacOS/Python';

describe('the aws config’s SSO logins', () => {
  test('each sso-session with its profiles, then each legacy SSO profile', () => {
    expect(awsSsoLogins(CONFIG)).toEqual([
      { id: 'aws:work', session: 'work', profiles: ['dev', 'test'] },
      { id: 'aws:abe', session: 'abe', profiles: ['abe-tooling'] },
      { id: 'aws:legacy', session: null, profiles: ['legacy'] },
    ]);
    expect(awsSsoLogins('')).toEqual([]);
  });

  test.each([
    ['dev', 'aws:work'],
    ['test', 'aws:work'],
    ['abe-tooling', 'aws:abe'],
    ['legacy', 'aws:legacy'],
    ['keys', null],
    ['orphan', null],
    ['nope', null],
  ])('profile %p signs in with %p', (profile, login) => {
    expect(awsLoginOfProfile(CONFIG, profile)).toBe(login);
  });
});

describe('the login a command signs in to, from its ps line', () => {
  test.each([
    [`${PY} /opt/homebrew/bin/aws sso login --profile dev`, undefined, 'aws:work'],
    [`${PY} /opt/homebrew/bin/aws sso login --profile=abe-tooling`, undefined, 'aws:abe'],
    [`${PY} /opt/homebrew/bin/aws sso login --sso-session abe`, undefined, 'aws:abe'],
    [`${PY} /opt/homebrew/bin/aws sso login --sso-session gone`, undefined, null],
    [`${PY} /opt/homebrew/bin/aws sso login`, 'test', 'aws:work'],
    [`${PY} /opt/homebrew/bin/aws sso login`, undefined, null],
    [`${PY} /opt/homebrew/bin/aws sso login --profile legacy`, undefined, 'aws:legacy'],
    [`${PY} /opt/homebrew/bin/aws sso login --profile keys`, undefined, null],
    ['/bin/sh /tmp/fake/aws sso login --profile dev', undefined, 'aws:work'],
    [`${PY} -m azure.cli login --allow-no-subscriptions`, undefined, 'az'],
    ['/opt/homebrew/bin/az login', undefined, 'az'],
    ['/opt/homebrew/bin/gh auth login --web', undefined, 'github'],
    [`${PY} /opt/homebrew/bin/aws s3 ls`, undefined, null],
    ['/opt/homebrew/bin/gh pr view 1', undefined, null],
  ])('%p ($AWS_PROFILE %p) → %p', (line, awsProfile, login) => {
    expect(loginOfCommand(line.split(' '), CONFIG, awsProfile)).toBe(login);
  });
});

describe('a login’s browser profile', () => {
  const logins = { 'aws:work': 'work-admin', az: 'work' };

  test.each([
    ['aws:work', 'work-admin'],
    ['az', 'work'],
    ['github', null],
    [null, null],
  ])('%p opens in %p', (login, profile) => {
    expect(browserOfLogin(logins, login)).toBe(profile);
    expect(browserOfLogin(undefined, login)).toBeNull();
  });

  test.each([
    ['aws:work', true],
    ['aws:a.b+c@d-e', true],
    ['az', true],
    ['github', true],
    ['source:figma', true],
    ['aws:', false],
    ['aws:a b', false],
    ['source:', false],
    ['claude', false],
  ])('%p is a login: %p', (id, ok) => {
    expect(LoginId.safeParse(id).success).toBe(ok);
  });

  // the sites whose sign-ins a profile keeps: its own, and its logins'
  const profiles = [
    { name: 'work', purpose: 'p', sites: ['portal.example.test'] },
    { name: 'work-admin', purpose: 'p' },
    { name: 'spare', purpose: 'p' },
  ];
  const mapped = { ...logins, 'source:figma': 'work', 'source:acme': 'spare' };

  test.each([
    [
      'work',
      [
        'figma.com',
        'live.com',
        'microsoft.com',
        'microsoftonline.com',
        'azure.com',
        'portal.example.test',
      ].sort(),
    ],
    ['work-admin', ['amazonaws.com', 'aws.amazon.com', 'awsapps.com', 'signin.aws']],
    // a source Abe knows no site of, and nothing named: every site's
    ['spare', undefined],
    ['none', undefined],
  ])('%p keeps the sign-ins of %p', (name, sites) => {
    expect(profileSites({ name, profiles, logins: mapped })).toEqual(sites);
  });
});

describe('the sign-in Abe runs for a login', () => {
  test.each([
    ['aws:work', undefined, ['aws', 'sso', 'login', '--sso-session', 'work']],
    ['aws:work', 'dev', ['aws', 'sso', 'login', '--profile', 'dev']],
    ['aws:legacy', undefined, ['aws', 'sso', 'login', '--profile', 'legacy']],
    ['aws:nope', undefined, null],
    ['az', undefined, ['az', 'login', '--allow-no-subscriptions']],
    ['github', undefined, null],
    ['source:figma', undefined, null],
  ])('%p (profile %p) runs %p', (login, awsProfile, argv) => {
    expect(
      loginSignInArgv(login, {
        awsConfig: CONFIG,
        ...(awsProfile === undefined ? {} : { awsProfile }),
      }),
    ).toEqual(argv);
  });
});

describe('the opener', () => {
  const script = signInOpenerScript({
    self: ['/Applications/Vim Storm.app/abe'],
    socket: "/state/it's/serve.sock",
    fallback: ['/usr/bin/open'],
  });

  test.each([
    ['a shell script', '#!/bin/sh\n'],
    ['its caller is the tool', 'pid=$PPID'],
    [
      'a session keeps its own socket',
      `[ -n "$ABE_SOCKET" ] || ABE_SOCKET='/state/it'\\''s/serve.sock'`,
    ],
    ['the login Abe named', '[ -n "$ABE_SIGN_IN" ] && set -- "$@" --login "$ABE_SIGN_IN"'],
    ["the shell's aws profile", '--aws-profile "$AWS_PROFILE"'],
    ['abe, quoted', `'/Applications/Vim Storm.app/abe' "$@" && exit 0`],
    ['the default browser when abe fails', `exec '/usr/bin/open' "$url"`],
  ])('%s', (_, part) => {
    expect(script).toContain(part);
  });
});
