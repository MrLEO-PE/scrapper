/**
 * Sends your ready application letters from YOUR Gmail (Google Apps Script),
 * once a day, a few at a time. Nothing is installed on a server.
 *
 * HOW THE LETTERS GET HERE. The repo is public, so the letters never go into
 * it. After each scrape the GitHub workflow POSTs the ready letters to this
 * script's web-app address with a shared secret; the script keeps them in a
 * private file in your Drive. Who you wrote to stays in a private sheet in
 * your Drive ("Jobs sender log"), never in the repo.
 *
 * SETUP: README, section "Send the ready letters from Gmail". In short:
 *  1. script.google.com -> New project -> paste this whole file.
 *  2. Project Settings -> Script properties -> add
 *       QUEUE_SECRET = a long random password (the same one goes in GitHub)
 *       CV_FILE_ID   = the Drive file ID of your CV (PDF)
 *       DRY_RUN      = true   (drafts only; set false yourself to really send)
 *  3. Run  setup()  once and approve the permissions.
 *  4. Deploy -> New deployment -> Web app, Execute as: Me, Who has access:
 *     Anyone. The URL goes into GitHub as SENDER_URL.
 *
 * OPTIONAL SCRIPT PROPERTIES (the site's Sender tab sets these for you)
 *   PAUSE_UNTIL       2027-01-04    nothing is drafted or sent before this day
 *   TARGET_COUNTRIES  Vietnam, Thailand   these first, in this order
 *   TARGET_CITIES     Hanoi, Bangkok      these first, in this order
 *   ONLY_TARGETS      true    with targets set: only them (false: them first, then the rest)
 *   DAILY_START 20, DAILY_STEP 10, DAILY_MAX 80   the ramp, per week since the first real send
 *   DAILY_CAP         a fixed number a day instead of the ramp
 *   SUMMARY_TO        where the daily summary goes (default: this account)
 *   TICK_TO_SEND      true    only letters you ticked in the Sender tab go (false: every ready letter)
 *   NEVER_WRITE       @school.edu, a@b.org   never a letter, follow-up, forward or thank-you to these (your own school)
 *   NO_FOLLOW_UP      @school.edu, a@b.org   no follow-up to these
 *
 * YOUR EDITS. The Sender tab lists the ready letters; you tick the ones to
 * send and may rewrite any. Ticks and edits live in a private Drive file
 * ("jobs-sender-edits.json"), never in the repo, and your text replaces the
 * generated one when that letter goes.
 *
 * KEPT FOR GOOD (Leo, 2026-12-22). Every school answer goes once into the
 * "Answers" tab of the log sheet (date, who, what it means, their words), so
 * what each school told you never depends on a Gmail search window. The site's
 * marks (applied, not interested, ticks) live in a private Drive file
 * ("jobs-sender-marks.json") as well as in the browser: no browser holds the
 * only copy, and an address marked not interested gets no letter.
 *
 * WAITING FOR YOU (Leo, 2026-12-23). A school that asked to talk (your
 * availability, a time, a confirmation) and got nothing from you is listed in
 * the daily summary, and the desktop cat (tools/action-cat.ps1) shows it, until
 * you write to that school or for WAIT_DAYS days.
 *
 * NOT TWICE IN TWO MONTHS. A school is skipped when the log sheet or your Gmail
 * Sent folder holds a letter to any of its addresses from the last RESEND_DAYS
 * (60); after that it may get a new one. A letter is logged before the send, so
 * a send that fails half-way is not retried: better one letter missing than one
 * sent twice. Errors are listed in the daily summary.
 *
 * ORDER. Your countries in your order, your cities first inside each, then top
 * school first (the queue's order). When a country you picked has no ready
 * letter left, the daily summary says so first, so you can pick the next.
 */

var HARD_STOP = 90; // a free Gmail account may send to about 100 recipients a day
// A school written to in the last 60 days gets no new letter; one written to before that may (Leo, 2026-12-07).
var RESEND_DAYS = 60;
var APPLIED_LABEL = "Jobs/Applied";
var DRAFT_LABEL = "Jobs/Draft";
var REPLIED_LABEL = "Jobs/Replied";
// A school that says no (no PE post, post filled, no foreigners) gets a short thank-you 5 to 10 minutes later (Leo, 2026-12-21).
var THANKED_LABEL = "Jobs/Thanked";
var THANKS_TEXT = [
  "Hello,", "",
  "Thank you for reviewing my application and for taking the time to reply. I hope I get the chance to work with your school one day, so please keep me in mind if a PE post opens."
];
// Sends are spread over the morning, one run an hour, a share of the day each (Leo, 2026-12-07); the
// day's summary goes with the last run. Hours in the script's time zone (Malaysia).
var FIRST_HOUR = 6;
var LAST_HOUR = 11;
// One polite follow-up, 10 to 14 days after the letter, when nobody answered (Leo, 2026-12-07). Never a second.
var FOLLOW_UP_FROM_DAYS = 10;
var FOLLOW_UP_TO_DAYS = 14;
// An invitation to talk that you have not answered is chased, in the summary and by the desktop cat, this many days (Leo, 2026-12-23).
var WAIT_DAYS = 14;
var CALENDAR_URL = "https://calendar.google.com/calendar/u/0/appointments/schedules/AcZssZ11Q0hKM7vBpK0yiiDR-LuG1bPSrLuwYa0ArmGAq8NLKKyOyT_Zzx2xGRr4KRUNXlhDS6f_kgG0";
var SIGNATURE = ["Kind regards,", "Leo SEVIN", "Coordinator and Physical Education Teacher"];
var LOG_NAME = "Jobs sender log";
var QUEUE_NAME = "jobs-sender-queue.json";
var EDITS_NAME = "jobs-sender-edits.json";
var MARKS_NAME = "jobs-sender-marks.json";
// The site's marks, by the browser key each tab keeps them under: adverts applied to or not wanted, addresses, No robot ticks.
var MARK_KINDS = ["applied-dates", "skipped-dates", "email-marks", "norobot-ticked"];
var ANSWERS_TAB = "Answers";
// What an answer means, in the words the summary and the Sender tab use.
var MEANS = { interview: "wants to talk: answer today", portal: "asks you to apply on their form", vacancy: "no PE post now", foreign: "no foreign teachers", reply: "wrote back" };
// The application threads, sent and received, that npm run sync-sent reads back (your letters' subjects carry both).
var HISTORY_QUERY = "subject:(Leo Sevin Application) newer_than:2y";

function setup() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "sendDaily") ScriptApp.deleteTrigger(t);
  });
  // Every hour; sendDaily itself acts only from FIRST_HOUR to LAST_HOUR in the script's time zone (set it to Malaysia, GMT+8, in Project Settings).
  ScriptApp.newTrigger("sendDaily").timeBased().everyHours(1).create();
  logSheet_();
  GmailApp.getUserLabelByName(APPLIED_LABEL) || GmailApp.createLabel(APPLIED_LABEL);
  GmailApp.getUserLabelByName(DRAFT_LABEL) || GmailApp.createLabel(DRAFT_LABEL);
  // Asks for the Drive permission now, not at eight tomorrow morning.
  var cv = PropertiesService.getScriptProperties().getProperty("CV_FILE_ID");
  if (cv) console.log("CV found: " + DriveApp.getFileById(cv).getName());
}

/** The workflow posts {secret, letters}; your PC posts {secret, action: "sync", sent} (npm run sync-sent). */
function doPost(e) {
  var props = PropertiesService.getScriptProperties();
  var body = JSON.parse((e && e.postData && e.postData.contents) || "{}");
  var secret = props.getProperty("QUEUE_SECRET");
  if (!secret || body.secret !== secret) return json_({ ok: false, error: "wrong secret" });

  // The Sender tab on the site: read the settings, or change them.
  if (body.action === "settings") {
    var bad = [];
    var set = cleanSettings_(body.set || {}, bad);
    Object.keys(set).forEach(function (k) { if (set[k] === null) props.deleteProperty(k); else props.setProperty(k, set[k]); });
    return json_(status_(bad));
  }

  // The Sender tab's letter list: the ready letters in your places, with your ticks and edits.
  if (body.action === "letters") return json_(lettersFor_());

  // A tick or an edit for one letter. Locked: two quick clicks must not lose each other's change.
  if (body.action === "edit") {
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      var edits = readEdits_(props.getProperties());
      var r = editOne_(edits, body);
      if (!r.ok) return json_(r);
      writeEdits_(edits);
      return json_({ ok: true, edit: edits[r.to] || null });
    } finally { lock.releaseLock(); }
  }

  // The site's marks, sent by every page while the Sender tab is connected: kept in your Drive, so no browser holds the only copy.
  if (body.action === "marks") {
    var mlock = LockService.getScriptLock();
    mlock.waitLock(20000);
    try {
      var stored = readMarks_(props.getProperties());
      var merged = applyMarks_(stored, body.set || {}, body.drop || {});
      if (JSON.stringify(merged) !== JSON.stringify(stored)) writeMarks_(merged);
      return json_({ ok: true, marks: merged });
    } finally { mlock.releaseLock(); }
  }

  if (body.action === "sync") {
    var sheet = logSheet_();
    var known = loggedEmails_(sheet, true);
    (body.sent || []).forEach(function (r) {
      var email = String(r.email || "").toLowerCase();
      if (!email || known[email]) return;
      sheet.appendRow([r.date || "", email, (r.schools || []).join(" / "), "", "sent", "from the sent log on your PC"]);
      known[email] = true;
    });
    return json_({ ok: true, sent: sentRows_(sheet), history: history_() });
  }

  // What the answering schools said (portal, no vacancy, no foreigners): the workflow reads it after the queue post.
  // The desktop cat also asks for the invitations waiting for you ("waiting": true). The scrape never does, so they
  // never reach the public repo. New answers are logged first, so one that came in this afternoon shows today.
  if (body.action === "outcomes") {
    var res = { ok: true, outcomes: outcomes_() };
    if (body.waiting) {
      var me = Session.getEffectiveUser().getEmail().toLowerCase();
      try { logAnswers_(me, 2); res.waiting = waitingInvites_(me, props.getProperties()); } catch (err) { console.log("waiting: " + err); res.waiting = []; }
    }
    return json_(res);
  }

  // Only the workflow's post replaces the queue; anything else must not wipe it.
  if (!Array.isArray(body.letters)) return json_({ ok: false, error: "unknown action" });
  var letters = body.letters.filter(function (l) { return l.to && l.subject && l.bodyHtml; });
  // Letters waiting for your line: shown in the tab, sent only once you wrote it (ownLetters_).
  var toWrite = (body.toWrite || []).filter(function (l) { return l.to && l.subject && l.bodyText; });
  var content = JSON.stringify({ received: new Date().toISOString(), letters: letters, toWrite: toWrite });
  var id = props.getProperty("QUEUE_FILE_ID");
  if (id) DriveApp.getFileById(id).setContent(content);
  else props.setProperty("QUEUE_FILE_ID", DriveApp.createFile(QUEUE_NAME, content, MimeType.PLAIN_TEXT).getId());
  // The addresses that bounced go back to the scraper, which then looks for another address for those schools.
  return json_({ ok: true, letters: letters.length, bounced: Object.keys(bouncedAddresses_()) });
}

