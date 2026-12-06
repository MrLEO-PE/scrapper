/**
 * The "Sender" tab: steers the Gmail sender (tools/gmail-sender.gs) from the site.
 *
 * The site is public, so it holds no setting and no secret. The page asks for
 * the script's web-app address and password once; that browser keeps them,
 * and every read or change goes straight to your script, which checks the
 * password and every value (cleanSettings_) before saving anything.
 */

export const SENDER_TAB_BODY = `
<p class="nr-lead">Which countries and cities get your letters first, how many a day, and practice or real.
The settings live in your Google script, not on this public page. This browser only keeps the script's address and password.</p>
<p id="snd-msg" class="snd-msg" role="status"></p>

<form id="snd-connect" class="snd-box">
  <label>Web app URL <input id="snd-url" type="url" required placeholder="https://script.google.com/macros/s/…/exec" autocomplete="off"></label>
  <label>Secret (QUEUE_SECRET) <input id="snd-secret" type="password" required autocomplete="off"></label>
  <button class="nr-btn primary" type="submit">Connect</button>
</form>

<form id="snd-main" class="snd-box" hidden>
  <p id="snd-state" class="snd-state"></p>

  <h2 class="nr-h">Where first</h2>
  <label>Countries, in order <input id="snd-countries" placeholder="Thailand, Malaysia"></label>
  <label>Cities, in order <input id="snd-cities" placeholder="Bangkok, Kuala Lumpur"></label>
  <label class="snd-check"><input type="checkbox" id="snd-only"> Only these places (untick: these first, then everywhere else)</label>
  <p class="nr-note">Waiting in the queue. Click one to add it:</p>
  <ul id="snd-places" class="snd-places"></ul>

  <h2 class="nr-h">How many</h2>
  <label>Emails a day <input id="snd-cap" type="number" min="0" max="90" placeholder="empty: 20, then +10 a week, up to 80"></label>
  <label>Pause until <input id="snd-pause" type="date"></label>

  <h2 class="nr-h">Mode</h2>
  <label class="snd-check"><input type="radio" name="snd-mode" value="true"> Practice: make Gmail drafts, send nothing</label>
  <label class="snd-check"><input type="radio" name="snd-mode" value="false"> Real: send the emails, with your CV</label>

  <p class="snd-actions">
    <button class="nr-btn primary" type="submit">Save</button>
    <button class="nr-btn" type="button" id="snd-forget">Forget this browser</button>
  </p>
</form>`;

export const SENDER_TAB_CSS = `
  .snd-box { display: flex; flex-direction: column; align-items: flex-start; gap: 10px; max-width: 560px; }
  .snd-box[hidden] { display: none; }
  .snd-box label:not(.snd-check) { align-self: stretch; }
  .snd-box label.snd-check input { width: auto; flex: none; margin: 0; }
  .snd-box label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--muted); }
  .snd-box label.snd-check { flex-direction: row; align-items: center; gap: 8px; color: var(--fg); }
  .snd-box input[type=url], .snd-box input[type=password], .snd-box input[type=number], .snd-box input[type=date], .snd-box input:not([type]) {
    font: inherit; font-size: 14px; color: var(--fg); background: var(--bg); border: 1px solid var(--line); border-radius: 6px; padding: 7px 9px;
  }
  .snd-box input:focus-visible { outline: 2px solid #1f883d; outline-offset: 1px; }
  .snd-box button { cursor: pointer; font: inherit; font-size: 13px; background: none; }
  .snd-box button.primary { background: var(--fg); color: var(--bg); }
  .snd-state { font-weight: 600; margin: 0; }
  .snd-state.real { color: #cf222e; }
  .snd-msg { min-height: 1.2em; color: var(--muted); font-size: 13px; }
  .snd-places { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  .snd-places li { display: flex; flex-wrap: wrap; gap: 5px; }
  .snd-places button.city { color: var(--muted); }
  .snd-actions { display: flex; gap: 8px; margin-top: 8px; }
`;

