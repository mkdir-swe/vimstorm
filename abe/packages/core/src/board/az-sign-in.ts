/**
 * Where a board read that met az's login stands, read off its refusal's code (as a reply carries
 * it): az's login expired or missing (`az-login`), serve signing in to az for it (`signing-in`),
 * or that sign-in past its wait (`not-signed-in`). Screens import it alone (`@abe/core/az-sign-in`).
 */
import type { BoardErrorCode } from './board';

export type AzSignIn = Extract<BoardErrorCode, 'az-login' | 'signing-in' | 'not-signed-in'>;

/** A refusal's code read as where az's sign-in stands; undefined: another refusal. */
export const azSignInOf = (code: string | undefined): AzSignIn | undefined =>
  code === 'az-login' || code === 'signing-in' || code === 'not-signed-in' ? code : undefined;
