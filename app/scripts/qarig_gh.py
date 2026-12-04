#!/usr/bin/python3 -I
"""qarig's fake gh, copied into an env as bin/gh (the env is the folder above this file's).

Never reaches GitHub. `gh auth token` / `auth status` / `auth git-credential` fail like a logged-out
gh. `gh repo view` names the cwd's origin when it is GitHub-shaped (the demo repo's is
qa-rig/demo-shop). GitHub Actions answers from <env>/gh/runs.json once `qarig scenario <env>
pipelines` wrote it: the runs (every workflow's, or one workflow's under `actions/workflows/<file or
id>/runs`, paged with `per_page` and `page`), a run, its jobs with steps, a job's log, the
workflows, the workflow file at a revision or on a branch (a Deploy workflow runs by hand with an
environment, a dry run and a version), no artifacts and no pending deployments; cancel, rerun and
`gh workflow run <file> --ref <ref> -f k=v` change the file (the latter adds a queued run of the
workflow, by hand, on the ref). With runs.json, `gh api user` is its `me`, else qa-rig.

Issues and pull requests answer from <env>/gh/github.json once `qarig up --demo` seeded it (`me`,
`next` number, `assignees`, `issues`, `pulls`; one repo, whichever is asked): the issues listed,
read, opened, changed (title, body, state, labels, assignees), commented on, a sub-issue's parent;
a pull request opened from a branch on the env's bare origin (`refs/pull/<n>/head` set there, as
GitHub does), listed (by head and state), read (REST, `gh pr view --json`, `gh pr list`), changed,
its files from the origin's diff, no reviews, review threads or comments yet; `gh pr create`
too. Its head has no checks and no deployments. Without github.json the rest says there is
nothing (`--json`: `[]`).
"""

import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import parse_qsl

ENV = Path(__file__).resolve().parent.parent
RUNS = ENV / "gh/runs.json"
HUB = ENV / "gh/github.json"  # issues and pull requests (qarig up --demo)
ORIGIN = ENV / "origin.git"  # the env's bare origin, behind the demo repo's GitHub URL
ME = "qa-rig"  # `gh api user`'s login without runs.json's `me`
GITHUB = re.compile(r"^(?:https://(?:[^@/]+@)?|ssh://git@|git@)github\.com[:/]([^/]+/[^/]+?)(?:\.git)?/?$", re.I)


def log(argv):
    try:
        with open(ENV / "logs/gh.log", "a") as f:
            f.write("qarig fake gh: " + " ".join(argv) + "\n")
    except OSError:
        pass


def fail(msg, code=1):
    print(msg, file=sys.stderr)
    sys.exit(code)


def out(v):
    print(json.dumps(v) if not isinstance(v, str) else v)
    sys.exit(0)


def origin_repo():
    """The cwd's origin as GitHub's owner/name (its configured URL, not insteadOf's rewrite)."""
    p = subprocess.run(["git", "config", "--get", "remote.origin.url"], capture_output=True, text=True)
    m = GITHUB.match(p.stdout.strip()) if p.returncode == 0 else None
    return m.group(1) if m else None


def flag(argv, name):
    for i, a in enumerate(argv):
        if a == name and i + 1 < len(argv):
            return argv[i + 1]
        if a.startswith(name + "="):
            return a.split("=", 1)[1]
    return None


def load():
    try:
        return json.loads(RUNS.read_text())
    except (OSError, ValueError):
        return None


def save(data):
    tmp = RUNS.with_suffix(f".{os.getpid()}.tmp")
    tmp.write_text(json.dumps(data, indent=1) + "\n")
    os.replace(tmp, RUNS)


def iso(ms):
    return None if ms is None else time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ms / 1000))


def now_ms():
    return int(time.time() * 1000)


def jq(v, path):
    """gh's --jq for a plain path (`.login`, `.defaultBranchRef.name`): a string printed raw."""
    for key in [k for k in path.split(".") if k]:
        v = v.get(key) if isinstance(v, dict) else None
    out(v if isinstance(v, str) else json.dumps(v))


def answer(argv, v):
    """v as gh prints it: through --jq / -q when given."""
    q = flag(argv, "--jq") or flag(argv, "-q")
    if q:
        jq(v, q)
    out(v)


# ---------------------------------------------------------------- issues and pull requests


def hub():
    try:
        return json.loads(HUB.read_text())
    except (OSError, ValueError):
        return None


def hub_save(data):
    tmp = HUB.with_suffix(f".{os.getpid()}.tmp")
    tmp.write_text(json.dumps(data, indent=1) + "\n")
    os.replace(tmp, HUB)


def stdin_json():
    try:
        return json.loads(sys.stdin.read() or "{}")
    except ValueError:
        fail("gh: Problems parsing JSON (HTTP 400)")


