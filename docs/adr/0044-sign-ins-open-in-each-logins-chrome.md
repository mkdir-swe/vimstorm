# 0044 · Sign-ins open in each login's Chrome, copied from yours

Status: accepted, 25 Nov 2026.

**Copies.** A browser profile's Chrome folder may be a copy of one of your real Chrome profiles (`abe browser copy`, Settings › Browser profiles). Chrome's own folder is only read: SQLite through SQLite, the rest cloned, caches left out, made aside and renamed into place whole; the copy records where from and when, and Copy again replaces it whole. Chrome 158 binds a folder's cookies to that folder's key, so the copy's Chrome starts once with that protection off to read them and again to re-key them as its own. Saved passwords do not carry. Nothing flows back to your Chrome.

**Signs in with.** `browser.logins` (yours on this machine) maps each login (`aws:<sso-session>`, `az`, `github`, `source:<id>`) to a browser profile. Every sign-in Abe or a session's agent starts gets Abe's opener as `$BROWSER` (`<state>/bin/abe-sign-in`); serve opens the page in that profile's Chrome, in front; one not mapped opens in the default browser.

**Kept sites.** A profile keeps the sign-ins of its sites alone: those it names (`sites` in `browser.profiles`) and those of the logins mapped to it (AWS SSO's, Microsoft's, GitHub's, a known source's). It drops a real profile's hundreds of ad and tracker cookies, which made it larger than a secret holds and slow to restore. With no site named anywhere, it keeps every site's. Local storage is never read or set on Chrome's own sites (the Web Store): a tab there whose requests DevTools answers crashes Chrome 158.

**Expired mid-run.** A run whose aws or az login expired: serve starts the sign-in itself and the run waits up to a minute (`SSO · finish in Chrome (<profile>)`); not done, Needs you with Sign in again; once the login lands the run goes on by itself.

**Kept fresh.** The logins in use (those of the checkouts in view and of live sessions: az for an Azure board, each aws profile's SSO login) are looked at every 10 minutes by their tool's own read, which renews them while their login lasts; one that no longer works gets its sign-in then, once per login, not when an agent hits it.

**Expired mid-session.** An agent's command whose output says its aws or az login expired: serve starts that login's sign-in at once and tells the agent, beside the result, to wait on it with `abe login` and run the command again. Past the wait a run goes to Needs you as above; any other session waiting at its turn is told to go on once it lands.

**Expired under serve's own read.** A read of the board whose az token is expired or missing (the port's `az-login`): serve starts az's sign-in, or joins the one open, and the read answers `signing-in` (the Board and the Card page say they are signing in to az) instead of not read; once it lands (`login.signin`) they read again by themselves. Past the wait it answers `not-signed-in`, and they offer Sign in again and Retry.

Why: `aws sso login` opened whichever Chrome was last in front, so the wrong account signed in, and every expiry stopped a run until someone noticed. Amended 4 Dec 2026 (kept fresh, expired mid-session): agents' own az and aws commands kept failing on expired tokens, each needing `az login` or `aws sso login` by hand. Amended 5 Dec 2026 (expired under serve's own read): the Card page said a card was not read until you signed in from another Chat.
