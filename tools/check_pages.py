"""Health check for the GitHub Pages apps: page loads (HTTP 200) and every
inline <script> passes `node --check`. Prints one line per app, exits 1 on any failure."""
import re, subprocess, sys, tempfile, urllib.request, os

APPS = sys.argv[1:]  # "Name=https://..." pairs
SCRIPT = re.compile(r"<script\b([^>]*)>(.*?)</script>", re.S | re.I)
fail = 0
for pair in APPS:
    name, url = pair.split("=", 1)
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "health-check"})
        with urllib.request.urlopen(req, timeout=30) as r:
            html = r.read().decode("utf-8", "replace")
    except Exception as e:  # HTTPError included (404, 5xx)
        print(f"FAIL {name} page: {e}"); fail = 1; continue
    bad = []
    for i, (attrs, body) in enumerate(SCRIPT.findall(html)):
        if "src=" in attrs.lower() or not body.strip():
            continue
        t = re.search(r"type\s*=\s*['\"]?([^'\"\s>]+)", attrs, re.I)
        t = t.group(1).lower() if t else "text/javascript"
        if t not in ("text/javascript", "application/javascript", "module"):
            continue  # JSON, templates, babel etc.
        with tempfile.NamedTemporaryFile("w", suffix=".mjs" if t == "module" else ".js", delete=False) as f:
            f.write(body)
        r = subprocess.run(["node", "--check", f.name], capture_output=True, text=True)
        os.unlink(f.name)
        if r.returncode:
            err = next((l for l in r.stderr.splitlines() if "Error" in l), r.stderr.strip()[:200])
            bad.append(f"script #{i+1}: {err}")
    if bad:
        print(f"FAIL {name} " + " | ".join(bad)); fail = 1
    else:
        print(f"OK   {name}")
sys.exit(fail)