def git(*args):
    p = subprocess.run(["git", "--git-dir", str(ORIGIN), *args], capture_output=True, text=True)
    return p.stdout if p.returncode == 0 else None


def unprocessable(msg):
    fail(f"gh: Validation Failed (HTTP 422)\n{{\"message\":\"Validation Failed\",\"errors\":[{{\"message\":{json.dumps(msg)}}}],\"status\":\"422\"}}")


def find_item(h, n):
    """Issue or pull request number n: ("issue", it) / ("pull", it) / (None, None)."""
    for kind in ("issues", "pulls"):
        for x in h[kind]:
            if str(x["number"]) == str(n):
                return kind[:-1], x
    return None, None


def user(login):
    return {"login": login, "id": 1000 + sum(map(ord, login)), "type": "User"}


def label(name):
    return {"id": 2000 + sum(map(ord, name)), "name": name, "color": "d73a4a" if name == "bug" else "a2eeef", "default": name in ("bug", "enhancement", "documentation")}


def rest_issue(repo, i):
    api = f"https://api.github.com/repos/{repo}"
    return {
        "id": 3_000_000 + i["number"],
        "node_id": f"I_qarig{i['number']}",
        "number": i["number"],
        "title": i["title"],
        "body": i["body"],
        "state": i["state"],
        "state_reason": i.get("state_reason"),
        "html_url": f"https://github.com/{repo}/issues/{i['number']}",
        "url": f"{api}/issues/{i['number']}",
        "repository_url": api,
        "labels": [label(x) for x in i["labels"]],
        "assignees": [user(x) for x in i["assignees"]],
        "assignee": user(i["assignees"][0]) if i["assignees"] else None,
        "user": user(i["user"]),
        "comments": len(i.get("comments", [])),
        "created_at": iso(i["created"]),
        "updated_at": iso(i["updated"]),
        "closed_at": iso(i.get("closed")),
    }


def pull_as_issue(repo, p):
    i = rest_issue(repo, {**p, "state_reason": None, "labels": [], "assignees": [], "closed": p.get("closed")})
    i["html_url"] = f"https://github.com/{repo}/pull/{p['number']}"
    i["pull_request"] = {"url": f"https://api.github.com/repos/{repo}/pulls/{p['number']}", "merged_at": iso(p.get("merged_at"))}
    return i


def rest_pull(repo, p):
    return {
        "id": 7_000_000 + p["number"],
        "number": p["number"],
        "title": p["title"],
        "body": p["body"],
        "state": p["state"],
        "draft": p["draft"],
        "merged": p.get("merged_at") is not None,
        "merged_at": iso(p.get("merged_at")),
        "merge_commit_sha": p.get("merge_sha"),
        "html_url": f"https://github.com/{repo}/pull/{p['number']}",
        "url": f"https://api.github.com/repos/{repo}/pulls/{p['number']}",
        "user": user(p["user"]),
        "head": {"ref": p["head"], "sha": p["sha"], "label": f"{repo.split('/')[0]}:{p['head']}", "repo": {"full_name": repo}},
        "base": {"ref": p["base"], "sha": (git("rev-parse", f"refs/heads/{p['base']}") or "").strip(), "repo": {"full_name": repo}},
        "mergeable": True,
        "created_at": iso(p["created"]),
        "updated_at": iso(p["updated"]),
        "closed_at": iso(p.get("closed")),
    }


def cli_pull(repo, p, fields):
    """`gh pr view --json` / `gh pr list --json`: gh's GraphQL names."""
    state = "MERGED" if p.get("merged_at") else p["state"].upper()
    full = {
        "number": p["number"],
        "title": p["title"],
        "body": p["body"],
        "url": f"https://github.com/{repo}/pull/{p['number']}",
        "state": state,
        "isDraft": p["draft"],
        "author": {"login": p["user"]},
        "headRefName": p["head"],
        "headRefOid": p["sha"],
        "baseRefName": p["base"],
        "mergeable": "MERGEABLE",
        "mergeStateStatus": "CLEAN",
        "mergeCommit": {"oid": p["merge_sha"]} if p.get("merge_sha") else None,
        "reviewRequests": [],
        "latestReviews": [],
        "reviews": [],
        "comments": [],
        "reviewDecision": "",
        "statusCheckRollup": [],
        "updatedAt": iso(p["updated"]),
        "createdAt": iso(p["created"]),
        "isCrossRepository": False,
        "headRepositoryOwner": {"login": repo.split("/")[0]},
        "headRepository": {"name": repo.split("/")[-1]},
    }
    keys = [k for k in (fields or "").split(",") if k] or list(full)
    return {k: full[k] for k in keys if k in full}


