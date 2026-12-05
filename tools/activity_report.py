"""How long since Leo last changed each repo (bot commits ignored).
Writes a markdown table to stdout. Usage: activity_report.py OWNER"""
import json, os, sys, urllib.request
from datetime import datetime, timezone

OWNER = sys.argv[1]
TOKEN = os.environ.get("GH_TOKEN", "")
IDLE_DAYS = 60  # flag projects untouched for this long

def get(path):
    req = urllib.request.Request("https://api.github.com/" + path,
                                 headers={"Accept": "application/vnd.github+json",
                                          **({"Authorization": f"Bearer {TOKEN}"} if TOKEN else {})})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)

def is_bot(c):
    login = ((c.get("author") or {}).get("login") or "") + ((c.get("committer") or {}).get("login") or "")
    name = c["commit"]["author"]["name"]
    return "[bot]" in login or "github-actions" in name.lower()

now = datetime.now(timezone.utc)
rows = []
for repo in get(f"users/{OWNER}/repos?per_page=100&type=owner"):
    if repo["fork"] or repo["archived"]:
        continue
    last = None
    try:
        for c in get(f"repos/{OWNER}/{repo['name']}/commits?per_page=50"):
            if not is_bot(c):
                last = datetime.fromisoformat(c["commit"]["author"]["date"].replace("Z", "+00:00"))
                break
    except Exception:  # empty repo answers 409
        pass
    days = (now - last).days if last else None
    rows.append((days if days is not None else 99999, repo["name"], last))

rows.sort(reverse=True)
print(f"| Project | Last change by you | Days idle |\n|---|---|---|")
for days, name, last in rows:
    flag = " ⚠️" if days >= IDLE_DAYS else ""
    print(f"| {name} | {last:%d %b %Y} | {days}{flag} |" if last else f"| {name} | never | ⚠️ |")
idle = [n for d, n, _ in rows if d >= IDLE_DAYS]
print(f"\n⚠️ = untouched for {IDLE_DAYS}+ days: {', '.join(idle) if idle else 'none'}. "
      "Supabase keep-alive still runs for these; remove a project from the workflow when you stop it.")
