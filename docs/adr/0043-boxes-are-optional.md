# 0043 · Boxes are optional: no box profile, no AWS

Status: accepted, 25 Nov 2026. Amends ADR 0021 (a box profile always named) and the earlier storage of browser sign-ins (in your secrets).

Boxes are on where a box profile is named (`box.profile`, `$ABE_BOX_PROFILE`) and off where none is: `box.profile: null` on this machine, or in this checkout (yours for this repo, which wins), turns them off there; Settings › AWS profile none writes it. Boxes off, nothing Abe does reaches AWS: launches, browser sign-ins, Settings and its Problems read no box profile, no secret and no logins secret. Your own logins (`aws sso login` for an environment's profile, `az login`) are still yours to run.

A browser profile's sign-ins live on this Mac, beside its Chrome folder (`~/.config/abe/chrome/<profile>`, the state a run's browser restores in `chrome/.sign-ins/<profile>.json`, yours alone). A local launch needs them there, never in AWS. With boxes on, a copy also goes to your secrets, which a box restores; a launch on a box looks there.

Why: the person runs no boxes today, and the box profile's SSO (`abe-tooling`) expiring stopped local runs (`profile-unreadable`) that never needed it. One expired login should stop only what uses it.