/** Every 5 minutes: a thank-you to each school answer that declines, sent 5 to 10 minutes after it came in. */
function thankDeclines() {
  var p = PropertiesService.getScriptProperties().getProperties();
  if (String(p.DRY_RUN || "true").toLowerCase() !== "false") return;
  var me = Session.getEffectiveUser().getEmail().toLowerCase();
  var label = GmailApp.getUserLabelByName(THANKED_LABEL) || GmailApp.createLabel(THANKED_LABEL);
  var now = Date.now();
  GmailApp.search("subject:(Leo Sevin) -from:me -label:" + THANKED_LABEL.replace("/", "-") + " newer_than:1d", 0, 50).forEach(function (th) {
    var msgs = th.getMessages();
    var m = msgs[msgs.length - 1];
    var from = addresses_(m.getFrom())[0] || "";
    // You answered by hand already, or it is a machine: nothing to do.
    if (!from || from === me || listed_(p.NEVER_WRITE, from) || replyKind_(from, m.getSubject()) !== "reply") return;
    var age = (now - m.getDate().getTime()) / 60000;
    if (age < thanksDelay_(m.getId()) || age > 24 * 60) return;
    var kind = replyOutcome_(freshText_(m.getPlainBody())).kind;
    if (kind !== "vacancy" && kind !== "foreign") return;
    var text = THANKS_TEXT.concat([""], SIGNATURE);
    m.reply(text.join("\n"), { htmlBody: text.map(function (l) { return l ? "<p>" + l + "</p>" : ""; }).join("").replace("</p><p>Leo", "<br>Leo").replace("</p><p>Coordinator", "<br>Coordinator") });
    th.addLabel(label);
    logSheet_().appendRow([Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd"), from, "", "Re: " + m.getSubject(), "thanks", ""]);
  });
}

/** True when `email` is in a comma list of addresses and @domains (a script property such as NEVER_WRITE). */
function listed_(list, email) {
  var e = String(email || "").trim().toLowerCase();
  return !!e && String(list || "").toLowerCase().split(",").map(function (s) { return s.trim(); }).some(function (a) {
    return a && (a === e || (a.charAt(0) === "@" && e.slice(-a.length) === a));
  });
}

/** Minutes to wait before the thank-you: 5 to 10, fixed per message so each check agrees. */
function thanksDelay_(id) {
  var h = 0;
  String(id || "").split("").forEach(function (c) { h = (h * 31 + c.charCodeAt(0)) % 1000003; });
  return 5 + (h % 6);
}

function sendDaily() {
  // The thank-you check installs itself on the first hourly run after this code arrives.
  if (!ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === "thankDeclines"; })) {
    ScriptApp.newTrigger("thankDeclines").timeBased().everyMinutes(5).create();
  }
  var p = PropertiesService.getScriptProperties().getProperties();
  var dry = String(p.DRY_RUN || "true").toLowerCase() !== "false";
  var tz = Session.getScriptTimeZone();
  var today = Utilities.formatDate(new Date(), tz, "yyyy-MM-dd");
  var hour = Number(Utilities.formatDate(new Date(), tz, "H"));
  if (hour < FIRST_HOUR || hour > LAST_HOUR) return console.log("outside the sending hours");
  var last = hour === LAST_HOUR;
  var me = Session.getEffectiveUser().getEmail().toLowerCase();
  var lines = [];
  var errors = [];
  // Every answer of the last days into the Answers tab, during a pause too: what schools tell you is kept for good.
  try { logAnswers_(me, 3); } catch (err) { console.log("answers tab: " + err); }
  // A holiday pause is quiet: no summary every morning to say nothing happened.
  if (p.PAUSE_UNTIL && today < p.PAUSE_UNTIL) return console.log("paused until " + p.PAUSE_UNTIL);

  var sheet = logSheet_();
  // While drafting, a drafted address counts as done too, or every morning would draft it again.
  var done = loggedEmails_(sheet, dry);
  // A letter that bounced never reached the school: the school counts as not written, and another address is tried.
  var bounced = bouncedAddresses_();
  Object.keys(bounced).forEach(function (a) { delete done[a]; });
  var room = dailyCap_(p, p.FIRST_SEND_DATE || today, today) - countToday_(sheet, today, dry);
  if (!dry) room = Math.min(room, MailApp.getRemainingDailyQuota() - 2); // two kept for the summary
  var edits = readEdits_(p);
  var no = notInterested_(marksOrNone_(p));
  var queue = readQueue_(p).concat(ownLetters_(readQueue_(p, "toWrite"), edits)).filter(wanted_(p, no));
  var t = targets_(p);
  // Every letter that may go, top school first within each destination; today's number is taken from the top.
  var candidates = pickLetters_(applyEdits_(queue, edits, tickOnly_(p)), done, t, 1e6);
  // This hour's share of what is left today: the rest goes in the runs still to come.
  var budget = Math.max(0, Math.ceil(room / (LAST_HOUR - hour + 1)));

  var cv = null;
  try { cv = p.CV_FILE_ID ? DriveApp.getFileById(p.CV_FILE_ID).getBlob() : null; } catch (err) { cv = null; }
  if (!cv && !dry) return last ? summary_(p, dry, "nothing sent: CV_FILE_ID is missing or the file cannot be opened", [], []) : null;

  // Follow-ups first, inside the same daily number: one each, 10 to 14 days on, when nobody answered.
  if (!dry) {
    followUpsDue_(normalRows_(sheet, tz), today, bounced).slice(0, budget).forEach(function (f) {
      if (listed_(p.NEVER_WRITE, f.email) || listed_(p.NO_FOLLOW_UP, f.email) || no[f.email] || answered_(f.email, me)) return;
      sheet.appendRow([today, f.email, f.school, "Re: " + f.subject, "followup", ""]);
      var row = sheet.getLastRow();
      try {
        GmailApp.sendEmail(f.email, "Re: " + f.subject, followUpText_(f, false), { htmlBody: followUpText_(f, true), attachments: [cv] });
        budget--;
      } catch (err) {
        sheet.getRange(row, 5, 1, 2).setValues([["error", String(err).slice(0, 200)]]);
        errors.push(f.email + " (follow-up): " + err);
      }
    });
  }

  // A school that asked for the application at another of its addresses gets it there, every hour, outside the daily number.
  if (!dry) forwardRedirects_(me, cv, sheet, today, p);

  var label = GmailApp.getUserLabelByName(dry ? DRAFT_LABEL : APPLIED_LABEL) || GmailApp.createLabel(dry ? DRAFT_LABEL : APPLIED_LABEL);
  var left = {};
  candidates.forEach(function (l) { var c = String(l.country || "").toLowerCase(); left[c] = (left[c] || 0) + 1; });
  for (var i = 0; i < candidates.length && lines.length + errors.length < budget; i++) {
    var l = candidates[i];
    var email = l.to.toLowerCase();
    left[String(l.country || "").toLowerCase()]--;
    // This address, or any other the school publishes, written to in the last RESEND_DAYS: skipped, and the next one takes its place.
    // A bounced send does not count, so its address is passed over here and a working one is used.
    var addrs = [email].concat(l.also || []).filter(function (a) { return !bounced[String(a).toLowerCase()]; });
    var earlier = addrs.length && GmailApp.search("in:sent newer_than:" + RESEND_DAYS + "d to:(" + searchTerms_(addrs).join(" OR ") + ")", 0, 1).length;
    if (earlier) {
      sheet.appendRow([today, email, l.school || "", l.subject, "sent", "already in Gmail Sent (you wrote to this school in the last 60 days), skipped"]);
      continue;
    }
    // The school has written to you at any time (an answer, an invitation, a form): you are in a process with it, so no cold letter.
    if (addrs.length && inProcess_(addrs, me)) {
      sheet.appendRow([today, email, l.school || "", l.subject, "sent", "this school has written to you before (recruitment process), skipped"]);
      continue;
    }
    var to = nextAddress_(email, l.also, bounced);
    if (!to) {
      sheet.appendRow([today, email, l.school || "", l.subject, "skipped", "every address of this school bounced; waiting for a new one"]);
      continue;
    }
    email = to;
    // Logged first: a send that fails half-way must not be tried again tomorrow.
    sheet.appendRow([today, email, l.school || "", l.subject, dry ? "draft" : "sent", ""]);
    var row = sheet.getLastRow();
    try {
      var draft = GmailApp.createDraft(to, l.subject, l.bodyText || "", { htmlBody: l.bodyHtml, attachments: cv ? [cv] : [] });
      var msg = dry ? draft.getMessage() : draft.send();
      msg.getThread().addLabel(label);
      lines.push((l.school || email) + (l.country ? " (" + l.country + ")" : ""));
    } catch (err) {
      sheet.getRange(row, 5, 1, 2).setValues([["error", String(err).slice(0, 200)]]);
      errors.push(email + ": " + err);
    }
  }

  if (!dry && lines.length && !p.FIRST_SEND_DATE) PropertiesService.getScriptProperties().setProperty("FIRST_SEND_DATE", today);
  if (!last) return console.log(lines.length + " sent this hour");

  // The day's summary, once, with the last run: answers first, then the whole morning's sends.
  var day = normalRows_(sheet, tz).filter(function (r) { return r[0] === today; });
  var answers = newReplies_(me);
  // Invitations still waiting for you; one that came in today is already at the top of the answers.
  var waiting = [];
  try {
    var shown = {};
    answers.forEach(function (a) { shown[a.thread] = true; });
    waiting = waitingInvites_(me, p).filter(function (w) { return !shown[w.thread]; });
  } catch (err) { console.log("waiting invitations not read: " + err); }
  var notes = finished_(p, t, left, readQueue_(p, "toWrite"), done);
  var nf = day.filter(function (r) { return r[4] === "followup" && !r[5]; }).length;
  day.filter(function (r) { return r[4] === "forward"; }).forEach(function (r) { notes.push("Sent again to " + r[1] + " (" + r[3] + "), " + r[5] + "."); });
  if (nf) notes.push(nf + " follow-up" + (nf > 1 ? "s" : "") + " sent to schools that had not answered after " + FOLLOW_UP_FROM_DAYS + " days.");
  var nb = Object.keys(bounced).length;
  if (nb) notes.push(nb + " address" + (nb > 1 ? "es" : "") + " bounced in the last " + RESEND_DAYS + " days: those schools count as not written, and get the letter at another address once one is found.");
  // The log has no country; the queue does, for every letter that went this morning.
  var countryOf = {};
  queue.forEach(function (l) { countryOf[String(l.to).toLowerCase()] = l.country || ""; });
  var sentToday = day.filter(function (r) { return r[4] === (dry ? "draft" : "sent") && !r[5]; }).map(function (r) { return { school: r[2] || r[1], country: countryOf[r[1]] || "" }; });
  var errorsToday = day.filter(function (r) { return r[4] === "error"; }).map(function (r) { return r[1] + ": " + r[5]; });
  return summary_(p, dry, null, sentToday, errorsToday, { answers: answers, notes: notes, waiting: waiting });
}

