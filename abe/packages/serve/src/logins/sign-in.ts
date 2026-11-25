/**
 * Sign-ins in the right Chrome (`core/src/browser/sign-in.ts`): serve opens a sign-in's page in
 * the Abe Chrome of the browser profile its login maps to (`browser.logins`), and runs a login's
 * own sign-in (`aws sso login`, `az login`) itself, outside any sandbox, with its `$BROWSER` set
 * to Abe's opener, so the tool's page lands there too. One sign-in per login at a time.
 */
import { type LoginId, type Outcome } from '@abe/core';

/** The environment that makes a tool's browser step go through Abe's opener. */
export type OpenerEnv = { BROWSER: string; ABE_SIGN_IN?: string };

/** A sign-in serve started: done when the tool ended, `landed` when it signed in. */
export type SignInRun = {
  login: LoginId;
  /** The browser profile its page opened in; null: the default browser. */
  profile: string | null;
  done: Promise<{ landed: boolean; why?: string }>;
};

export type SignIns = {
  /**
   * Opens `url` (a sign-in page) in `login`'s browser profile's Abe Chrome, brought to the
   * front, at the checkout `cwd` (its Layers name the profiles); no profile mapped (or no
   * login): the default browser.
   */
  open: (
    url: string,
    login: LoginId | null,
    cwd?: string,
  ) => Promise<Outcome<{ profile: string | null }>>;
  /**
   * Starts `login`'s sign-in (aws: `aws sso login --profile <awsProfile>`, az: `az login` in
   * `azureConfigDir` when named), or joins the one running for it.
   */
  start: (o: {
    login: LoginId;
    awsProfile?: string;
    azureConfigDir?: string;
    cwd?: string;
  }) => SignInRun;
  /** The sign-in running for `login`, if any. */
  running: (login: LoginId) => SignInRun | undefined;
  /** The env a sign-in tool or a session gets: `$BROWSER` the opener; `login` when Abe runs it. */
  openerEnv: (login?: LoginId) => OpenerEnv;
};