export const SENDER_TAB_SCRIPT = `
(function () {
  var KEY = "sender-conn";
  var $ = function (id) { return document.getElementById(id); };
  var conn = {};
  var wasDry = true;
  try { conn = JSON.parse(localStorage.getItem(KEY) || "{}"); } catch (e) { conn = {}; }

  function msg(t) { $("snd-msg").textContent = t; }
  function list(id) { return $(id).value.split(",").map(function (s) { return s.trim(); }).filter(Boolean); }
  function add(id, v) { var l = list(id); if (l.indexOf(v) < 0) l.push(v); $(id).value = l.join(", "); }
  function btn(text, cls, onclick) {
    var b = document.createElement("button");
    b.type = "button"; b.className = "nr-btn " + cls; b.textContent = text; b.onclick = onclick;
    return b;
  }

  function call(set) {
    // The password only ever goes to Google's script host.
    if (!/^https:\\/\\/script\\.google\\.com\\//.test(conn.url || "")) return msg("The URL must start with https://script.google.com/");
    msg("Talking to your script…");
    fetch(conn.url, { method: "POST", body: JSON.stringify({ secret: conn.secret, action: "settings", set: set || {} }) })
      .then(function (r) { return r.json(); })
      .then(function (s) {
        if (!s.ok) throw new Error(s.error || "the script said no");
        show(s);
        msg(s.rejected.length ? "Not saved, not a valid value: " + s.rejected.join(", ") : set ? "Saved. The next run (8am) uses it." : "Connected.");
      })
      .catch(function (e) { msg("Could not reach the script: " + e.message + ". Check the URL and secret, or redeploy the script."); });
  }

  function show(s) {
    var st = s.settings;
    wasDry = s.dry;
    $("snd-connect").hidden = true;
    $("snd-main").hidden = false;
    $("snd-countries").value = st.TARGET_COUNTRIES;
    $("snd-cities").value = st.TARGET_CITIES;
    $("snd-only").checked = st.ONLY_TARGETS !== "false";
    $("snd-cap").value = st.DAILY_CAP;
    $("snd-pause").value = st.PAUSE_UNTIL;
    document.querySelector('input[name=snd-mode][value="' + s.dry + '"]').checked = true;
    var state = $("snd-state");
    state.className = "snd-state" + (s.dry ? "" : " real");
    state.textContent = (s.dry ? "Practice mode: drafts only." : "REAL mode: emails are sent.") +
      (st.PAUSE_UNTIL ? " Paused until " + st.PAUSE_UNTIL + "." : "") +
      " Today " + s.today + " of " + s.cap + ". Next run: " + s.next + " letters, out of " + s.waiting + " waiting.";
    var ul = $("snd-places");
    ul.textContent = "";
    Object.keys(s.places).sort(function (a, b) { return s.places[b].n - s.places[a].n; }).forEach(function (c) {
      var li = document.createElement("li");
      li.appendChild(btn(c + " · " + s.places[c].n, "", function () { add("snd-countries", c); }));
      Object.keys(s.places[c].cities).forEach(function (y) {
        li.appendChild(btn(y + " · " + s.places[c].cities[y], "city", function () { add("snd-cities", y); }));
      });
      ul.appendChild(li);
    });
    if (!ul.children.length) ul.textContent = "No letters waiting. The next scrape adds the ready ones.";
  }

  $("snd-connect").onsubmit = function (e) {
    e.preventDefault();
    conn = { url: $("snd-url").value.trim(), secret: $("snd-secret").value };
    try { localStorage.setItem(KEY, JSON.stringify(conn)); } catch (err) { /* private window: works until the tab closes */ }
    call();
  };
  $("snd-main").onsubmit = function (e) {
    e.preventDefault();
    var real = document.querySelector("input[name=snd-mode]:checked").value === "false";
    if (real && wasDry && !confirm("Real mode: from the next run, emails go out from your Gmail with your CV. Continue?")) return;
    call({
      TARGET_COUNTRIES: list("snd-countries").join(", "),
      TARGET_CITIES: list("snd-cities").join(", "),
      ONLY_TARGETS: String($("snd-only").checked),
      DAILY_CAP: $("snd-cap").value,
      PAUSE_UNTIL: $("snd-pause").value,
      DRY_RUN: real ? "false" : "true"
    });
  };
  $("snd-forget").onclick = function () {
    try { localStorage.removeItem(KEY); } catch (err) { /* nothing stored */ }
    conn = {};
    $("snd-main").hidden = true;
    $("snd-connect").hidden = false;
    msg("Forgotten in this browser.");
  };
  if (conn.url && conn.secret) call();
})();
`;
