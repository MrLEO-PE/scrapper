/**
 * The "Sender" tab: steers the Gmail sender (tools/gmail-sender.gs) from the site.
 *
 * The site is public, so it holds no setting and no secret. The page asks for
 * the script's web-app address and password once; that browser keeps them,
 * and every read or change goes straight to your script, which checks the
 * password and every value (cleanSettings_) before saving anything.
 *
 * Countries and cities are picked from the scraped schools, never typed, so
 * they match the letters' own country and city exactly.
 */

/** Country -> [city, schools][], biggest first; cities merged case-blind ("wuhan" = "Wuhan"). */
export function senderPlaces(schools: { country: string | null; city: string | null }[]): Record<string, [string, number][]> {
  const by = new Map<string, Map<string, [string, number]>>();
  for (const s of schools) {
    if (!s.country) continue;
    const cities = by.get(s.country) ?? by.set(s.country, new Map()).get(s.country)!;
    const city = s.city?.trim();
    if (!city) continue;
    const hit = cities.get(city.toLowerCase());
    if (hit) hit[1]++;
    else cities.set(city.toLowerCase(), [city, 1]);
  }
  const out: Record<string, [string, number][]> = {};
  for (const [country, cities] of by) out[country] = [...cities.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return out;
}

export function senderTabBody(places: Record<string, [string, number][]>): string {
  // JSON inside a script tag: "<" escaped so a school name cannot close the tag.
  const data = JSON.stringify(places).replace(/</g, "\\u003c");
  return `
<p class="nr-lead">Which countries and cities get your letters first, how many a day, and practice or real.
The settings live in your Google script, not on this public page. This browser only keeps the script's address and password.</p>
<p id="snd-msg" class="snd-msg" role="status"></p>
<div id="snd-toast" class="snd-toast" role="status" hidden></div>
<script type="application/json" id="snd-data">${data}</script>

<form id="snd-connect" class="snd-box">
  <label>Web app URL <input id="snd-url" type="url" required placeholder="https://script.google.com/macros/s/…/exec" autocomplete="off"></label>
  <label>Secret (QUEUE_SECRET) <input id="snd-secret" type="password" required autocomplete="off"></label>
  <button class="nr-btn primary" type="submit">Connect</button>
</form>

<form id="snd-main" class="snd-box" hidden>
  <p id="snd-state" class="snd-state"></p>
  <p id="snd-totals" class="snd-meta"></p>

  <h2 class="nr-h">Where first</h2>
  <label>Add a country <select id="snd-add"></select></label>
  <ol id="snd-countries" class="snd-countries"></ol>
  <label class="snd-check"><input type="checkbox" id="snd-only"> Only these places (untick: these first, then everywhere else)</label>

  <h2 class="nr-h">How many</h2>
  <label>Emails a day <input id="snd-cap" type="number" min="0" max="90" placeholder="empty: 20, then +10 a week, up to 80"></label>
  <label>Pause until <input id="snd-pause" type="date"></label>

  <h2 class="nr-h">Mode</h2>
  <label class="snd-check"><input type="radio" name="snd-mode" value="true"> Practice: make Gmail drafts, send nothing</label>
  <label class="snd-check"><input type="radio" name="snd-mode" value="false"> Real: send the emails, with your CV</label>
  <label class="snd-check"><input type="checkbox" id="snd-tick"> Only the letters I tick below (untick: every ready letter in my places)</label>

  <p class="snd-actions">
    <button class="nr-btn primary" type="submit">Save</button>
    <button class="nr-btn" type="button" id="snd-forget">Forget this browser</button>
  </p>
</form>

<section id="snd-letters-box" class="snd-box" hidden>
  <h2 class="nr-h">Letters</h2>
  <p class="nr-note">The ready letters in your places, in the order they go. Tick the ones to send, open one to read or rewrite it.
  Your version replaces the generated one and is kept in your Google Drive, never on this site. Under each school: what the scraper
  has learned about it over time, and what passed between you. "Not interested" stops every letter and follow-up to it.</p>
  <p class="snd-actions"><button type="button" class="nr-btn" id="snd-load">Refresh the list</button>
    <select id="snd-show" aria-label="Which letters to show"><option value="all">All letters</option><option value="ready">Ready to go</option><option value="write">Waiting for your line</option></select>
    <span id="snd-lcount" class="snd-meta"></span></p>
  <ol id="snd-letters" class="snd-letters"></ol>
</section>`;
}

export const SENDER_TAB_CSS = `
  .snd-box { display: flex; flex-direction: column; align-items: flex-start; gap: 10px; max-width: 640px; }
  .snd-box[hidden] { display: none; }
  .snd-box label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--muted); }
  .snd-box label:not(.snd-check) { align-self: stretch; }
  .snd-box label.snd-check { flex-direction: row; align-items: center; gap: 8px; color: var(--fg); }
  .snd-box label.snd-check input { width: auto; flex: none; margin: 0; }
  .snd-box input[type=url], .snd-box input[type=password], .snd-box input[type=number], .snd-box input[type=date], .snd-box select {
    font: inherit; font-size: 14px; color: var(--fg); background: var(--bg); border: 1px solid var(--line); border-radius: 6px; padding: 7px 9px;
  }
  .snd-box input:focus-visible, .snd-box select:focus-visible { outline: 2px solid #1f883d; outline-offset: 1px; }
  .snd-box button { cursor: pointer; font: inherit; font-size: 13px; background: none; }
  .snd-box button.primary { background: var(--fg); color: var(--bg); }
  .snd-state { font-weight: 600; margin: 0; }
  .snd-state.real { color: #cf222e; }
  .snd-toast { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); max-width: min(560px, 92vw); padding: 12px 18px; border-radius: 8px; font-size: 14px; font-weight: 600; background: #1a7f37; color: #fff; box-shadow: 0 4px 16px rgba(0,0,0,.3); z-index: 99; }
  .snd-toast.bad { background: #cf222e; }
  .snd-toast[hidden] { display: none; }
  .snd-msg { min-height: 1.2em; color: var(--muted); font-size: 13px; }
  .snd-countries { margin: 0; padding: 0 0 0 22px; align-self: stretch; display: flex; flex-direction: column; gap: 10px; }
  .snd-countries:empty { display: none; }
  .snd-countries > li { border: 1px solid var(--line); border-radius: 7px; padding: 8px 10px; }
  .snd-chead, .snd-cbar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .snd-chead b { margin-right: 4px; }
  .snd-meta { font-size: 12.5px; color: var(--muted); margin-right: auto; }
  .snd-cbar { margin: 6px 0; }
  .snd-cities { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 2px 10px; max-height: 230px; overflow: auto; }
  .snd-box .snd-cities label.snd-check { font-size: 13px; }
  .snd-ready { color: #1f883d; font-weight: 600; }
  .snd-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 8px; }
  .snd-letters { margin: 0; padding: 0 0 0 22px; align-self: stretch; display: flex; flex-direction: column; gap: 8px; }
  .snd-letters > li { border: 1px solid var(--line); border-radius: 7px; padding: 8px 10px; }
  .snd-letters > li.ticked { border-left: 3px solid #1f883d; }
  .snd-letters summary { cursor: pointer; font-size: 13px; color: var(--muted); margin-top: 4px; }
  .snd-letters textarea { font: inherit; font-size: 13.5px; line-height: 1.45; color: var(--fg); background: var(--bg); border: 1px solid var(--line); border-radius: 6px; padding: 8px; width: 100%; box-sizing: border-box; }
  .snd-letters input.snd-subj { font: inherit; font-size: 14px; color: var(--fg); background: var(--bg); border: 1px solid var(--line); border-radius: 6px; padding: 6px 8px; }
  .snd-badge { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: .05em; color: var(--warn); border: 1px solid var(--warn); border-radius: 4px; padding: 1px 5px; }
  .snd-letters > li.snd-no { opacity: .55; }
  .snd-letters > li.snd-no b { text-decoration: line-through; }
  .snd-file { margin: 6px 0 0; padding: 0; list-style: none; font-size: 12.5px; color: var(--muted); }
  .snd-file li { margin: 2px 0; }
  .snd-file b { color: var(--fg); font-weight: 600; }
  .snd-letters .snd-chead > .nr-btn { margin-left: auto; }
`;

export const SENDER_TAB_SCRIPT = `
(function () {
  var KEY = "sender-conn";
  var $ = function (id) { return document.getElementById(id); };
  var PLACES = JSON.parse($("snd-data").textContent);
  var NAMES = Object.keys(PLACES).sort(function (a, b) { return schools(b) - schools(a) || a.localeCompare(b); });
  var conn = {};
  var wasDry = true;
  var ready = {};     // country -> {n, cities: {city: n}}, from the script once connected
  var chosen = [];    // [{name, off: {lowercase city: true}}], in priority order
  try { conn = JSON.parse(localStorage.getItem(KEY) || "{}"); } catch (e) { conn = {}; }

  function schools(c) { return (PLACES[c] || []).reduce(function (t, x) { return t + x[1]; }, 0); }
  function cities(c) { return PLACES[c] || []; }
  function msg(t) { $("snd-msg").textContent = t; }
  // A message at the top of the page is easy to miss from the Save button: say it where the eye is, for a few seconds.
  var toastTimer;
  function toast(t, bad) {
    var el = $("snd-toast");
    el.textContent = t; el.className = "snd-toast" + (bad ? " bad" : ""); el.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { el.hidden = true; }, 7000);
  }
  function list(v) { return String(v || "").split(",").map(function (s) { return s.trim(); }).filter(Boolean); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function btn(text, onclick) { var b = el("button", "nr-btn", text); b.type = "button"; b.onclick = onclick; return b; }
  function readyIn(c) { return ready[c] ? ready[c].n : 0; }
  function writeIn(c) { return ready[c] ? ready[c].w || 0 : 0; }
  function counts(c) { return (readyIn(c) ? "  ·  " + readyIn(c) + " ready" : "") + (writeIn(c) ? "  ·  " + writeIn(c) + " to write" : ""); }

  function renderAdd() {
    var sel = $("snd-add");
    sel.textContent = "";
    sel.appendChild(el("option", "", "Choose a country…")).value = "";
    NAMES.forEach(function (c) {
      if (chosen.some(function (x) { return x.name === c; })) return;
      var o = el("option", "", c + "  ·  " + schools(c) + " schools" + counts(c));
      o.value = c;
      sel.appendChild(o);
    });
  }

  function renderChosen() {
    var ol = $("snd-countries");
    ol.textContent = "";
    chosen.forEach(function (x, i) {
      var li = el("li");
      var head = el("div", "snd-chead");
      head.appendChild(el("b", "", x.name));
      var meta = el("span", "snd-meta", schools(x.name) + " schools");
      if (counts(x.name)) meta.appendChild(el("span", "snd-ready", counts(x.name)));
      head.appendChild(meta);
      if (i > 0) head.appendChild(btn("↑ Up", function () { chosen.splice(i - 1, 0, chosen.splice(i, 1)[0]); render(); }));
      head.appendChild(btn("Remove", function () { chosen.splice(i, 1); render(); }));
      li.appendChild(head);

      var cs = cities(x.name);
      if (cs.length) {
        var bar = el("div", "snd-cbar");
        var count = el("span", "snd-meta");
        var grid = el("div", "snd-cities");
        var boxes = [];
        var recount = function () {
          var on = boxes.filter(function (b) { return b.checked; }).length;
          count.textContent = on === boxes.length ? "All " + on + " cities" : on + " of " + boxes.length + " cities";
        };
        cs.forEach(function (pair) {
          var lab = el("label", "snd-check");
          var box = el("input");
          box.type = "checkbox";
          box.checked = !x.off[pair[0].toLowerCase()];
          box.onchange = function () { if (box.checked) delete x.off[pair[0].toLowerCase()]; else x.off[pair[0].toLowerCase()] = true; recount(); };
          boxes.push(box);
          lab.appendChild(box);
          var r = ready[x.name] && ready[x.name].cities[pair[0]];
          lab.appendChild(document.createTextNode(pair[0] + " · " + pair[1]));
          var w = ready[x.name] && ready[x.name].wcities && ready[x.name].wcities[pair[0]];
          if (r || w) lab.appendChild(el("span", "snd-ready", (r ? " · " + r + " ready" : "") + (w ? " · " + w + " to write" : "")));
          grid.appendChild(lab);
        });
        bar.appendChild(btn("All", function () { x.off = {}; boxes.forEach(function (b) { b.checked = true; }); recount(); }));
        bar.appendChild(btn("None", function () { cs.forEach(function (p) { x.off[p[0].toLowerCase()] = true; }); boxes.forEach(function (b) { b.checked = false; }); recount(); }));
        bar.appendChild(count);
        li.appendChild(bar);
        li.appendChild(grid);
        recount();
      } else {
        li.appendChild(el("p", "nr-note", "No scraped school lists a city here, so the whole country counts."));
      }
      ol.appendChild(li);
    });
  }

  function render() { renderAdd(); renderChosen(); }

  // Saved lists back to tick boxes. A country the scrape never saw is kept as typed.
  function load(st) {
    var cityList = list(st.TARGET_CITIES).map(function (s) { return s.toLowerCase(); });
    chosen = list(st.TARGET_COUNTRIES).map(function (typed) {
      var name = NAMES.filter(function (c) { return c.toLowerCase() === typed.toLowerCase(); })[0] || typed;
      var off = {};
      if (cityList.length) cities(name).forEach(function (p) { if (cityList.indexOf(p[0].toLowerCase()) < 0) off[p[0].toLowerCase()] = true; });
      return { name: name, off: off };
    });
  }

  // Every city ticked everywhere: no city list at all. Otherwise the ticked ones, in order.
  function citySetting() {
    var all = true;
    var on = [];
    chosen.forEach(function (x) {
      cities(x.name).forEach(function (p) { if (x.off[p[0].toLowerCase()]) all = false; else on.push(p[0]); });
    });
    return all ? "" : on.join(", ");
  }

  // Every request goes to your script with the password, and only to Google's script host.
  function post(payload) {
    if (!/^https:\\/\\/script\\.google\\.com\\//.test(conn.url || "")) return Promise.reject(new Error("the URL must start with https://script.google.com/"));
    payload.secret = conn.secret;
    return fetch(conn.url, { method: "POST", body: JSON.stringify(payload) })
      .then(function (r) { return r.json(); })
      .then(function (s) { if (!s.ok) throw new Error(s.error || "the script said no"); return s; });
  }
  function fail(e) {
    $("snd-connect").hidden = false;
    msg("Could not reach the script: " + e.message + ". Check the URL and secret, or redeploy the script.");
    toast("Not saved: " + e.message, true);
  }

  function call(set) {
    msg("Talking to your script… it takes about 10 seconds.");
    post({ action: "settings", set: set || {} })
      .then(function (s) {
        show(s);
        msg(s.rejected.length ? "Not saved, not a valid value: " + s.rejected.join(", ") : set ? "Saved. The next run (6am Malaysia time) uses it." : "Connected.");
        if (set) {
          var n = function (k) { return (s.settings[k] || "").split(",").filter(function (x) { return x.trim(); }).length; };
          toast(s.rejected.length ? "Not saved, not a valid value: " + s.rejected.join(", ")
            : "✓ Saved at " + new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + ": " + n("TARGET_COUNTRIES") + " countries, " + n("TARGET_CITIES") + " cities, " + (s.settings.DAILY_CAP || "ramp") + " a day, " + (s.dry ? "practice" : "REAL") + " mode. The next run (6am Malaysia time) uses it.", !!s.rejected.length);
        }
        loadLetters();
      })
      .catch(fail);
  }

  var letters = [];
  function loadLetters() {
    $("snd-lcount").textContent = "Loading…";
    post({ action: "letters" }).then(function (s) { letters = s.letters; renderLetters(); }).catch(fail);
  }
  // A letter waiting for your line can go only once your saved text has the gap filled (the script checks it too).
  var GAP = "[YOUR LINE";
  function written(l) { return !l.needsYou || !!(l.edit && l.edit.bodyText && l.edit.bodyText.indexOf(GAP) < 0); }
  function countLetters() {
    var live = letters.filter(function (l) { return !l.no; });
    var t = live.filter(function (l) { return l.edit && l.edit.ok && written(l); }).length;
    var w = live.filter(function (l) { return !written(l); }).length;
    var n = letters.length - live.length;
    $("snd-lcount").textContent = (live.length - w) + " ready to go · " + w + " waiting for your line · " + t + " ticked to send" + (n ? " · " + n + " not interested" : "");
  }
  function filterLetters() {
    var show = $("snd-show").value;
    Array.prototype.forEach.call($("snd-letters").children, function (li, i) {
      var l = letters[i];
      li.hidden = !!l && ((show === "ready" && (!written(l) || l.no)) || (show === "write" && written(l)));
    });
  }
  // Not interested is a site mark like the Email tab's, kept in your Drive by the marks sync (markssync.ts):
  // the sender sends that address no letter and no follow-up.
  function markNo(l, on) {
    var key = String(l.to).toLowerCase();
    var m = {};
    try { m = JSON.parse(localStorage.getItem("email-marks") || "{}") || {}; } catch (e) { m = {}; }
    if (on) m[key] = { s: "skipped", at: new Date().toISOString() }; else delete m[key];
    try { localStorage.setItem("email-marks", JSON.stringify(m)); } catch (e) { /* private window */ }
    if (window.syncMarks) window.syncMarks();
    l.no = on;
  }
  function renderLetters() {
    var ol = $("snd-letters");
    ol.textContent = "";
    $("snd-letters-box").hidden = false;
    letters.forEach(function (l) {
      var li = el("li", l.no ? "snd-no" : l.edit && l.edit.ok && written(l) ? "ticked" : "");
      var top = el("div", "snd-chead");
      var head = el("label", "snd-check");
      var tick = el("input");
      tick.type = "checkbox";
      tick.checked = !!(l.edit && l.edit.ok && written(l));
      tick.disabled = !!l.no;
      head.appendChild(tick);
      head.appendChild(el("b", "", l.school || l.to));
      head.appendChild(el("span", "snd-meta", [l.city, l.country].filter(Boolean).join(", ") + " · " + l.to));
      var badge = el("span", "snd-badge");
      var setBadge = function () {
        badge.textContent = written(l) ? "your version" : "write your line";
        badge.hidden = written(l) && !(l.edit && (l.edit.subject || l.edit.bodyText));
      };
      setBadge();
      head.appendChild(badge);
      top.appendChild(head);
      var noBtn = btn(l.no ? "Not interested ✓ · undo" : "Not interested", function () {
        markNo(l, !l.no);
        noBtn.textContent = l.no ? "Not interested ✓ · undo" : "Not interested";
        tick.disabled = !!l.no;
        li.className = l.no ? "snd-no" : tick.checked ? "ticked" : "";
        countLetters();
      });
      noBtn.title = "No letter and no follow-up to this address. Kept in your Google Drive.";
      top.appendChild(noBtn);
      li.appendChild(top);
      // The school's file: what the scraper learned over time, and what passed between you.
      if (l.memo || (l.history && l.history.length)) {
        var file = el("ul", "snd-file");
        if (l.memo) { var m = el("li"); m.appendChild(el("b", "", "Known: ")); m.appendChild(document.createTextNode(l.memo)); file.appendChild(m); }
        (l.history || []).forEach(function (h) { var p = el("li"); p.appendChild(el("b", "", "With you: ")); p.appendChild(document.createTextNode(h)); file.appendChild(p); });
        li.appendChild(file);
      }
      if (l.needsYou) li.appendChild(el("p", "nr-note", "Why: " + l.why + ". Replace the [YOUR LINE …] gap with one true sentence about this school, save, then tick."));

      var more = el("details");
      more.appendChild(el("summary", "", "Read or rewrite"));
      var subjLab = el("label", "", "Subject");
      var subj = el("input", "snd-subj");
      subj.value = (l.edit && l.edit.subject) || l.subject;
      subjLab.appendChild(subj);
      var bodyLab = el("label", "", "Letter (your CV is attached)");
      var body = el("textarea");
      body.rows = 18;
      body.value = (l.edit && l.edit.bodyText) || l.bodyText;
      bodyLab.appendChild(body);
      var note = el("span", "snd-meta");
      var bar = el("p", "snd-actions");
      var save = function (payload, done) {
        payload.action = "edit";
        payload.to = l.to;
        note.textContent = "Saving…";
        post(payload).then(function (s) { l.edit = s.edit; done(); note.textContent = "Saved."; countLetters(); }).catch(function (e) { note.textContent = "Not saved: " + e.message; });
      };
      tick.onchange = function () {
        if (tick.checked && !written(l)) {
          tick.checked = false;
          more.open = true;
          note.textContent = "Write your line in place of the [YOUR LINE …] gap and save first.";
          return;
        }
        save({ ok: tick.checked }, function () { li.className = tick.checked ? "ticked" : ""; countLetters(); });
      };
      bar.appendChild(btn("Save my version", function () {
        var gapLeft = l.needsYou && body.value.indexOf(GAP) >= 0;
        // A letter waiting for your line is always saved as your text, so the sender can check the gap is gone.
        save({ ok: tick.checked && !gapLeft, subject: subj.value === l.subject ? "" : subj.value, bodyText: !l.needsYou && body.value === l.bodyText ? "" : body.value },
          function () {
            setBadge();
            if (gapLeft) { tick.checked = false; li.className = ""; }
            setTimeout(function () { if (gapLeft) note.textContent = "Saved, but the [YOUR LINE …] gap is still there: it will not be sent until you replace it."; }, 0);
          });
      }));
      bar.appendChild(btn("Back to the generated letter", function () {
        save({ ok: false, subject: "", bodyText: "" }, function () { subj.value = l.subject; body.value = l.bodyText; tick.checked = false; li.className = ""; setBadge(); });
      }));
      bar.appendChild(note);
      more.appendChild(subjLab);
      more.appendChild(bodyLab);
      more.appendChild(bar);
      li.appendChild(more);
      ol.appendChild(li);
    });
    if (!letters.length) ol.appendChild(el("li", "", "No letter in your places yet. Add places above, or wait for the next scrape."));
    countLetters();
    filterLetters();
  }

  function show(s) {
    var st = s.settings;
    wasDry = s.dry;
    ready = s.places || {};
    $("snd-connect").hidden = true;
    $("snd-main").hidden = false;
    load(st);
    render();
    $("snd-only").checked = st.ONLY_TARGETS !== "false";
    $("snd-cap").value = st.DAILY_CAP;
    $("snd-pause").value = st.PAUSE_UNTIL;
    document.querySelector('input[name=snd-mode][value="' + s.dry + '"]').checked = true;
    $("snd-tick").checked = st.TICK_TO_SEND !== "false";
    var state = $("snd-state");
    state.className = "snd-state" + (s.dry ? "" : " real");
    state.textContent = (s.dry ? "Practice mode: drafts only." : "REAL mode: emails are sent.") +
      (st.PAUSE_UNTIL ? " Paused until " + st.PAUSE_UNTIL + "." : "") +
      " Today " + s.today + " of " + s.cap + ". Next run: " + s.next + " letters, out of " + s.waiting + " ready and " + (s.toWrite || 0) + " waiting for your line" +
      (st.TICK_TO_SEND !== "false" ? " (" + s.ticked + " ticked)." : ".");
    $("snd-totals").textContent = s.totals ? "So far: " + s.totals + "." : "";
  }

  $("snd-add").onchange = function () {
    var c = this.value;
    if (!c) return;
    chosen.push({ name: c, off: {} });
    render();
  };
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
      TARGET_COUNTRIES: chosen.map(function (x) { return x.name; }).join(", "),
      TARGET_CITIES: citySetting(),
      ONLY_TARGETS: String($("snd-only").checked),
      DAILY_CAP: $("snd-cap").value,
      PAUSE_UNTIL: $("snd-pause").value,
      DRY_RUN: real ? "false" : "true",
      TICK_TO_SEND: String($("snd-tick").checked)
    });
  };
  $("snd-load").onclick = loadLetters;
  $("snd-show").onchange = filterLetters;
  $("snd-forget").onclick = function () {
    try { localStorage.removeItem(KEY); } catch (err) { /* nothing stored */ }
    conn = {};
    $("snd-main").hidden = true;
    $("snd-letters-box").hidden = true;
    $("snd-connect").hidden = false;
    msg("Forgotten in this browser.");
  };
  // A saved connection is used at once. The script takes several seconds to answer: keep the form
  // hidden meanwhile, and filled, so it never looks forgotten (it shows again only if the call fails).
  if (conn.url && conn.secret) {
    $("snd-url").value = conn.url;
    $("snd-secret").value = conn.secret;
    $("snd-connect").hidden = true;
    call();
  }
})();
`;