/** One line per destination you picked that has no ready letter left, saying what happens next. */
function finished_(p, t, left, toWrite, done) {
  var names = String(p.TARGET_COUNTRIES || "").split(",").map(function (s) { return s.trim(); }).filter(String);
  return names.filter(function (n) { return !(left[n.toLowerCase()] > 0); }).map(function (n) {
    var waiting = pickLetters_(pickable_(toWrite), done, { countries: [n.toLowerCase()], cities: t.cities, onlyTargets: true }, 1e6).length;
    return n + ": every ready letter has gone" + (waiting ? " (" + waiting + " more wait for a line about the school)" : "") +
      ". Pick your next destination in the Sender tab" + (t.onlyTargets ? "; until then nothing more is sent." : "; meanwhile the sender goes on with your other countries, top school first.");
  });
}

/**
 * Your Gmail's own record of the applications, sent and received: every
 * thread whose subject carries "Leo Sevin" and "Application", whoever sent it
 * and from wherever (by hand, by this script, before any of it existed).
 * Each answer is tied to the addresses you wrote to in that thread, and
 * sorted into a reply, an automatic reply or a bounce.
 */
function history_() {
  var me = Session.getEffectiveUser().getEmail().toLowerCase();
  var tz = Session.getScriptTimeZone();
  var sent = [];
  var received = [];
  for (var start = 0; start < 3000; start += 100) {
    var threads = GmailApp.search(HISTORY_QUERY, start, 100);
    if (!threads.length) break;
    GmailApp.getMessagesForThreads(threads).forEach(function (msgs) {
      var mine = msgs.filter(function (m) { return addresses_(m.getFrom()).indexOf(me) >= 0; });
      var to = [];
      mine.forEach(function (m) {
        addresses_(m.getTo() + "," + m.getCc()).forEach(function (a) {
          if (a === me || to.indexOf(a) >= 0) return;
          to.push(a);
          sent.push({ email: a, date: Utilities.formatDate(m.getDate(), tz, "yyyy-MM-dd"), subject: m.getSubject() });
        });
      });
      msgs.forEach(function (m) {
        var from = addresses_(m.getFrom())[0];
        if (!from || from === me) return;
        received.push({ from: from, to: to, date: Utilities.formatDate(m.getDate(), tz, "yyyy-MM-dd"), subject: m.getSubject(), kind: replyKind_(from, m.getSubject()) });
      });
    });
  }
  return { sent: sent, received: received };
}

/** Addresses your applications bounced from in the last RESEND_DAYS, from Gmail's own "not delivered" notices. */
function bouncedAddresses_() {
  var me = Session.getEffectiveUser().getEmail().toLowerCase();
  var out = {};
  GmailApp.search("from:(mailer-daemon OR postmaster) newer_than:" + RESEND_DAYS + "d", 0, 300).forEach(function (th) {
    th.getMessages().forEach(function (m) {
      if (replyKind_(addresses_(m.getFrom())[0] || "", m.getSubject()) !== "bounce") return;
      // Only notices about an application. Gmail's own notice does not quote the letter, but it sits in the letter's thread.
      // A "delayed" notice is not a dead address: Gmail is still trying.
      if (/delay/i.test(m.getSubject()) || !/Leo Sevin/i.test(th.getFirstMessageSubject() + m.getPlainBody())) return;
      failedRecipients_(m.getHeader("X-Failed-Recipients"), m.getPlainBody()).forEach(function (a) { if (a !== me) out[a] = true; });
    });
  });
  return out;
}

/** The log's rows with their date as yyyy-MM-dd: [date, email, schools, subject, status, note]. */
function normalRows_(sheet, tz) {
  return sheet.getDataRange().getValues().slice(1).map(function (r) {
    return [r[0] instanceof Date ? Utilities.formatDate(r[0], tz, "yyyy-MM-dd") : String(r[0] || ""), String(r[1] || "").toLowerCase(), String(r[2] || ""), String(r[3] || ""), String(r[4] || ""), String(r[5] || "")];
  });
}

/** Whether a person at the school wrote back: in the letter's thread, or from that address. Automatic replies and bounces are not answers. */
function answered_(email, me) {
  var threads = GmailApp.search("in:sent to:" + email + " newer_than:30d", 0, 3).concat(GmailApp.search("from:" + email + " newer_than:30d", 0, 3));
  return threads.some(function (th) {
    return th.getMessages().some(function (m) {
      var from = addresses_(m.getFrom())[0] || "";
      return from !== me && replyKind_(from, m.getSubject()) === "reply";
    });
  });
}

/** Answers that came in over the last day to your applications, each thread labelled Jobs/Replied: {from, school, kind, link, thread}. */
function newReplies_(me) {
  var label = GmailApp.getUserLabelByName(REPLIED_LABEL) || GmailApp.createLabel(REPLIED_LABEL);
  var since = new Date(Date.now() - 86400000);
  var out = [];
  GmailApp.search("subject:(Leo Sevin) -from:me newer_than:2d", 0, 100).forEach(function (th) {
    var answer = th.getMessages().filter(function (m) {
      var from = addresses_(m.getFrom())[0] || "";
      return from !== me && m.getDate() >= since && replyKind_(from, m.getSubject()) === "reply";
    })[0];
    if (!answer) return;
    th.addLabel(label);
    var o = answerMeaning_(freshText_(answer.getPlainBody()));
    out.push({ from: addresses_(answer.getFrom())[0] || answer.getFrom(), school: schoolInSubject_(th.getFirstMessageSubject()), kind: o.kind, link: o.link, thread: th.getId() });
  });
  return out;
}

/** The school a letter's subject names: "Leo Sevin — Application: PE Teacher — Harrow Bangkok" -> "Harrow Bangkok". */
function schoolInSubject_(subject) {
  var parts = String(subject || "").split(/\s+—\s+/);
  return parts.length > 2 ? parts[parts.length - 1].trim() : "";
}

/**
 * What an answer means, for the Answers tab, the summary and the Sender tab: one of replyOutcome_'s kinds
 * (foreign, vacancy, portal), else "interview" when they ask to talk, else "reply". replyOutcome_ itself is
 * unchanged, so what the scraper and the thank-you do with an answer stays as it was.
 */
