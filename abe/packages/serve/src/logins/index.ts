/** Logins in serve: a handler for each of core's rows, and what the process folder starts. */
import { type LOGIN_COMMANDS, type HandlersFor } from '@abe/core';
import {
  loginHandlers,
  type RepoLoginsCtx,
  type SessionSignInCtx,
  type StoredLoginsCtx,
} from './logins';
import { refreshHandlers, type LoginRefreshCtx } from './refresh';
import { signInHandlers, type SignInsCtx } from './sign-in';

export {
  repoLoginStatus,
  startStoredLogins,
  type StoredLogins,
  type StoredLoginsCtx,
  type StoredLoginsOptions,
} from './logins';
export {
  openSignIns,
  type OpenerEnv,
  type SignInRun,
  type SignIns,
  type SignInsCtx,
  type SignInsOptions,
} from './sign-in';
export {
  AWS_EXPIRED,
  type AwsKeys,
  type AzWorks,
  expiredInSession,
  type ExpiredSession,
  keptAt,
  type Kept,
  type KeysEnsured,
  type LoginRefresh,
  type LoginRefreshCtx,
  type LoginKeeper,
  type LoginRefreshOptions,
  repoLoginsSignedIn,
  SIGN_IN_POLL_MS,
  signedInBoard,
  signInLine,
  startLoginKeeper,
  startLoginRefresh,
  type Waiter,
} from './refresh';

export const LOGIN_HANDLERS: HandlersFor<
  typeof LOGIN_COMMANDS,
  StoredLoginsCtx & RepoLoginsCtx & SignInsCtx & SessionSignInCtx & LoginRefreshCtx
> = {
  ...loginHandlers(),
  ...signInHandlers(),
  ...refreshHandlers(),
};