def pull_files(p):
    """The pull request's files as GitHub lists them: the diff from where its head left its base."""
    base = (git("merge-base", f"refs/heads/{p['base']}", p["sha"]) or "").strip()
    if not base:
        return []
    files = []
    for row in (git("diff", "--numstat", "-M", base, p["sha"]) or "").splitlines():
        add, dele, path = row.split("\t", 2)
        old = None
        if " => " in path:  # a rename, numstat's {a => b} or a => b
            m = re.match(r"^(.*?)\{(.*?) => (.*?)\}(.*)$", path)
            old, path = (m.group(1) + m.group(2) + m.group(4), m.group(1) + m.group(3) + m.group(4)) if m else path.split(" => ", 1)
            old, path = old.replace("//", "/"), path.replace("//", "/")
        patch = git("diff", "-M", base, p["sha"], "--", *([old] if old else []), path) or ""
        hunks = patch[patch.find("\n@@") + 1 :] if "\n@@" in patch else ""
        status = "renamed" if old else "added" if "\nnew file mode" in patch else "removed" if "\ndeleted file mode" in patch else "modified"
        f = {"filename": path, "status": status, "additions": int(add) if add != "-" else 0, "deletions": int(dele) if dele != "-" else 0, "changes": 0, "patch": hunks.rstrip("\n")}
        f["changes"] = f["additions"] + f["deletions"]
        if old:
            f["previous_filename"] = old
        files.append(f)
    return files


def touch(x):
    x["updated"] = now_ms()


def issues_api(argv, method, repo, rest, q, h):
    """repos/<repo>/issues…, assignees and pulls…: from github.json."""
    if rest == "assignees":
        out([user(x) for x in h.get("assignees", [h["me"]])])
    if rest == "issues" and method == "GET":
        state = q.get("state", "open")
        items = [(i, rest_issue(repo, i)) for i in h["issues"]] + [(p, pull_as_issue(repo, p)) for p in h["pulls"]]
        items = [(x, r) for x, r in items if state == "all" or x["state"] == state]
        if q.get("since"):
            items = [(x, r) for x, r in items if r["updated_at"] >= q["since"]]
        if q.get("assignee"):
            items = [(x, r) for x, r in items if q["assignee"] in x.get("assignees", [])]
        if q.get("labels"):
            want = set(q["labels"].split(","))
            items = [(x, r) for x, r in items if want <= set(x.get("labels", []))]
        key = "created" if q.get("sort") == "created" else "updated"
        items.sort(key=lambda t: (t[0][key], t[0]["number"]), reverse=q.get("direction", "desc") == "desc")
        per, page = int(q.get("per_page", 30)), int(q.get("page", 1))
        out([r for _, r in items[(page - 1) * per : page * per]])
    if rest == "issues" and method == "POST":
        body = stdin_json()
        if not body.get("title"):
            unprocessable("title is missing")
        i = {"number": h["next"], "title": body["title"], "body": body.get("body") or "", "state": "open", "state_reason": None, "labels": list(body.get("labels") or []), "assignees": list(body.get("assignees") or []), "user": h["me"], "created": now_ms(), "updated": now_ms(), "closed": None, "comments": []}
        h["next"] += 1
        h["issues"].append(i)
        hub_save(h)
        out(rest_issue(repo, i))
    m = re.match(r"^issues/(\d+)(?:/(comments|sub_issues|parent))?$", rest)
    if m:
        kind, x = find_item(h, m.group(1))
        if x is None:
            not_found(rest)
        tail = m.group(2)
        if tail is None and method == "GET":
            out(rest_issue(repo, x) if kind == "issue" else pull_as_issue(repo, x))
        if tail is None and method == "PATCH" and kind == "issue":
            body = stdin_json()
            for k in ("title", "body", "labels", "assignees"):
                if k in body:
                    x[k] = list(body[k]) if k in ("labels", "assignees") else body[k]
            if "state" in body:
                closed = body["state"] == "closed"
                x.update(state=body["state"], state_reason=body.get("state_reason", "completed" if closed else "reopened" if x["state"] == "closed" else None), closed=now_ms() if closed else None)
            touch(x)
            hub_save(h)
            out(rest_issue(repo, x))
        if tail == "comments" and method == "GET":
            out([{"id": c["id"], "body": c["body"], "user": user(c["user"]), "created_at": iso(c["created"]), "updated_at": iso(c["created"]), "html_url": f"https://github.com/{repo}/issues/{x['number']}#issuecomment-{c['id']}"} for c in x.get("comments", [])])
        if tail == "comments" and method == "POST":
            c = {"id": 4_000_000 + h.setdefault("comment_ids", 0), "body": stdin_json().get("body", ""), "user": h["me"], "created": now_ms()}
            h["comment_ids"] += 1
            x.setdefault("comments", []).append(c)
            touch(x)
            hub_save(h)
            out({"id": c["id"], "body": c["body"], "user": user(c["user"]), "created_at": iso(c["created"]), "updated_at": iso(c["created"]), "html_url": f"https://github.com/{repo}/issues/{x['number']}#issuecomment-{c['id']}"})
        if tail == "sub_issues" and method == "GET":
            out([rest_issue(repo, i) for i in h["issues"] if i.get("parent") == x["number"]])
        if tail == "sub_issues" and method == "POST":
            sub = stdin_json().get("sub_issue_id")
            for i in h["issues"]:
                if 3_000_000 + i["number"] == sub:
                    i["parent"] = x["number"]
                    hub_save(h)
                    out(rest_issue(repo, i))
            unprocessable("no such sub-issue")
        if tail == "parent":
            parent = next((i for i in h["issues"] if i["number"] == x.get("parent")), None)
            if parent is None:
                not_found(rest)
            out(rest_issue(repo, parent))
    if rest == "pulls" and method == "GET":
        state = q.get("state", "open")
        pulls = [p for p in h["pulls"] if state == "all" or p["state"] == state]
        if q.get("head"):
            pulls = [p for p in pulls if p["head"] == q["head"].split(":", 1)[-1]]
        pulls.sort(key=lambda p: (p["updated"] if q.get("sort") == "updated" else p["created"]), reverse=q.get("direction", "desc") == "desc")
        out([rest_pull(repo, p) for p in pulls[: int(q.get("per_page", 30))]])
    if rest == "pulls" and method == "POST":
        out(rest_pull(repo, open_pull(h, stdin_json())))
    m = re.match(r"^pulls/(\d+)(?:/(files|reviews|comments|requested_reviewers))?$", rest)
    if m:
        p = next((p for p in h["pulls"] if str(p["number"]) == m.group(1)), None)
        if p is None:
            not_found(rest)
        tail = m.group(2)
        if tail is None and method == "GET":
            out(rest_pull(repo, p))
        if tail is None and method == "PATCH":
            body = stdin_json()
            for k in ("title", "body", "base"):
                if k in body:
                    p[k] = body[k]
            if body.get("state") in ("open", "closed") and not p.get("merged_at"):
                p.update(state=body["state"], closed=now_ms() if body["state"] == "closed" else None)
            touch(p)
            hub_save(h)
            out(rest_pull(repo, p))
        if tail == "files":
            files = pull_files(p)
            out([files] if "--slurp" in argv else files)
        if tail in ("reviews", "comments") and method == "GET":
            out([[]] if "--slurp" in argv else [])
        if tail == "requested_reviewers":
            out(rest_pull(repo, p))
    if re.match(r"^commits/[0-9a-f]+/status$", rest):
        out({"state": "pending", "total_count": 0, "statuses": []})
    if rest == "deployments":
        out([])
    m = re.match(r"^git/ref/heads/(.+)$", rest)
    if m:
        sha = (git("rev-parse", "--verify", "--quiet", f"refs/heads/{m.group(1)}") or "").strip()
        if not sha:
            not_found(rest)
        out({"ref": f"refs/heads/{m.group(1)}", "object": {"sha": sha, "type": "commit"}})
    if rest == "":
        out({"full_name": repo, "name": repo.split("/")[-1], "owner": user(repo.split("/")[0]), "default_branch": "main", "private": True, "html_url": f"https://github.com/{repo}"})
    not_found(rest)