function answerMeaning_(text) {
  var o = replyOutcome_(text);
  if (o.kind) return o;
  var t = String(text || "").replace(/\s+/g, " ");
  var invite = /\binterview(?!ed\b)|\b(?:schedule|arrange|set up|book|have|organi[sz]e) (?:a |an )?(?:short |quick |brief |first )?(?:call|meeting|chat|conversation|video call|zoom|teams call)|available (?:for|to have) (?:a |an )?(?:short |quick )?(?:call|chat|meeting|conversation)|(?:zoom|teams|google meet) (?:call|meeting|link)|\bshortlisted\b/i;
  // "Only shortlisted candidates will be contacted for an interview" is a receipt, not an invitation; so are a
  // cancelled slot and "we cannot arrange an interview" (seen in the Answers tab, 2026-12-22).
  var later = /only shortlisted|if (?:you are |you're )?shortlisted|(?:shortlisted|successful|selected) (?:candidates|applicants) (?:will|would)|should you be shortlisted|selected for (?:an )?interview will|(?:will|be) (?:back )?(?:in touch|contact you) (?:if|should|when)|be back in touch if|\bcancel+ed this (?:appointment|event)|not sure we can arrange|unable to offer (?:you )?(?:an )?interview|due to the (?:high |large |great )?(?:volume|number) of (?:applications|applicants|emails)/i;
  if (invite.test(t) && !later.test(t)) return { kind: "interview", link: "" };
  return { kind: "reply", link: "" };
}

/** An invitation that waits for you: it asks your availability, a time, a confirmation, or a question. */
function asksYou_(text) {
  // "Let us know if you have any questions" asks nothing of you.
  var t = String(text || "").replace(/\s+/g, " ")
    .replace(/(?:please )?(?:let (?:me|us) know|do not hesitate to contact us|feel free to contact us) if you have any (?:further |other )?questions\??|(?:if|should) you have any (?:further |other )?questions[^.?!]*[.?!]?/gi, "");
  return /availab|invit(?:e|ing) you|(?:schedule|arrange|book|set up|fix|select|choose|pick|confirm|propose|suggest|share|send) (?:a |an |the |some |your |other |alternative |new |another )*(?:time|slot|date|day|call|meeting|interview)|(?:please|kindly|could you|can you|would you) (?:\w+ ){0,2}(?:confirm|reply|respond|advise)|(?:works|suits|convenient) for you|what time|which (?:time|day|date|slot)|calendly|\?/i.test(t);
}

/** Per thread, its last "interview" answer of the last WAIT_DAYS days, oldest first; never one from a NEVER_WRITE address. rows: the Answers tab. */
function waitingRows_(rows, today, p) {
  var latest = {};
  rows.forEach(function (r) {
    var days = Math.round((Date.parse(today) - Date.parse(r[0])) / 86400000);
    if (r[4] !== "interview" || !r[8] || !(days >= 0 && days <= WAIT_DAYS) || listed_(p.NEVER_WRITE, r[1])) return;
    if (!latest[r[8]] || latest[r[8]][0] <= r[0]) latest[r[8]] = r;
  });
  return Object.keys(latest).map(function (k) { return latest[k]; }).sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0; });
}

/**
 * Invitations to talk you have not answered, for the summary and the desktop cat: [{school, from, date, days, thread, link}].
 * The invitation is still their last word in the thread, it asks you something, and you wrote nothing to that
 * school since, in that thread or in a new one.
 */
function waitingInvites_(me, p) {
  var tz = Session.getScriptTimeZone();
  var today = Utilities.formatDate(new Date(), tz, "yyyy-MM-dd");
  var out = [];
  waitingRows_(answerRows_(), today, p).forEach(function (r) {
    var th = null;
    try { th = GmailApp.getThreadById(r[8]); } catch (err) { th = null; }
    if (!th) return;
    var msgs = th.getMessages();
    var theirs = msgs.filter(function (m) { return (addresses_(m.getFrom())[0] || "") !== me; }).pop();
    if (!theirs || theirs.getId() !== r[7]) return;
    // Read again with today's rules: a label stored before they changed may be wrong.
    var words = freshText_(theirs.getPlainBody());
    if (answerMeaning_(words).kind !== "interview" || !asksYou_(words)) return;
    var since = theirs.getDate();
    var mine = function (m) { return (addresses_(m.getFrom())[0] || "") === me && m.getDate() > since; };
    if (msgs.some(mine)) return;
    var after = Utilities.formatDate(new Date(since.getTime() - 86400000), "UTC", "yyyy/MM/dd");
    var wrote = GmailApp.search("in:sent after:" + after + " to:(" + searchTerms_([r[1]]).join(" OR ") + ")", 0, 10);
    if (wrote.some(function (t) { return t.getMessages().some(mine); })) return;
    out.push({ school: r[3] || r[1], from: r[1], date: r[0], days: Math.round((Date.parse(today) - Date.parse(r[0])) / 86400000),
      thread: r[8], link: "https://mail.google.com/mail/u/0/#all/" + r[8] });
  });
  return out;
}

/** An answer without the quoted letter under it: what the school wrote itself. */
function freshText_(body) {
  var t = String(body || "");
  var cut = t.search(/\n\s*(?:On .{5,200} wrote:|-{2,}\s*Original Message|From:\s.+\n\s*(?:Sent|Date):)/i);
  if (cut > 0) t = t.slice(0, cut);
  return t.split("\n").filter(function (l) { return !/^\s*>/.test(l); }).join("\n");
}

/**
 * What a school's answer means for the next letters (Leo, 2026-12-15): {kind, link}.
 * "foreign": it will not hire foreign teachers. "vacancy": nothing open now. "portal": it takes applications on
 * its own form or portal, not by email (link: the first web address in the answer). "" : anything else.
 */
function replyOutcome_(body) {
  var t = String(body || "").replace(/\s+/g, " ");
  var foreign = /(?:not|n't|unable|cannot|can't)[^.]{0,60}(?:hire|employ|sponsor|recruit|accept)[^.]{0,40}(?:foreign|overseas|non-(?:local|resident)|expat)|(?:local|resident) (?:candidates|teachers|staff|applicants) only|only (?:hire|recruit|accept|consider) (?:local|resident)/i;
  var vacancy = /\bno (?:current |available |suitable |open )?(?:PE |P\.E\. |physical education |sports? |teach(?:er|ing) |coach(?:ing)? )*(?:vacanc|position|opening|post)|not (?:currently )?(?:hiring|recruiting)|(?:do(?:es)? not|don't|doesn't|have no) (?:currently )?have (?:any )?(?:PE |P\.E\. |physical education |sports? |teach(?:er|ing) |coach(?:ing)? )*(?:vacanc|position|opening|post)|aucun poste|pas de postes?\b|n'avons pas de poste|fully staffed|already (?:been )?(?:recruited|appointed|filled|hired|found|selected)|(?:position|post|role|vacancy|vacancies) (?:has|have) (?:already )?been filled|not (?:been )?(?:shortlisted|selected|successful)|unsuccessful|(?:decided|chosen|chose) to (?:proceed|move forward|continue|go ahead) with (?:an)?other|regret to inform|(?:cannot|can't|unable to) offer you|keep your (?:cv|details|resume|application|profile) (?:on file|for future)/i;
  var portal = /(?:do not|don't|cannot|can't|unable to) (?:accept|consider|review|process)[^.]{0,40}(?:email|e-mail)|not accept[^.]{0,30}(?:email|e-mail)|(?:please|kindly|we (?:encourage|invite|ask) you to)[^.]{0,40}(?:apply|complete|submit|fill)[^.]{0,80}(?:online|portal|form|website|link|careers)|(?:application|recruitment) (?:form|portal|system)|apply (?:online|through|via|on)/i;
  if (foreign.test(t)) return { kind: "foreign", link: "" };
  if (vacancy.test(t)) return { kind: "vacancy", link: "" };
  if (portal.test(t)) {
    return { kind: "portal", link: formLink_(t) };
  }
  return { kind: "", link: "" };
}

