import { describe, expect, test } from 'bun:test';
import {
  awsLoginOfProfile,
  awsSsoLogins,
  browserOfLogin,
  expiredLoginOf,
  expiredLoginWords,
  loginsToKeep,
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

describe('the logins a checkout in use keeps fresh', () => {
  test.each<[string, Parameters<typeof loginsToKeep>[0], ReturnType<typeof loginsToKeep>]>([
    ['nothing named: none', { az: false, awsProfiles: [], awsConfig: CONFIG }, []],
    [
      'az first, then each SSO login once, by the first profile naming it',
      { az: true, awsProfiles: ['test', null, 'dev', 'abe-tooling', undefined], awsConfig: CONFIG },
      [
        { login: 'az', awsProfile: null },
        { login: 'aws:work', awsProfile: 'test' },
        { login: 'aws:abe', awsProfile: 'abe-tooling' },
      ],
    ],
    [
      'a profile with its own keys, or none the config names: nothing to renew',
      { az: false, awsProfiles: ['keys', 'nope', 'legacy'], awsConfig: CONFIG },
      [{ login: 'aws:legacy', awsProfile: 'legacy' }],
    ],
  ])('%s', (_, o, kept) => {
    expect(loginsToKeep(o)).toEqual(kept);
  });
});

describe('a login an agent’s command met expired, read off its tool hook', () => {
  const bash = (command: string, out: { stdout?: string; stderr?: string; error?: string }) => ({
    hook_event_name: out.error === undefined ? 'PostToolUse' : 'PostToolUseFailure',
    tool_name: 'Bash',
    tool_input: { command },
    ...(out.error === undefined
      ? { tool_response: { stdout: out.stdout ?? '', stderr: out.stderr ?? '' } }
      : { error: out.error }),
  });
  const AWS = 'Error when retrieving token from sso: Token has expired and refresh failed';

  test.each<[string, unknown, ReturnType<typeof expiredLoginOf>]>([
    [
      'aws, its profile named',
      bash('aws s3 ls --profile dev', { error: `Exit code 255\n${AWS}` }),
      { tool: 'aws', profile: 'dev' },
    ],
    [
      'aws, its profile by AWS_PROFILE',
      bash('AWS_PROFILE=test npm run seed', { stderr: AWS }),
      { tool: 'aws', profile: 'test' },
    ],
    [
      'aws, no profile named',
      bash('aws sts get-caller-identity', { error: AWS }),
      { tool: 'aws', profile: null },
    ],
    [
      'az with no account',
      bash('az boards query --wiql x', { error: "ERROR: Please run 'az login' to setup account." }),
      { tool: 'az' },
    ],
    [
      'az’s refresh token expired',
      bash('az account get-access-token', {
        error: 'AADSTS700082: The refresh token has expired due to inactivity.',
      }),
      { tool: 'az' },
    ],
    [
      'Conditional Access asking to sign in again',
      bash('az devops invoke', { error: 'AADSTS50078: Interactive authentication is needed.' }),
      { tool: 'az' },
    ],
    [
      'Abe’s board refused az’s token',
      bash('abe card list', {
        error:
          'Azure DevOps refused the token from az, renewed too (GET x → 401): run `az login --allow-no-subscriptions` and retry',
      }),
      { tool: 'az' },
    ],
    [
      'Entra blocking the sign-in itself: no sign-in helps',
      bash('az account get-access-token', {
        error: "AADSTS53003: Access has been blocked. Please run 'az login'",
      }),
      null,
    ],
    [
      'a profile’s own keys refused: no SSO',
      bash('aws s3 ls', { error: 'InvalidClientTokenId' }),
      null,
    ],
    [
      'a file read that says the words',
      bash('grep -r "az login" docs', { stdout: "Please run 'az login'" }),
      null,
    ],
    ['all went well', bash('aws s3 ls --profile dev', { stdout: 'bucket' }), null],
    [
      'another tool',
      { tool_name: 'Read', tool_input: { file_path: '/x' }, tool_response: AWS },
      null,
    ],
    ['not a payload', 'nope', null],
  ])('%s', (_, payload, expired) => {
    expect(expiredLoginOf(payload)).toEqual(expired);
  });

  test.each<[Parameters<typeof expiredLoginWords>, string]>([
    [
      [{ tool: 'az' }, { started: true, browser: 'work' }],
      'Abe: the az login expired, and Abe opened its sign-in in Chrome (work). Run `abe login az`: it waits up to a minute for the sign-in to land; signed in, run the failed command again. If it says the sign-in waits on the person, end your turn saying to finish it in Chrome (work): Abe tells you when it lands. Never run az login or aws sso login yourself.',
    ],
    [
      [
        { tool: 'aws', profile: null },
        { started: false, browser: null },
      ],
      'Abe: the aws login expired. Run `abe login aws --profile <the profile the command used>`: it waits up to a minute for the sign-in to land; signed in, run the failed command again.',
    ],
  ])('what the agent is told: %j', (args, words) => {
    expect(expiredLoginWords(...args)).toBe(words);
  });
});