def open_pull(h, body):
    """A pull request opened from a branch on the origin, numbered after the issues; GitHub's
    `refs/pull/<n>/head` set there, as `review open` fetches it."""
    head = (body.get("head") or "").split(":", 1)[-1]
    base = body.get("base") or "main"
    sha = (git("rev-parse", "--verify", "--quiet", f"refs/heads/{head}") or "").strip()
    if not sha:
        unprocessable(f"head: no branch {head} on the repository")
    if not git("rev-parse", "--verify", "--quiet", f"refs/heads/{base}"):
        unprocessable(f"base: no branch {base} on the repository")
    if any(p["head"] == head and p["state"] == "open" for p in h["pulls"]):
        unprocessable(f"A pull request already exists for {head}.")
    p = {"number": h["next"], "title": body.get("title") or head, "body": body.get("body") or "", "state": "open", "draft": bool(body.get("draft")), "head": head, "base": base, "sha": sha, "user": h["me"], "created": now_ms(), "updated": now_ms(), "closed": None, "merged_at": None, "merge_sha": None}
    h["next"] += 1
    h["pulls"].append(p)
    git("update-ref", f"refs/pull/{p['number']}/head", sha)
    hub_save(h)
    return p


def graphql(argv, h):
    """Review threads (none yet) and the repo's assignable people."""
    fields = {}
    for i, a in enumerate(argv):
        if a in ("-f", "-F", "--field", "--raw-field") and i + 1 < len(argv) and "=" in argv[i + 1]:
            k, v = argv[i + 1].split("=", 1)
            fields[k] = v
    query = fields.get("query", "")
    if "assignableUsers" in query:
        answer(argv, {"data": {"repository": {"assignableUsers": {"nodes": [{"login": x, "name": None} for x in h.get("assignees", [h["me"]])]}}}})
    if "reviewThreads" in query:
        p = next((p for p in h["pulls"] if str(p["number"]) == fields.get("number")), None)
        if p is None:
            out({"data": {"repository": {"pullRequest": None}}, "errors": [{"type": "NOT_FOUND", "message": f"Could not resolve to a PullRequest with the number of {fields.get('number')}."}]})
        out({"data": {"repository": {"pullRequest": {"headRefOid": p["sha"], "reviewThreads": {"nodes": [], "pageInfo": {"hasNextPage": False, "endCursor": None}}}}}})
    out({"data": {}})


