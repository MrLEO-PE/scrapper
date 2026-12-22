/**
 * Keeps the site's marks in your Google Drive (Leo, 2026-12-22): roles applied for or not wanted, addresses
 * applied to or not wanted, the No robot ticks.
 *
 * The pages are static and public, so the marks lived in one browser only: clearing it or changing laptop lost
 * them, and the scraper never saw them. Every page now sends them to your Gmail sender (tools/gmail-sender.gs,
 * action "marks") while this browser is connected to it on the Sender tab, and takes back what the Drive file
 * holds, so another browser gets your marks too. What came back last is kept ("marks-synced"): a mark gone since
 * then was undone here and is dropped there; one there and never here came from another browser and is added here.
 */
export const MARKS_SYNC_SCRIPT = `
(function () {
  var KINDS = ["applied-dates", "skipped-dates", "email-marks", "norobot-ticked"];
  var SNAP = "marks-synced";
  var conn = {};
  try { conn = JSON.parse(localStorage.getItem("sender-conn") || "{}"); } catch (e) { conn = {}; }
  if (!/^https:\\/\\/script\\.google\\.com\\//.test(conn.url || "") || !conn.secret) return;
  function read(k) { try { return JSON.parse(localStorage.getItem(k) || "{}") || {}; } catch (e) { return {}; } }
  function write(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* full, or a private window */ } }
  function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  function changes() {
    var snap = read(SNAP), set = {}, drop = {}, any = false;
    KINDS.forEach(function (k) {
      var mine = read(k), was = snap[k] || {};
      set[k] = {}; drop[k] = [];
      Object.keys(mine).forEach(function (x) { if (!same(mine[x], was[x])) { set[k][x] = mine[x]; any = true; } });
      Object.keys(was).forEach(function (x) { if (!(x in mine)) { drop[k].push(x); any = true; } });
    });
    return any ? { set: set, drop: drop } : null;
  }
  var busy = false;
  function sync(first) {
    var c = changes();
    if (busy || (!c && first !== true)) return;
    busy = true;
    var then = {};
    KINDS.forEach(function (k) { then[k] = read(k); });
    var body = JSON.stringify({ secret: conn.secret, action: "marks", set: c ? c.set : {}, drop: c ? c.drop : {} });
    // keepalive lets a change made just before the page closes still arrive; browsers allow it for small bodies only.
    fetch(conn.url, { method: "POST", body: body, keepalive: body.length < 60000 })
      .then(function (r) { return r.json(); })
      .then(function (s) {
        busy = false;
        if (!s || !s.ok || !s.marks) return;
        var fresh = false;
        KINDS.forEach(function (k) {
          var srv = s.marks[k] || {}, now = read(k), out = {};
          Object.keys(srv).forEach(function (x) { out[x] = srv[x]; });
          // A click made while the request was out stays, and goes with the next one.
          Object.keys(now).forEach(function (x) { if (!same(now[x], then[k][x])) out[x] = now[x]; });
          Object.keys(then[k]).forEach(function (x) { if (!(x in now)) delete out[x]; });
          if (!same(out, now)) { write(k, out); fresh = true; }
        });
        write(SNAP, s.marks);
        // Marks from another browser: this page was drawn without them, so draw it again, once.
        if (fresh && first === true && !sessionStorage.getItem("marks-restored")) { sessionStorage.setItem("marks-restored", "1"); location.reload(); }
      })
      .catch(function () { busy = false; });
  }
  window.syncMarks = sync;
  sync(true);
  setInterval(sync, 5000);
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "hidden") sync(); });
})();
`;
