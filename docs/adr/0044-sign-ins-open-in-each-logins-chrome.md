# 0044 · Sign-ins open in each login's Chrome, copied from yours

Status: accepted, 25 Nov 2026.

**Copies.** A browser profile's Chrome folder may be a copy of one of your real Chrome profiles (`abe browser copy`, Settings › Browser profiles). Chrome's own folder is only read: SQLite through SQLite, the rest cloned, caches left out, made aside and renamed into place whole; the copy records where from and when, and Copy again replaces it whole. Chrome 158 binds a folder's cookies to that folder's key, so the copy's Chrome starts once with that protection off to read them and again to re-key them as its own. Saved passwords do not carry. Nothing flows back to your Chrome.

**Signs in with.** `browser.logins` (yours on this machine) maps each login (`aws:<sso-session>`, `az`, `github`, `source:<id>`) to a browser profile. Every sign-in Abe or a session's agent starts gets Abe's opener as `$BROWSER` (`<state>/bin/abe-sign-in`); serve opens the page in that profile's Chrome, in front; one not mapped opens in the default browser.

**Expired mid-run.** A run whose aws or az login expired: serve starts the sign-in itself and the run waits up to a minute (`SSO · finish in Chrome (<profile>)`); not done, Needs you with Sign in again; once the login lands the run goes on by itself.

Why: `aws sso login` opened whichever Chrome was last in front, so the wrong account signed in, and every expiry stopped a run until someone noticed.