def pr_cmd(argv, h):
    """`gh pr view / list / create / ready / close / comment` on github.json's pull requests."""
    repo = flag(argv, "--repo") or flag(argv, "-R") or origin_repo() or ""
    sub = argv[1] if len(argv) > 1 else ""
    if sub == "view":
        n = next((a for a in argv[2:] if a.isdigit()), None)
        p = next((p for p in h["pulls"] if str(p["number"]) == n), None)
        if p is None:
            fail(f"GraphQL: Could not resolve to a PullRequest with the number of {n}. (repository.pullRequest)")
        answer(argv, cli_pull(repo, p, flag(argv, "--json")))
    if sub == "list":
        state = flag(argv, "--state") or flag(argv, "-s") or "open"
        pulls = [p for p in reversed(h["pulls"]) if state == "all" or p["state"] == state]
        if flag(argv, "--head") or flag(argv, "-H"):
            pulls = [p for p in pulls if p["head"] == (flag(argv, "--head") or flag(argv, "-H"))]
        limit = int(flag(argv, "--limit") or flag(argv, "-L") or 30)
        answer(argv, [cli_pull(repo, p, flag(argv, "--json")) for p in pulls[:limit]])
    if sub == "create":
        p = open_pull(h, {"head": flag(argv, "--head") or flag(argv, "-H"), "base": flag(argv, "--base") or flag(argv, "-B"), "title": flag(argv, "--title") or flag(argv, "-t"), "body": flag(argv, "--body") or flag(argv, "-b"), "draft": "--draft" in argv or "-d" in argv})
        out(f"https://github.com/{repo}/pull/{p['number']}")
    if sub in ("ready", "close", "comment"):
        n = next((a for a in argv[2:] if a.isdigit()), None)
        p = next((p for p in h["pulls"] if str(p["number"]) == n), None)
        if p is None:
            fail(f"no pull requests found for {n}")
        if sub == "ready":
            p["draft"] = False
        if sub == "close":
            p.update(state="closed", closed=now_ms())
        touch(p)
        hub_save(h)
        sys.exit(0)
    out("[]")


def rest_run(repo, r):
    return {
        "id": r["id"],
        "name": r["workflow"],
        "workflow_id": r["workflow_id"],
        "path": f".github/workflows/{r['file']}",
        "display_title": r["title"],
        "run_number": r["number"],
        "run_attempt": r["attempt"],
        "event": r["event"],
        "status": r["status"],
        "conclusion": r["conclusion"],
        "head_branch": r["branch"],
        "head_sha": r["sha"],
        "created_at": iso(r["created"]),
        "run_started_at": iso(r["started"]),
        "updated_at": iso(r["updated"]),
        "html_url": f"https://github.com/{repo}/actions/runs/{r['id']}",
        "actor": {"login": r["actor"]},
        "triggering_actor": {"login": r["actor"]},
        "pull_requests": [{"number": r["pr"]}] if r.get("pr") else [],
    }


def rest_job(repo, r, j):
    return {
        "id": j["id"],
        "run_id": r["id"],
        "run_attempt": r["attempt"],
        "name": j["name"],
        "status": j["status"],
        "conclusion": j["conclusion"],
        "started_at": iso(j["started"]),
        "completed_at": iso(j["completed"]),
        "html_url": f"https://github.com/{repo}/actions/runs/{r['id']}/job/{j['id']}",
        "labels": ["ubuntu-latest"],
        "steps": [
            {"name": s["name"], "number": n + 1, "status": s["status"], "conclusion": s["conclusion"], "started_at": iso(s["started"]), "completed_at": iso(s["completed"])}
            for n, s in enumerate(j["steps"])
        ],
    }