/** The first web address in an answer that is a page to apply on: not a signature image, a mail banner or a tracker; Google's redirect unwrapped. */
function formLink_(t) {
  var all = String(t || "").match(/https?:\/\/[^\s<>")\]]+/gi) || [];
  for (var i = 0; i < all.length; i++) {
    var u = all[i].replace(/[.,;]+$/, "");
    var g = /^https?:\/\/(?:www\.)?google\.[a-z.]+\/url\?(?:[^#]*&)?q=([^&]+)/i.exec(u);
    if (g) u = decodeURIComponent(g[1]);
    if (/googleusercontent\.com|aka\.ms\/|\.(?:png|jpe?g|gif)(?:$|\?)|safelinks\.protection|unsubscribe|facebook\.com|instagram\.com|linkedin\.com|twitter\.com|x\.com\//i.test(u)) continue;
    return u;
  }
  return "";
}

/** The organisation part of a domain: "hr.taylors.edu.my" -> "taylors.edu.my", "mail.school.org" -> "school.org". */
function baseDomain_(d) {
  var p = String(d || "").toLowerCase().split(".");
  var n = p.length > 2 && p[p.length - 1].length === 2 && /^(?:edu|ac|com|co|org|net|gov|sch|or|ne|go)$/.test(p[p.length - 2]) ? 3 : 2;
  return p.slice(-n).join(".");
}

/**
 * The address a school's answer asks you to send the application to (Leo, 2026-12-21: Taylor's answered "submit
 * your resume ... via taylent@taylors.edu.my"), or "". Only an address on the school's own domain, next to a word
 * like "submit", "send", "via", and never one already in the thread (known).
 */
function redirectAddress_(text, known) {
  var t = String(text || "").replace(/\s+/g, " ");
  var seen = (known || []).map(function (a) { return String(a).toLowerCase(); });
  var domains = seen.map(function (a) { return baseDomain_(a.split("@")[1]); });
  var re = /(?:submit|send|sent|forward|direct|email|e-mail|write|apply|contact|via|to)\b[^.@]{0,80}?([A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/gi;
  var m;
  while ((m = re.exec(t))) {
    var a = m[1].toLowerCase();
    if (seen.indexOf(a) < 0 && domains.indexOf(baseDomain_(a.split("@")[1])) >= 0) return a;
  }
  return "";
}

/**
 * Answers of the last 2 days that ask for the application at another address of the school: the original letter
 * goes there again, with today's CV, once (not if that address had anything from you in RESEND_DAYS).
 * Each is logged with status "forward". Returns one summary line per forward.
 */
function forwardRedirects_(me, cv, sheet, today, p) {
  var out = [];
  GmailApp.search("subject:(Leo Sevin) -from:me newer_than:2d", 0, 100).forEach(function (th) {
    var msgs = th.getMessages();
    var letter = msgs.filter(function (m) { return (addresses_(m.getFrom())[0] || "") === me; })[0];
    var answer = msgs.filter(function (m) { var f = addresses_(m.getFrom())[0] || ""; return f !== me && replyKind_(f, m.getSubject()) === "reply"; }).pop();
    if (!letter || !answer) return;
    var fresh = freshText_(answer.getPlainBody());
    var kind = replyOutcome_(fresh).kind;
    if (kind === "vacancy" || kind === "foreign") return;
    var known = addresses_(letter.getTo() + "," + letter.getCc() + "," + answer.getFrom() + "," + answer.getTo() + "," + answer.getCc()).filter(function (a) { return a !== me; });
    var to = redirectAddress_(fresh, known);
    if (!to || listed_(p.NEVER_WRITE, to) || GmailApp.search("in:sent to:" + to + " newer_than:" + RESEND_DAYS + "d", 0, 1).length) return;
    var from = addresses_(answer.getFrom())[0];
    var intro = "As advised by " + from + ", I am sending my application to this address. My letter is below and my CV is attached.";
    sheet.appendRow([today, to, "", letter.getSubject(), "forward", "asked by " + from]);
    try {
      GmailApp.sendEmail(to, letter.getSubject(), intro + "\n\n" + letter.getPlainBody(), {
        htmlBody: "<p>" + intro + "</p><hr>" + letter.getBody(), attachments: [cv]
      });
      out.push(letter.getSubject() + ": sent again to " + to + ", as " + from + " asked.");
    } catch (err) {
      sheet.getRange(sheet.getLastRow(), 5, 1, 2).setValues([["error", String(err).slice(0, 200)]]);
    }
  });
  return out;
}

/** What each answering school said, for the scraper: [{email: the address written to, kind, link, date}], last 60 days. */
function outcomes_() {
  var me = Session.getEffectiveUser().getEmail().toLowerCase();
  var out = [];
  GmailApp.search("subject:(Leo Sevin) -from:me newer_than:60d", 0, 100).forEach(function (th) {
    var msgs = th.getMessages();
    var mine = msgs.filter(function (m) { return (addresses_(m.getFrom())[0] || "") === me; })[0];
    var to = mine ? addresses_(mine.getTo())[0] : "";
    var answer = msgs.filter(function (m) { var f = addresses_(m.getFrom())[0] || ""; return f !== me && replyKind_(f, m.getSubject()) === "reply"; }).pop();
    if (!to || !answer) return;
    var o = replyOutcome_(freshText_(answer.getPlainBody()));
    if (o.kind) out.push({ email: to, kind: o.kind, link: o.link, date: Utilities.formatDate(answer.getDate(), "UTC", "yyyy-MM-dd") });
  });
  return out;
}

/** Gmail search terms for a school's addresses: the address itself for a free mailbox, the whole domain for a school's own. */
function searchTerms_(addresses) {
  var free = /^(?:gmail|googlemail|hotmail|outlook|live|yahoo|ymail|icloud|me|qq|163|126|foxmail|sina|proton|protonmail|aol|msn)\./i;
  var terms = addresses.map(function (a) {
    a = String(a).toLowerCase();
    var d = a.split("@")[1] || "";
    return !d || free.test(d) ? a : "@" + d;
  });
  return terms.filter(function (x, i) { return x && terms.indexOf(x) === i; });
}

/** Whether a person at the school has ever written to you (not a bounce, a receipt or an automatic reply). */
function inProcess_(addresses, me) {
  var terms = searchTerms_(addresses);
  return GmailApp.search("from:(" + terms.join(" OR ") + ") -from:me", 0, 5).some(function (th) {
    return th.getMessages().some(function (m) {
      var from = addresses_(m.getFrom())[0] || "";
      return from && from !== me && terms.some(function (x) { return x.charAt(0) === "@" ? from.slice(-x.length) === x : from === x; }) && replyKind_(from, m.getSubject()) === "reply";
    });
  });
}

// --- pure helpers (tested in test/gmail-sender.test.ts) ---------------------

/** The stored marks with the site's changes: `set` adds or replaces, `drop` removes (an undo). Only known kinds and shapes are kept. */
function applyMarks_(stored, set, drop) {
  var out = {};
  MARK_KINDS.forEach(function (k) {
    var c = {};
    var old = (stored && stored[k]) || {};
    Object.keys(old).forEach(function (x) { c[x] = old[x]; });
    var add = (set && set[k]) || {};
    Object.keys(add).forEach(function (x) { if (goodMark_(k, x, add[x])) c[x] = add[x]; });
    var gone = drop && drop[k];
    if (Array.isArray(gone)) gone.forEach(function (x) { delete c[String(x)]; });
    out[k] = c;
  });
  return out;
}

/**
 * One mark as the site stores it (a date for a role, {s, at} for an address, 1 for a tick): a short key and a
 * small plain value. Loose on purpose: the page keeps what the server keeps, so a refused mark would be lost.
 */
function goodMark_(kind, key, v) {
  if (typeof key !== "string" || !key || key.length > 300 || v === null || v === undefined || Array.isArray(v)) return false;
  var t = typeof v;
  return (t === "string" || t === "number" || t === "boolean" || t === "object") && JSON.stringify(v).length <= 200;
}

/** The addresses you marked not interested on the site (Email tab or Sender tab), lower case. */
function notInterested_(marks) {
  var out = {};
  var em = (marks && marks["email-marks"]) || {};
  Object.keys(em).forEach(function (a) { if (em[a] && em[a].s === "skipped") out[a.toLowerCase()] = true; });
  return out;
}

/** Whether a letter may go: none to your own school (NEVER_WRITE), none to an address you marked not interested (`no`). */
function wanted_(p, no) {
  var stop = function (a) { a = String(a || "").toLowerCase(); return listed_(p.NEVER_WRITE, a) || !!no[a]; };
  return function (l) { return !!l && !stop(l.to) && !(l.also || []).some(stop); };
}

/** A real letter in the log: status sent with no note, or one brought in from the sent log on your PC. */
function realLetter_(r) { return r[4] === "sent" && (!r[5] || /^from the sent log/.test(r[5])); }

/** Totals from the log rows and the Answers rows; `since` (yyyy-MM-dd) starts the last 7 days. */
function tally_(rows, answers, since) {
  var t = { letters: 0, lettersWeek: 0, answers: answers.length, answersWeek: 0, kinds: {} };
  rows.forEach(function (r) {
    if (!realLetter_(r)) return;
    t.letters++;
    if (r[0] >= since) t.lettersWeek++;
  });
  answers.forEach(function (a) {
    t.kinds[a[4]] = (t.kinds[a[4]] || 0) + 1;
    if (a[0] >= since) t.answersWeek++;
  });
  return t;
}

/** The totals in one line: "1,920 letters · 140 answers (12 want to talk, …) · last 7 days: 300 letters, 25 answers". */
function totalsLine_(t) {
  var n = function (x) { return String(x).replace(/\B(?=(\d{3})+(?!\d))/g, ","); };
  var WORDS = [["interview", "want to talk"], ["portal", "use a form"], ["vacancy", "no PE post"], ["foreign", "no foreign teachers"], ["reply", "other"]];
  var pl = function (x, w) { return n(x) + " " + w + (x === 1 ? "" : "s"); };
  var parts = WORDS.filter(function (w) { return t.kinds[w[0]]; }).map(function (w) { return n(t.kinds[w[0]]) + " " + w[1]; });
  return pl(t.letters, "letter") + " · " + pl(t.answers, "answer") + (parts.length ? " (" + parts.join(", ") + ")" : "") +
    " · last 7 days: " + pl(t.lettersWeek, "letter") + ", " + pl(t.answersWeek, "answer");
}

/**
 * What passed between you and each school, by address and by school domain (one school, any of its inboxes):
 * {key: [{d: date, t: text}]}, from the log rows and the Answers rows. historyFor_ reads it.
 */
function pastIndex_(rows, answers) {
  var idx = {};
  var add = function (a, e) {
    var keys = searchTerms_([a]).concat([String(a).toLowerCase()]);
    keys.filter(function (k, i) { return k && keys.indexOf(k) === i; }).forEach(function (k) { (idx[k] = idx[k] || []).push(e); });
  };
  var WHAT = { sent: "letter", followup: "follow-up", forward: "sent again", thanks: "thank-you" };
  rows.forEach(function (r) {
    if (!WHAT[r[4]] || (r[4] === "sent" && !realLetter_(r))) return;
    add(r[1], { d: r[0], t: WHAT[r[4]] + " to " + r[1] });
  });
  answers.forEach(function (a) {
    var e = { d: a[0], t: "answer from " + a[1] + ": " + (MEANS[a[4]] || a[4]) };
    add(a[1], e);
    if (a[2]) add(a[2], e);
  });
  return idx;
}

/** A school's file: the last 6 things that passed between you, oldest first, for any of its addresses. */
function historyFor_(idx, addrs) {
  var seen = {};
  var out = [];
  var keys = searchTerms_(addrs).concat(addrs.map(function (a) { return String(a).toLowerCase(); }));
  keys.forEach(function (k) {
    (idx[k] || []).forEach(function (e) {
      if (seen[e.d + e.t]) return;
      seen[e.d + e.t] = true;
      out.push(e);
    });
  });
  out.sort(function (a, b) { return a.d < b.d ? -1 : a.d > b.d ? 1 : 0; });
  return out.slice(-6).map(function (e) { return e.d + " · " + e.t; });
}

/**
 * The daily summary, plain and HTML: what needs you first (answers, invitations on top), the notes, what went out
 * today by country, the totals so far, then any error. sent: [{school, country}]; answers: newReplies_'s objects.
 */
function summaryMail_(dry, note, sent, errors, answers, notes, totals, waiting) {
  var esc = function (s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); };
  var head = note || (dry ? sent.length + " drafts made. Practice mode: nothing was sent (Gmail label " + DRAFT_LABEL + ")."
    : sent.length + " letters sent (Gmail label " + APPLIED_LABEL + ").");
  var ORDER = ["interview", "portal", "reply", "vacancy", "foreign"];
  var rank = function (k) { var i = ORDER.indexOf(k); return i < 0 ? ORDER.length : i; };
  var ans = answers.slice().sort(function (a, b) { return rank(a.kind) - rank(b.kind); });
  var said = function (a) { return (a.school || a.from) + (a.school ? " (" + a.from + ")" : "") + ": " + (MEANS[a.kind] || "wrote back"); };
  var by = {};
  var countries = [];
  sent.forEach(function (s) {
    var c = s.country || "Other";
    if (!by[c]) { by[c] = []; countries.push(c); }
    by[c].push(s.school);
  });
  countries.sort(function (a, b) { return by[b].length - by[a].length || (a < b ? -1 : 1); });

  var text = [head, ""];
  var html = ['<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222">', "<p><b>" + esc(head) + "</b></p>"];
  if (ans.length) {
    text.push("ANSWERS, read these first (Gmail label " + REPLIED_LABEL + "):");
    html.push('<h3 style="margin:18px 0 6px">Answers, read these first</h3><ul style="margin:0;padding-left:20px">');
    ans.forEach(function (a) {
      text.push("- " + said(a) + (a.link ? " — form: " + a.link : ""));
      html.push("<li>" + (a.kind === "interview" ? "<b>" + esc(said(a)) + "</b>" : esc(said(a))) +
        (a.link ? ' · <a href="' + esc(a.link) + '">their form</a>' : "") +
        (a.thread ? ' · <a href="https://mail.google.com/mail/u/0/#all/' + esc(a.thread) + '">open</a>' : "") + "</li>");
    });
    text.push("A school that said no gets no follow-up, and the scraper leaves it alone (6 months for no post, a year for a form or no foreigners).", "");
    html.push('</ul><p style="color:#666;font-size:12.5px;margin:6px 0 0">A school that said no gets no follow-up, and the scraper leaves it alone (6 months for no post, a year for a form or no foreigners).</p>');
  }
  var wait = waiting || [];
  if (wait.length) {
    var ago = function (d) { return d === 0 ? "today" : d === 1 ? "yesterday" : d + " days ago"; };
    var asked = function (w) { return (w.school || w.from) + (w.school && w.school !== w.from ? " (" + w.from + ")" : "") + ": asked to talk " + ago(w.days) + ", no answer from you yet"; };
    text.push("WAITING FOR YOUR ANSWER:");
    html.push('<h3 style="margin:18px 0 6px">Waiting for your answer</h3><ul style="margin:0;padding-left:20px">');
    wait.forEach(function (w) {
      text.push("- " + asked(w) + " — " + w.link);
      html.push("<li><b>" + esc(asked(w)) + '</b> · <a href="' + esc(w.link) + '">open</a></li>');
    });
    text.push("A school leaves this list once you write to it, or after " + WAIT_DAYS + " days.", "");
    html.push('</ul><p style="color:#666;font-size:12.5px;margin:6px 0 0">A school leaves this list once you write to it, or after ' + WAIT_DAYS + " days.</p>");
  }
  if (notes.length) {
    text = text.concat(notes, [""]);
    html.push('<h3 style="margin:18px 0 6px">Notes</h3>' + notes.map(function (n) { return "<p style=\"margin:4px 0\">" + esc(n) + "</p>"; }).join(""));
  }
  if (countries.length) {
    text.push(dry ? "DRAFTED TODAY" : "SENT TODAY");
    html.push('<h3 style="margin:18px 0 6px">' + (dry ? "Drafted today" : "Sent today") + "</h3>");
    countries.forEach(function (c) {
      text.push(c + " (" + by[c].length + "): " + by[c].join(", "));
      html.push('<p style="margin:4px 0"><b>' + esc(c) + "</b> (" + by[c].length + "): " + esc(by[c].join(", ")) + "</p>");
    });
    text.push("");
  }
  if (totals) {
    text.push("SO FAR: " + totals, "");
    html.push('<h3 style="margin:18px 0 6px">So far</h3><p style="margin:4px 0">' + esc(totals) + "</p>");
  }
  if (errors.length) {
    text = text.concat(["Errors (these addresses will not be tried again; send by hand if you want):"], errors);
    html.push('<h3 style="margin:18px 0 6px;color:#cf222e">Errors</h3><p style="margin:4px 0">These addresses will not be tried again; send by hand if you want.</p><ul style="margin:0;padding-left:20px">' +
      errors.map(function (e) { return "<li>" + esc(e) + "</li>"; }).join("") + "</ul>");
  }
  html.push("</div>");
  return { text: text.join("\n"), html: html.join("") };
}

/**
 * The letters due their one follow-up today: sent (not skipped) FOLLOW_UP_FROM_DAYS to FOLLOW_UP_TO_DAYS
 * days ago, never followed up, not bounced; oldest first. rows: [date, email, schools, subject, status, note].
 */
function followUpsDue_(rows, today, bounced) {
  var followed = {};
  rows.forEach(function (r) { if (r[4] === "followup") followed[r[1]] = true; });
  var due = {};
  rows.forEach(function (r) {
    if (r[4] !== "sent" || r[5] || followed[r[1]] || bounced[r[1]] || due[r[1]]) return;
    var days = Math.round((Date.parse(today) - Date.parse(r[0])) / 86400000);
    if (days >= FOLLOW_UP_FROM_DAYS && days <= FOLLOW_UP_TO_DAYS) due[r[1]] = { email: r[1], school: r[2], subject: r[3], date: r[0] };
  });
  return Object.keys(due).map(function (k) { return due[k]; }).sort(function (a, b) { return a.date < b.date ? -1 : 1; });
}

/** The follow-up: short, the post and the date of the letter, the CV again, the calendar link. */
function followUpText_(f, html) {
  var role = (/Application:\s*(.+?)\s+—\s+/.exec(f.subject) || [])[1] || "PE Teacher";
  var months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  var d = f.date.split("-");
  var when = Number(d[2]) + " " + months[Number(d[1]) - 1];
  var school = String(f.school || "").split(" / ")[0] || "your school";
  var paras = [
    "Dear Principal and the HR Team,",
    "I am following up on my application for the " + role + " position at " + school + ", sent on " + when + ". I remain very interested in joining your PE department, and I have attached my CV again for convenience.",
    html ? 'If a short call would help, you can choose a time in <a href="' + CALENDAR_URL + '">my calendar</a>.' : "If a short call would help, you can choose a time in my calendar: " + CALENDAR_URL,
    SIGNATURE.join(html ? "<br>" : "\n"),
  ];
  if (!html) return paras.join("\n\n");
  var esc = function (s) { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); };
  return '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222">' +
    paras.map(function (p, i) { return "<p>" + (i === 2 || i === 3 ? p : esc(p)) + "</p>"; }).join("") + "</div>";
}

/** Who a bounce notice says was not reached: its X-Failed-Recipients header, or failing that the notice's own words. */
function failedRecipients_(header, body) {
  var list = addresses_(header);
  if (list.length) return list;
  var said = String(body || "").match(/(?:wasn'?t delivered to|was not delivered to|couldn'?t be delivered to|could not be delivered to|delivery has failed to these recipients[^\n]*\n\s*|(?:Original|Final)-Recipient:\s*rfc822;\s*)\s*<?[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gi) || [];
  return addresses_(said.join(" ")).filter(function (a, i, all) { return !/^(?:mailer-daemon|postmaster)@/.test(a) && all.indexOf(a) === i; });
}

/** The school's first address that has not bounced: the letter's own, then the others it publishes. */
function nextAddress_(email, also, bounced) {
  return [email].concat(also || []).map(function (a) { return String(a).toLowerCase(); }).filter(function (a) { return !bounced[a]; })[0] || null;
}

/** Every address in a From/To/Cc header, lower case: "Ann <a@x.org>, b@y.org" -> ["a@x.org", "b@y.org"]. */
function addresses_(header) {
  return (String(header || "").match(/[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []).map(function (a) { return a.toLowerCase(); });
}

/** A bounce, an automatic reply, or a person answering. */
function replyKind_(from, subject) {
  if (/^(?:postmaster|mailer-daemon|mail-daemon)@/i.test(from) || /undeliverable|delivery (?:status|failure|has failed)|returned mail|could not be delivered/i.test(subject)) return "bounce";
  // A no-reply sender, or a receipt ("we have received your application"), is a machine, not an answer.
  if (/^(?:[^@]*[.+_-])?(?:no-?reply|do-?not-?reply|donotreply|mailer|notifications?)(?:[.+_-][^@]*)?@/i.test(from)) return "auto";
  if (/receipt of (?:your )?application|application (?:received|receipt)|(?:we have |we've )?received your (?:application|email|cv)|acknowledg(?:e)?ment|thank you for (?:your )?(?:application|applying|your interest)|thanks for applying/i.test(subject)) return "auto";
  if (/automatic reply|auto[- ]?reply|autoreply|out of (?:the )?office|自[动動](?:答复|回[复覆復]|應答|返信)|abwesenheit|réponse automatique|respuesta automática/i.test(subject)) return "auto";
  return "reply";
}

/** Letters allowed today: the ramp (start + step a week, up to max), or DAILY_CAP; never over HARD_STOP. */
function dailyCap_(p, firstSendDate, today) {
  var num = function (v, d) { var n = parseInt(v, 10); return isNaN(n) ? d : n; };
  var cap;
  if (p.DAILY_CAP) cap = num(p.DAILY_CAP, 20);
  else {
    var weeks = Math.max(0, Math.floor((Date.parse(today) - Date.parse(firstSendDate)) / (7 * 86400000)));
    cap = Math.min(num(p.DAILY_MAX, 80), num(p.DAILY_START, 20) + num(p.DAILY_STEP, 10) * (weeks || 0));
  }
  return Math.max(0, Math.min(cap, HARD_STOP));
}

/**
 * Which letters go today: complete ones only, never an address in `done` or
 * twice in one queue, the target countries and cities first in the order you
 * gave them (only them when onlyTargets), at most `room`.
 */
function pickLetters_(letters, done, t, room) {
  var rank = function (list, v) {
    var i = list.indexOf(String(v || "").trim().toLowerCase());
    return i < 0 ? list.length : i;
  };
  var seen = {};
  var keep = [];
  letters.forEach(function (l, i) {
    if (!l || !l.to || !l.subject || !l.bodyHtml) return;
    var email = String(l.to).toLowerCase();
    if (done[email] || seen[email]) return;
    // Written to before at another address of the same school.
    if ((l.also || []).some(function (a) { return done[String(a).toLowerCase()]; })) return;
    seen[email] = true;
    var c = rank(t.countries, l.country);
    var y = rank(t.cities, l.city);
    if (t.onlyTargets && ((t.countries.length && c === t.countries.length) || (t.cities.length && y === t.cities.length))) return;
    keep.push({ l: l, c: c, y: y, i: i, a: l.advert && (!t.countries.length || c < t.countries.length) ? 0 : 1 });
  });
  // A school with an open PE advert goes first (it is hiring now); then your countries in your order; inside one, your cities as a group first; then the queue's order, top school first.
  keep.sort(function (a, b) { return a.a - b.a || a.c - b.c || Number(a.y === t.cities.length) - Number(b.y === t.cities.length) || a.i - b.i; });
  return keep.slice(0, Math.max(0, room)).map(function (k) { return k.l; });
}

/** The settings the Sender tab may change, checked: {key: value, or null to clear}. Anything else lands in `bad`. */
function cleanSettings_(set, bad) {
  var out = {};
  Object.keys(set).forEach(function (k) {
    var v = String(set[k] == null ? "" : set[k]).trim();
    var names = v.split(",").map(function (s) { return s.trim(); }).filter(String).join(", ");
    // A script property holds 9 kB; a cut list would silently drop places, so a too-long one is refused.
    if ((k === "TARGET_COUNTRIES" || k === "TARGET_CITIES") && names.length <= 8000) out[k] = names || null;
    else if ((k === "ONLY_TARGETS" || k === "DRY_RUN" || k === "TICK_TO_SEND") && (v === "true" || v === "false")) out[k] = v;
    else if (k === "DAILY_CAP" && (v === "" || (/^\d+$/.test(v) && +v <= HARD_STOP))) out[k] = v || null;
    else if (k === "PAUSE_UNTIL" && (v === "" || /^\d{4}-\d{2}-\d{2}$/.test(v))) out[k] = v || null;
    else bad.push(k);
  });
  return out;
}

function tickOnly_(p) { return String(p.TICK_TO_SEND || "true").toLowerCase() !== "false"; }

/** Your ticks and edits applied: ticked letters only when tickOnly, your subject and text where you wrote one. */
function applyEdits_(letters, edits, tickOnly) {
  var out = [];
  letters.forEach(function (l) {
    var e = edits[String(l.to || "").toLowerCase()];
    if (tickOnly && !(e && e.ok)) return;
    if (!e || (!e.subject && !e.bodyText)) return out.push(l);
    var c = {};
    Object.keys(l).forEach(function (k) { c[k] = l[k]; });
    if (e.subject) c.subject = e.subject;
    if (e.bodyText) { c.bodyText = e.bodyText; c.bodyHtml = textToHtml_(e.bodyText); }
    out.push(c);
  });
  return out;
}

/**
 * The letters waiting for your line that you wrote: ticked, saved in your own words, and the
 * [YOUR LINE …] gap gone. Anything less stays unsent, whatever TICK_TO_SEND says.
 */
function ownLetters_(toWrite, edits) {
  var out = [];
  toWrite.forEach(function (l) {
    var e = edits[String(l.to || "").toLowerCase()];
    if (!e || !e.ok || !e.bodyText || e.bodyText.indexOf("[YOUR LINE") >= 0) return;
    var c = {};
    Object.keys(l).forEach(function (k) { c[k] = l[k]; });
    c.bodyText = e.bodyText;
    c.bodyHtml = textToHtml_(e.bodyText);
    if (e.subject) c.subject = e.subject;
    out.push(c);
  });
  return out;
}

/** One tick or edit from the tab, checked. An empty text clears yours and brings the generated one back. */
function editOne_(edits, body) {
  var to = String(body.to || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return { ok: false, error: "no address" };
  var e = edits[to] || {};
  if ("ok" in body) e.ok = body.ok === true;
  ["subject", "bodyText"].forEach(function (k) {
    if (!(k in body)) return;
    var v = body[k] == null ? "" : String(body[k]).trim();
    if (v) e[k] = v.slice(0, k === "subject" ? 200 : 12000); else delete e[k];
  });
  e.at = new Date().toISOString().slice(0, 10);
  if (!e.ok && !e.subject && !e.bodyText) delete edits[to]; else edits[to] = e;
  return { ok: true, to: to };
}

/** Your plain text as the mail's HTML: paragraphs on blank lines, links clickable, nothing else interpreted. */
function textToHtml_(text) {
  var esc = function (s) { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); };
  var paras = String(text).replace(/\r/g, "").split(/\n\s*\n/).map(function (para) {
    return "<p>" + esc(para.trim()).replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)]/g, function (u) { return '<a href="' + u + '">' + u + "</a>"; }).replace(/\n/g, "<br>") + "</p>";
  });
  return '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222">' + paras.join("") + "</div>";
}

function targets_(p) {
  var list = function (v) {
    return String(v || "").split(",").map(function (s) { return s.trim().toLowerCase(); }).filter(String);
  };
  return { countries: list(p.TARGET_COUNTRIES), cities: list(p.TARGET_CITIES), onlyTargets: String(p.ONLY_TARGETS || "true").toLowerCase() !== "false" };
}

/** What the Sender tab shows: the settings, today's count, and the letters waiting by country and city. */
function status_(bad) {
  var p = PropertiesService.getScriptProperties().getProperties();
  var today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd");
  var dry = String(p.DRY_RUN || "true").toLowerCase() !== "false";
  var sheet = logSheet_();
  var cap = dailyCap_(p, p.FIRST_SEND_DATE || today, today);
  var done = loggedEmails_(sheet, dry);
  var edits = readEdits_(p);
  var ok = wanted_(p, notInterested_(marksOrNone_(p)));
  var everywhere = { countries: [], cities: [], onlyTargets: false };
  var waiting = pickLetters_(readQueue_(p).filter(ok), done, everywhere, 1e6);
  var toWrite = pickLetters_(pickable_(readQueue_(p, "toWrite")).filter(ok), done, everywhere, 1e6);
  var places = {};
  var count = function (l, k) {
    var c = l.country || "Unknown";
    var y = l.city || "Unknown";
    var pl = places[c] = places[c] || { n: 0, w: 0, cities: {}, wcities: {} };
    pl[k]++;
    var by = k === "n" ? pl.cities : pl.wcities;
    by[y] = (by[y] || 0) + 1;
  };
  waiting.forEach(function (l) { count(l, "n"); });
  toWrite.forEach(function (l) { count(l, "w"); });
  // What can go: the ready letters and the ones you wrote yourself.
  var sendable = pickLetters_(readQueue_(p).concat(ownLetters_(readQueue_(p, "toWrite"), edits)).filter(ok), done, everywhere, 1e6);
  var settings = {};
  ["TARGET_COUNTRIES", "TARGET_CITIES", "ONLY_TARGETS", "DAILY_CAP", "PAUSE_UNTIL", "DRY_RUN", "TICK_TO_SEND"].forEach(function (k) { settings[k] = p[k] || ""; });
  var results = null;
  try { results = results_(sheet, Session.getScriptTimeZone(), today); } catch (err) { results = null; }
  return { ok: true, rejected: bad || [], settings: settings, dry: dry, cap: cap, today: countToday_(sheet, today, dry),
    waiting: waiting.length, toWrite: toWrite.length, next: pickLetters_(applyEdits_(sendable, edits, tickOnly_(p)), {}, targets_(p), cap).length,
    ticked: applyEdits_(sendable, edits, true).length, places: places, totals: results ? totalsLine_(results) : "" };
}

/**
 * The letters in your places, in the order they would go: ready ones and ones waiting for your line, with your tick
 * and edit, the school's file (memo: what the scraper learned over time; history: what passed between you), and
 * whether you marked it not interested (shown, so it can be undone; never sent).
 */
function lettersFor_() {
  var p = PropertiesService.getScriptProperties().getProperties();
  var dry = String(p.DRY_RUN || "true").toLowerCase() !== "false";
  var edits = readEdits_(p);
  var sheet = logSheet_();
  var no = notInterested_(marksOrNone_(p));
  var own = wanted_(p, {});
  var list = pickLetters_(readQueue_(p).concat(pickable_(readQueue_(p, "toWrite"))).filter(own), loggedEmails_(sheet, dry), targets_(p), 400);
  var past = pastIndex_(normalRows_(sheet, Session.getScriptTimeZone()), answerRows_());
  return { ok: true, letters: list.map(function (l) {
    var addrs = [l.to].concat(l.also || []);
    return { to: l.to, school: l.school || "", country: l.country || "", city: l.city || "", subject: l.subject, bodyText: l.bodyText || "",
      needsYou: !!l.needsYou, why: l.why || "", edit: edits[String(l.to).toLowerCase()] || null,
      memo: l.memo || "", history: historyFor_(past, addrs), no: addrs.some(function (a) { return !!no[String(a).toLowerCase()]; }) };
  }) };
}

/** Letters waiting for your line, shaped so pickLetters_ ranks them; the "-" body is never sent (ownLetters_ sends your text). */
function pickable_(toWrite) {
  return toWrite.map(function (l) {
    var c = {};
    Object.keys(l).forEach(function (k) { c[k] = l[k]; });
    c.bodyHtml = "-";
    c.needsYou = true;
    return c;
  });
}

// --- storage ------------------------------------------------------------------

function logSheet_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty("LOG_SHEET_ID");
  if (id) return SpreadsheetApp.openById(id).getSheets()[0];
  var ss = SpreadsheetApp.create(LOG_NAME);
  props.setProperty("LOG_SHEET_ID", ss.getId());
  var sheet = ss.getSheets()[0];
  sheet.appendRow(["Date", "Email", "Schools", "Subject", "Status", "Note"]);
  return sheet;
}

/** Every address already written to (status sent or error); drafts too when `withDrafts`. */
function loggedEmails_(sheet, withDrafts) {
  var out = {};
  var tz = Session.getScriptTimeZone();
  var since = Utilities.formatDate(new Date(Date.now() - RESEND_DAYS * 86400000), tz, "yyyy-MM-dd");
  sheet.getDataRange().getValues().slice(1).forEach(function (r) {
    // Written to more than RESEND_DAYS ago: a new letter may go. A row without a date counts as recent.
    var day = r[0] instanceof Date ? Utilities.formatDate(r[0], tz, "yyyy-MM-dd") : String(r[0] || "");
    if (day && day < since) return;
    var status = r[4];
    if (status === "sent" || status === "error" || (withDrafts && status === "draft")) out[String(r[1]).toLowerCase()] = true;
  });
  return out;
}

function countToday_(sheet, today, dry) {
  return sheet.getDataRange().getValues().slice(1).filter(function (r) {
    var day = r[0] instanceof Date ? Utilities.formatDate(r[0], Session.getScriptTimeZone(), "yyyy-MM-dd") : String(r[0]);
    return day === today && (r[4] === (dry ? "draft" : "sent") || (!dry && r[4] === "followup")) && !r[5];
  }).length;
}

function sentRows_(sheet) {
  return sheet.getDataRange().getValues().slice(1).filter(function (r) { return r[4] === "sent"; }).map(function (r) {
    var day = r[0] instanceof Date ? Utilities.formatDate(r[0], Session.getScriptTimeZone(), "yyyy-MM-dd") : String(r[0]);
    return { email: String(r[1]).toLowerCase(), date: day, schools: String(r[2] || "").split(" / ").filter(String) };
  });
}

function readEdits_(p) {
  if (!p.EDITS_FILE_ID) return {};
  return JSON.parse(DriveApp.getFileById(p.EDITS_FILE_ID).getBlob().getDataAsString() || "{}");
}

function writeEdits_(edits) {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty("EDITS_FILE_ID");
  if (id) DriveApp.getFileById(id).setContent(JSON.stringify(edits));
  else props.setProperty("EDITS_FILE_ID", DriveApp.createFile(EDITS_NAME, JSON.stringify(edits), MimeType.PLAIN_TEXT).getId());
}

function readMarks_(p) {
  if (!p.MARKS_FILE_ID) return {};
  return JSON.parse(DriveApp.getFileById(p.MARKS_FILE_ID).getBlob().getDataAsString() || "{}");
}

// For readers only: a marks file that cannot be read counts as no marks, as before marks existed. Never use it before a write.
function marksOrNone_(p) {
  try { return readMarks_(p); } catch (err) { console.log("marks unreadable: " + err); return {}; }
}

function writeMarks_(marks) {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty("MARKS_FILE_ID");
  if (id) DriveApp.getFileById(id).setContent(JSON.stringify(marks));
  else props.setProperty("MARKS_FILE_ID", DriveApp.createFile(MARKS_NAME, JSON.stringify(marks), MimeType.PLAIN_TEXT).getId());
}

/** The "Answers" tab of the log sheet, made on first use, after the log so the log stays the first tab (logSheet_ reads tab 1). */
function answersSheet_() {
  var ss = logSheet_().getParent();
  var sh = ss.getSheetByName(ANSWERS_TAB);
  if (sh) return sh;
  sh = ss.insertSheet(ANSWERS_TAB, ss.getSheets().length);
  sh.appendRow(["Date", "From", "Written to", "School", "Meaning", "Link", "Their words", "Message id", "Thread id"]);
  sh.setFrozenRows(1);
  return sh;
}

/** The Answers tab's rows, dates as yyyy-MM-dd: [date, from, writtenTo, school, meaning, link, words, messageId, threadId]. */
function answerRows_() {
  var sh = answersSheet_();
  if (sh.getLastRow() < 2) return [];
  var tz = Session.getScriptTimeZone();
  return sh.getRange(2, 1, sh.getLastRow() - 1, 9).getValues().map(function (r) {
    return [r[0] instanceof Date ? Utilities.formatDate(r[0], tz, "yyyy-MM-dd") : String(r[0] || "")].concat(r.slice(1).map(function (v) { return String(v || ""); }));
  });
}

/**
 * Every answer of the last `days` days to your applications, written once into the Answers tab (a message already
 * there is passed over). Returns how many were added. Called every morning run; logAllAnswers() runs it over two years.
 */
function logAnswers_(me, days) {
  // One at a time: the morning run and the cat's call could otherwise log the same answer twice.
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return 0;
  try { return logAnswersNow_(me, days); } finally { lock.releaseLock(); }
}

function logAnswersNow_(me, days) {
  var sh = answersSheet_();
  var seen = {};
  answerRows_().forEach(function (r) { seen[r[7]] = true; });
  var tz = Session.getScriptTimeZone();
  var schools = {};
  logSheet_().getDataRange().getValues().slice(1).forEach(function (r) { if (r[2]) schools[String(r[1]).toLowerCase()] = String(r[2]); });
  var rows = [], added = 0;
  for (var start = 0; start < 3000; start += 100) {
    var threads = GmailApp.search("subject:(Leo Sevin) -from:me newer_than:" + days + "d", start, 100);
    GmailApp.getMessagesForThreads(threads).forEach(function (msgs, i) {
      var mine = msgs.filter(function (m) { return (addresses_(m.getFrom())[0] || "") === me; })[0];
      var to = mine ? addresses_(mine.getTo())[0] || "" : "";
      msgs.forEach(function (m) {
        var from = addresses_(m.getFrom())[0] || "";
        if (!from || from === me || seen[m.getId()] || replyKind_(from, m.getSubject()) !== "reply") return;
        var words = freshText_(m.getPlainBody());
        var o = answerMeaning_(words);
        rows.push([Utilities.formatDate(m.getDate(), tz, "yyyy-MM-dd"), from, to, schools[to] || schools[from] || schoolInSubject_(m.getSubject()),
          o.kind, o.link, words.replace(/\s+/g, " ").trim().slice(0, 300), m.getId(), threads[i].getId()]);
        seen[m.getId()] = true;
      });
    });
    // Saved page by page: a run stopped at the 6-minute limit keeps what it read, and the next one goes on from there.
    if (rows.length) { sh.getRange(sh.getLastRow() + 1, 1, rows.length, 9).setValues(rows); added += rows.length; rows = []; }
    if (threads.length < 100) break;
  }
  return added;
}

/** Run once by hand from the editor: every answer of the last two years into the Answers tab. Safe to run again. */
function logAllAnswers() {
  console.log(logAnswers_(Session.getEffectiveUser().getEmail().toLowerCase(), 730) + " answers added to the Answers tab");
}

/** Run by hand after the meanings change: the Answers tab is made again from Gmail, each answer read afresh. */
function rebuildAnswers() {
  // The lock first: the tab is never deleted unless this run is the one that fills it again.
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(60000)) return console.log("Another run is logging answers: try again in a minute.");
  try {
    var sh = logSheet_().getParent().getSheetByName(ANSWERS_TAB);
    if (sh) sh.getParent().deleteSheet(sh);
    console.log(logAnswersNow_(Session.getEffectiveUser().getEmail().toLowerCase(), 730) + " answers in the new Answers tab");
  } finally { lock.releaseLock(); }
}

/** Totals since the start, for the summary and the Sender tab. */
function results_(sheet, tz, today) {
  var since = Utilities.formatDate(new Date(Date.parse(today + "T12:00:00Z") - 6 * 86400000), tz, "yyyy-MM-dd");
  return tally_(normalRows_(sheet, tz), answerRows_(), since);
}

/** The ready letters, or with part "toWrite" the ones waiting for your line. */
function readQueue_(p, part) {
  if (!p.QUEUE_FILE_ID) return [];
  return JSON.parse(DriveApp.getFileById(p.QUEUE_FILE_ID).getBlob().getDataAsString())[part || "letters"] || [];
}

/** The day's summary mail. sent: [{school, country}]; info: {answers: newReplies_'s list, notes: [text]}. */
function summary_(p, dry, note, sent, errors, info) {
  var to = p.SUMMARY_TO || Session.getEffectiveUser().getEmail();
  var tz = Session.getScriptTimeZone();
  var answers = (info && info.answers) || [];
  var notes = (info && info.notes) || [];
  var waiting = (info && info.waiting) || [];
  var totals = "";
  try { totals = totalsLine_(results_(logSheet_(), tz, Utilities.formatDate(new Date(), tz, "yyyy-MM-dd"))); } catch (err) { totals = ""; }
  var mail = summaryMail_(dry, note, sent, errors, answers, notes, totals, waiting);
  // Only the destinations that are finished go in the subject, never the other notes.
  var names = notes.filter(function (d) { return / every ready letter has gone/.test(d); }).map(function (d) { return d.split(":")[0]; });
  var subject = "Applications " + Utilities.formatDate(new Date(), tz, "d MMM") + ": " + (note ? "nothing sent" : sent.length + (dry ? " drafts" : " sent")) +
    (answers.length ? " — " + answers.length + " answer" + (answers.length > 1 ? "s" : "") : "") +
    (waiting.length ? " — " + waiting.length + " waiting for your answer" : "") + (names.length ? " — " + names.join(", ") + " done" : "");
  MailApp.sendEmail(to, subject, mail.text, { htmlBody: mail.html });
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