def cli_run(repo, r, fields):
    """`gh run view --json <fields>`: gh's own camelCase shape."""
    full = {
        "databaseId": r["id"],
        "number": r["number"],
        "workflowName": r["workflow"],
        "displayTitle": r["title"],
        "headBranch": r["branch"],
        "headSha": r["sha"],
        "event": r["event"],
        "status": r["status"],
        "conclusion": r["conclusion"] or "",
        "createdAt": iso(r["created"]),
        "startedAt": iso(r["started"]),
        "updatedAt": iso(r["updated"]),
        "url": f"https://github.com/{repo}/actions/runs/{r['id']}",
        "attempt": r["attempt"],
        "jobs": [
            {
                "databaseId": j["id"],
                "name": j["name"],
                "status": j["status"],
                "conclusion": j["conclusion"] or "",
                "startedAt": iso(j["started"]) or "0001-01-01T00:00:00Z",
                "completedAt": iso(j["completed"]) or "0001-01-01T00:00:00Z",
                "url": f"https://github.com/{repo}/actions/runs/{r['id']}/job/{j['id']}",
                "steps": [{"name": s["name"], "number": n + 1, "status": s["status"], "conclusion": s["conclusion"] or ""} for n, s in enumerate(j["steps"])],
            }
            for j in r["jobs"]
        ],
    }
    keys = [k for k in (fields or "").split(",") if k] or list(full)
    return {k: full[k] for k in keys if k in full}


def find(data, rid):
    return next((r for r in data["runs"] if str(r["id"]) == str(rid)), None)


def not_found(path):
    fail(f"gh: Not Found (HTTP 404)\n{{\"message\":\"Not Found\",\"documentation_url\":\"https://docs.github.com/rest\",\"status\":\"404\"}}")


def workflow_yaml(r):
    """The run's workflow file: CI on push; a Deploy one on push and by hand, with its inputs."""
    lines = [f"name: {r['workflow']}"]
    if r["workflow"] == "CI":
        lines.append("on: [push, pull_request]")
    else:
        env = r["workflow"].split()[-1].lower()
        lines += [
            "on:",
            "  push:",
            "  workflow_dispatch:",
            "    inputs:",
            "      environment:",
            "        description: Where it deploys",
            "        type: choice",
            "        options: [dev, test]",
            f"        default: {env}",
            "        required: true",
            "      dry-run:",
            "        description: Plan only, deploy nothing",
            "        type: boolean",
            "        default: false",
            "      version:",
            "        description: The build to deploy (default the newest)",
            "        type: string",
        ]
    lines.append("jobs:")
    for j in r["jobs"]:
        lines += [f"  {j['key']}:", f"    name: {j['name']}", "    runs-on: ubuntu-latest"]
        if j.get("needs"):
            lines.append(f"    needs: [{', '.join(j['needs'])}]")
        lines += ["    steps:", "      - run: echo qarig"]
    return "\n".join(lines) + "\n"


def job_log(j):
    t = iso(j["started"]) or iso(int(time.time() * 1000))
    rows = []
    for s in j["steps"]:
        rows.append(f"{t} ##[group]{s['name']}")
        rows.append(f"{t} qarig: {s['name'].lower()}")
        if s["conclusion"] == "failure":
            rows += [f"{t} FAIL src/cart.test.ts > total > adds the prices", f"{t}   expected 30, received 25", f"{t} ##[error]Process completed with exit code 1."]
        rows.append(f"{t} ##[endgroup]")
    return "\n".join(rows) + "\n"


def api(argv):
    method = (flag(argv, "-X") or flag(argv, "--method") or "GET").upper()
    # the path is the first word that is not a flag's value
    skip = set()
    for i, a in enumerate(argv):
        if a in ("-X", "--method", "-H", "--header", "-f", "-F", "--field", "--raw-field", "--jq", "-q", "--input", "--template", "-t"):
            skip.add(i + 1)
    path = next((a for i, a in enumerate(argv) if i > 0 and i not in skip and not a.startswith("-")), "")
    path, _, query = path.partition("?")
    q = dict(parse_qsl(query))
    for i, a in enumerate(argv):
        if a in ("-f", "-F", "--field", "--raw-field") and i + 1 < len(argv) and "=" in argv[i + 1]:
            k, v = argv[i + 1].split("=", 1)
            q[k] = v
    data = load()
    h = hub()
    if path == "user":
        # as a signed-in gh answers it (an empty answer read as "gh answered no JSON")
        me = (h or {}).get("me") or (data or {}).get("me") or ME
        answer(argv, {"login": me, "id": 1, "type": "User", "name": "QA Rig"})
    if path == "graphql" and h is not None:
        graphql(argv, h)
    m = re.match(r"^/?repos/([^/]+/[^/]+?)(?:/(.*))?$", path)
    if m and h is not None and not (m.group(2) or "").startswith(("actions/", "contents/")):
        issues_api(argv, method, m.group(1), m.group(2) or "", q, h)
    if m and h is not None and data is None and (m.group(2) or "").startswith("actions/"):
        # no runs.json: GitHub Actions has run nothing on the repo
        out({"total_count": 0, "workflows": []} if m.group(2) == "actions/workflows" else {"total_count": 0, "workflow_runs": []})
    m = re.match(r"^/?repos/([^/]+/[^/]+)/(.*)$", path)
    if not m or data is None:
        if "--json" in argv:
            out("[]")
        sys.exit(0)
    repo, rest = m.group(1), m.group(2)
    if rest == "actions/workflows":
        seen = {}
        for r in data["runs"]:
            seen.setdefault(r["workflow_id"], r)
        wf = [{"id": i, "name": r["workflow"], "path": f".github/workflows/{r['file']}", "state": "active"} for i, r in seen.items()]
        out({"total_count": len(wf), "workflows": wf})
    wm = re.match(r"^actions/workflows/([^/]+)/runs$", rest)
    if rest == "actions/runs" or wm:
        runs = data["runs"]
        if wm:  # one workflow's: by its file's name or its id
            runs = [r for r in runs if wm.group(1) in (r["file"], str(r["workflow_id"]))]
        if q.get("branch"):
            runs = [r for r in runs if r["branch"] == q["branch"]]
        if q.get("head_sha"):
            runs = [r for r in runs if r["sha"] == q["head_sha"]]
        if q.get("event"):
            runs = [r for r in runs if r["event"] == q["event"]]
        if q.get("status"):
            runs = [r for r in runs if q["status"] in (r["status"], r["conclusion"])]
        per = int(q.get("per_page", 30))
        page = int(q.get("page", 1))
        out({"total_count": len(runs), "workflow_runs": [rest_run(repo, r) for r in runs[(page - 1) * per : page * per]]})
    jm = re.match(r"^actions/jobs/(\d+)/logs$", rest)
    if jm:
        for r in data["runs"]:
            for j in r["jobs"]:
                if str(j["id"]) == jm.group(1):
                    print(job_log(j), end="")
                    sys.exit(0)
        not_found(path)
    rm = re.match(r"^actions/runs/(\d+)(?:/attempts/(\d+))?(?:/(.*))?$", rest)
    if rm:
        r = find(data, rm.group(1))
        if r is None:
            not_found(path)
        tail = rm.group(3) or ""
        if tail == "":
            out(rest_run(repo, r))
        if tail == "jobs":
            page = int(q.get("page", 1))
            jobs = [rest_job(repo, r, j) for j in r["jobs"]] if page == 1 else []
            out({"total_count": len(r["jobs"]), "jobs": jobs})
        if tail == "artifacts":
            out({"total_count": 0, "artifacts": []})
        if tail == "pending_deployments":
            out([])
        if method == "POST" and tail in ("cancel", "rerun", "rerun-failed-jobs"):
            now = int(time.time() * 1000)
            if tail == "cancel":
                r.update(status="completed", conclusion="cancelled", updated=now)
                for j in r["jobs"]:
                    if j["status"] != "completed":
                        j.update(status="completed", conclusion="cancelled", completed=now)
            else:
                r.update(status="queued", conclusion=None, attempt=r["attempt"] + 1, started=now, updated=now)
                for j in r["jobs"]:
                    if tail == "rerun" or j["conclusion"] != "success":
                        j.update(status="queued", conclusion=None, started=None, completed=None)
                        for s in j["steps"]:
                            s.update(status="queued", conclusion=None, started=None, completed=None)
            save(data)
            sys.exit(0)
        not_found(path)
    cm = re.match(r"^contents/(.+)$", rest)
    if cm and cm.group(1).startswith(".github/workflows/"):
        file = cm.group(1).rsplit("/", 1)[-1]
        ref = q.get("ref")
        # at a revision: that run's file; on a branch (or none): the workflow's newest
        r = next((r for r in data["runs"] if r["file"] == file and r["sha"] == ref), None) if ref else None
        if r is None and not any(r["sha"] == ref for r in data["runs"]):
            r = next((r for r in data["runs"] if r["file"] == file), None)
        if r is None:
            not_found(path)
        print(workflow_yaml(r), end="")
        sys.exit(0)
    if "--json" in argv:
        out("[]")
    sys.exit(0)


def run_cmd(argv):
    data = load()
    repo = flag(argv, "--repo") or flag(argv, "-R") or origin_repo() or ""
    sub = argv[1] if len(argv) > 1 else ""
    if data is None:
        if sub == "view":
            fail("no runs (qarig: qarig scenario <env> pipelines)")
        out("[]")
    if sub == "view":
        rid = next((a for a in argv[2:] if a.isdigit()), None)
        r = find(data, rid) if rid else None
        if r is None:
            fail(f"could not find any workflow run with ID {rid}")
        out(cli_run(repo, r, flag(argv, "--json")))
    if sub == "list":
        runs = data["runs"]
        if flag(argv, "--branch") or flag(argv, "-b"):
            runs = [r for r in runs if r["branch"] == (flag(argv, "--branch") or flag(argv, "-b"))]
        if flag(argv, "--workflow") or flag(argv, "-w"):
            w = flag(argv, "--workflow") or flag(argv, "-w")
            runs = [r for r in runs if w in (r["workflow"], r["file"])]
        limit = int(flag(argv, "--limit") or flag(argv, "-L") or 20)
        out([cli_run(repo, r, flag(argv, "--json")) for r in runs[:limit]])
    sys.exit(0)


def workflow_cmd(argv):
    """`gh workflow run <file> --ref <ref> -f k=v…`: a queued run of the workflow, by hand, newest."""
    data = load()
    sub = argv[1] if len(argv) > 1 else ""
    if sub != "run":
        out("[]" if "--json" in argv else "")
    if data is None:
        fail("no workflows (qarig: qarig scenario <env> pipelines)")
    # the file is the first word after `run` that is not a flag's value
    skip = set()
    for i, a in enumerate(argv):
        if a in ("--ref", "-r", "--repo", "-R", "-f", "-F", "--field", "--raw-field", "--json"):
            skip.add(i + 1)
    file = next((a for i, a in enumerate(argv) if i > 1 and i not in skip and not a.startswith("-")), None)
    like = next((r for r in data["runs"] if r["file"] == file or r["workflow"] == file), None)
    if like is None:
        fail(f"could not find any workflows named {file}")
    if like["workflow"] == "CI":
        fail(f"HTTP 422: Workflow does not have 'workflow_dispatch' trigger (https://docs.github.com/rest)")
    inputs = {}
    for i, a in enumerate(argv):
        if a in ("-f", "-F", "--field", "--raw-field") and i + 1 < len(argv) and "=" in argv[i + 1]:
            k, v = argv[i + 1].split("=", 1)
            inputs[k] = v
    now = int(time.time() * 1000)
    rid = max(r["id"] for r in data["runs"]) + 7_919
    number = max(r["number"] for r in data["runs"] if r["workflow"] == like["workflow"]) + 1
    jobs = []
    for k, j in enumerate(like["jobs"]):
        steps = [{"name": s["name"], "status": "queued", "conclusion": None, "started": None, "completed": None} for s in j["steps"]]
        jobs.append({"id": 51_000_000_000 + rid % 1_000_000 * 10 + k, "key": j["key"], "name": j["name"], "needs": j.get("needs", []), "status": "queued", "conclusion": None, "started": None, "completed": None, "steps": steps})
    env = inputs.get("environment")
    data["runs"].insert(
        0,
        {
            "id": rid,
            "number": number,
            "workflow": like["workflow"],
            "workflow_id": like["workflow_id"],
            "file": like["file"],
            "title": like["workflow"] + (f" · {env}" if env else ""),
            "attempt": 1,
            "event": "workflow_dispatch",
            "status": "queued",
            "conclusion": None,
            "branch": flag(argv, "--ref") or flag(argv, "-r") or "main",
            "sha": like["sha"],
            "created": now,
            "started": now,
            "updated": now,
            "actor": (data.get("me") or ME),
            "pr": None,
            "inputs": inputs,
            "jobs": jobs,
        },
    )
    save(data)
    print(f"✓ Created workflow_dispatch event for {like['file']} at {flag(argv, '--ref') or 'main'}")
    sys.exit(0)


def main(argv):
    log(argv)
    head = " ".join(argv[:2])
    if head in ("auth token", "auth status", "auth git-credential"):
        fail("not logged in (qarig)")
    if head == "repo view":
        repo = (argv[2] if len(argv) > 2 and not argv[2].startswith("-") else None) or origin_repo()
        if repo is None:
            fail("none of the git remotes configured for this repository point to a known GitHub host. To tell gh about a new GitHub host, please use `gh auth login`")
        owner, name = repo.split("/", 1)
        full = {"nameWithOwner": repo, "name": name, "owner": {"login": owner}, "url": f"https://github.com/{repo}", "defaultBranchRef": {"name": "main"}}
        if flag(argv, "--jq") or flag(argv, "-q"):
            answer(argv, full)
        fields = flag(argv, "--json")
        out({k: full[k] for k in fields.split(",") if k in full} if fields else f"{repo}\n")
    if argv[:1] == ["api"]:
        api(argv)
    if argv[:1] == ["pr"] and hub() is not None:
        pr_cmd(argv, hub())
    if argv[:1] == ["run"]:
        run_cmd(argv)
    if argv[:1] == ["workflow"]:
        workflow_cmd(argv)
    if "--json" in argv:
        out("[]")
    sys.exit(0)


if __name__ == "__main__":
    main(sys.argv[1:])
