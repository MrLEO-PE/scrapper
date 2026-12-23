/**
 * The Gmail sender's daily cap and never-twice rule. The script runs in
 * Google Apps Script, so its file is loaded as it is and only the pure
 * helpers are called; nothing touches Gmail.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const gs: any = {};
vm.runInNewContext(readFileSync("tools/gmail-sender.gs", "utf8"), gs);
const noTargets = { countries: [], cities: [], onlyTargets: true };
const letter = (to: string, country = "Vietnam", city = "Hanoi") => ({ to, subject: "PE teacher", bodyHtml: "<p>Hi</p>", country, city });
// The script's arrays come from another realm, so compare plain copies.
const pick = (...a: unknown[]) => JSON.parse(JSON.stringify(gs.pickLetters_(...a)));

test("the daily cap starts at 20 and adds 10 a week up to 80", () => {
  assert.equal(gs.dailyCap_({}, "2026-12-01", "2026-12-01"), 20);
  assert.equal(gs.dailyCap_({}, "2026-12-01", "2026-12-07"), 20);
  assert.equal(gs.dailyCap_({}, "2026-12-01", "2026-12-08"), 30);
  assert.equal(gs.dailyCap_({}, "2026-12-01", "2027-03-01"), 80);
});

test("a fixed or raised cap never passes the hard stop of 90", () => {
  assert.equal(gs.dailyCap_({ DAILY_CAP: "5" }, "2026-12-01", "2027-03-01"), 5);
  assert.equal(gs.dailyCap_({ DAILY_CAP: "500" }, "2026-12-01", "2026-12-01"), 90);
  assert.equal(gs.dailyCap_({ DAILY_MAX: "200", DAILY_START: "100" }, "2026-12-01", "2026-12-01"), 90);
});

test("never writes to an address already written to, or twice from one queue", () => {
  const out = pick([letter("A@school.org"), letter("b@school.org"), letter("B@School.org")], { "a@school.org": true }, noTargets, 10);
  assert.deepEqual(out.map((l: any) => l.to), ["b@school.org"]);
});

test("stops at the room left today, and skips incomplete letters", () => {
  const out = pick([letter("a@x.org"), { to: "b@x.org", subject: "", bodyHtml: "x" }, letter("c@x.org"), letter("d@x.org")], {}, noTargets, 2);
  assert.deepEqual(out.map((l: any) => l.to), ["a@x.org", "c@x.org"]);
  assert.deepEqual(pick([letter("a@x.org")], {}, noTargets, -3), []);
});

test("target countries go first in the order given; only them unless told otherwise", () => {
  const queue = [letter("cn@x.org", "China", "Beijing"), letter("th@x.org", "Thailand", "Bangkok"), letter("vn@x.org", "Vietnam", "Hanoi")];
  const t = { countries: ["vietnam", "thailand"], cities: [], onlyTargets: true };
  assert.deepEqual(pick(queue, {}, t, 10).map((l: any) => l.to), ["vn@x.org", "th@x.org"]);
  assert.deepEqual(pick(queue, {}, { ...t, onlyTargets: false }, 10).map((l: any) => l.to), ["vn@x.org", "th@x.org", "cn@x.org"]);
  assert.deepEqual(pick(queue, {}, { countries: [], cities: ["bangkok"], onlyTargets: true }, 10).map((l: any) => l.to), ["th@x.org"]);
});

test("matches addresses and @domains in a never-write list", () => {
  const list = " @own.edu.my , one@x.org";
  assert.equal(gs.listed_(list, "HR@own.edu.my"), true);
  assert.equal(gs.listed_(list, "one@x.org"), true);
  assert.equal(gs.listed_(list, "two@x.org"), false);
  assert.equal(gs.listed_(list, "a@notown.edu.my.cn"), false);
  assert.equal(gs.listed_("", "a@b.c"), false);
});

test("reads the target lists from the script properties", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(gs.targets_({ TARGET_COUNTRIES: " Vietnam, Thailand ,", ONLY_TARGETS: "false" }))),
    { countries: ["vietnam", "thailand"], cities: [], onlyTargets: false });
});

test("reads every address in a From/To/Cc header", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(gs.addresses_('Emily Wang <EmilyWang@Dipont.com>, hr@ais.com.sg, "Doe, J" <j.doe@school.edu.vn>'))),
    ["emilywang@dipont.com", "hr@ais.com.sg", "j.doe@school.edu.vn"]);
  assert.deepEqual(JSON.parse(JSON.stringify(gs.addresses_(""))), []);
});

test("sorts answers into replies, automatic replies and bounces", () => {
  assert.equal(gs.replyKind_("hr@iskl.edu.my", "Leo Sevin — Application: MS PE Teacher"), "reply");
  assert.equal(gs.replyKind_("recruitment@amman.co.id", "Automatic reply: Leo Sevin - Application: Physical Education Teacher"), "auto");
  assert.equal(gs.replyKind_("joinus@ykpaoschool.cn", "自动答复: Leo Sevin — Application: Middle School PHE Teacher"), "auto");
  assert.equal(gs.replyKind_("postmaster@pathways.in", "Undeliverable: Leo Sevin - Application: PE Teacher"), "bounce");
  assert.equal(gs.replyKind_("mailer-daemon@googlemail.com", "Leo Sevin - Application"), "bounce");
});

test("the Sender tab can only set known settings, checked", () => {
  const bad: string[] = [];
  const out = JSON.parse(JSON.stringify(gs.cleanSettings_({
    TARGET_COUNTRIES: " Thailand ,, Malaysia ", TARGET_CITIES: "", ONLY_TARGETS: "false", DAILY_CAP: "15",
    PAUSE_UNTIL: "2027-01-04", DRY_RUN: "false", QUEUE_SECRET: "x", CV_FILE_ID: "y",
  }, bad)));
  assert.deepEqual(out, { TARGET_COUNTRIES: "Thailand, Malaysia", TARGET_CITIES: null, ONLY_TARGETS: "false", DAILY_CAP: "15", PAUSE_UNTIL: "2027-01-04", DRY_RUN: "false" });
  assert.deepEqual([...bad], ["QUEUE_SECRET", "CV_FILE_ID"]);
  const bad2: string[] = [];
  assert.deepEqual(JSON.parse(JSON.stringify(gs.cleanSettings_({ DAILY_CAP: "500", PAUSE_UNTIL: "soon", DRY_RUN: "maybe" }, bad2))), {});
  assert.deepEqual([...bad2], ["DAILY_CAP", "PAUSE_UNTIL", "DRY_RUN"]);
  assert.deepEqual(JSON.parse(JSON.stringify(gs.cleanSettings_({ DAILY_CAP: "", PAUSE_UNTIL: "" }, []))), { DAILY_CAP: null, PAUSE_UNTIL: null });
});

test("a place list too long to store is refused, not cut", () => {
  const bad: string[] = [];
  const long = Array.from({ length: 1500 }, (_, i) => "City" + i).join(", ");
  assert.deepEqual(JSON.parse(JSON.stringify(gs.cleanSettings_({ TARGET_CITIES: long }, bad))), {});
  assert.deepEqual([...bad], ["TARGET_CITIES"]);
});

test("with ticks on, only ticked letters go, with your subject and text in place of the generated ones", () => {
  const edits = { "a@x.org": { ok: true, bodyText: "Dear Ms Lee,\n\nMy site: https://mrleo-pe.github.io/CV/.\nThanks" }, "b@x.org": { ok: false }, "c@x.org": { ok: true, subject: "Mine" } };
  const out = JSON.parse(JSON.stringify(gs.applyEdits_([letter("A@x.org"), letter("b@x.org"), letter("c@x.org"), letter("d@x.org")], edits, true)));
  assert.deepEqual(out.map((l: any) => l.to), ["A@x.org", "c@x.org"]);
  assert.equal(out[0].bodyText, edits["a@x.org"].bodyText);
  assert.match(out[0].bodyHtml, /<p>Dear Ms Lee,<\/p><p>My site: <a href="https:\/\/mrleo-pe.github.io\/CV\/">https:\/\/mrleo-pe.github.io\/CV\/<\/a>\.<br>Thanks<\/p>/);
  assert.equal(out[1].subject, "Mine");
  assert.equal(out[1].bodyHtml, "<p>Hi</p>");
  // Ticks off: every letter, still with your edits.
  assert.equal(gs.applyEdits_([letter("a@x.org"), letter("d@x.org")], edits, false).length, 2);
});

test("an edit is checked, and clearing your text brings the generated letter back", () => {
  const edits: any = {};
  assert.equal(gs.editOne_(edits, { to: "not an address", ok: true }).ok, false);
  gs.editOne_(edits, { to: " HR@School.org ", ok: true, bodyText: "  <b>Hello</b>  " });
  assert.equal(edits["hr@school.org"].ok, true);
  assert.equal(edits["hr@school.org"].bodyText, "<b>Hello</b>");
  assert.match(gs.textToHtml_(edits["hr@school.org"].bodyText), /&lt;b&gt;Hello&lt;\/b&gt;/);
  gs.editOne_(edits, { to: "hr@school.org", bodyText: "" });
  assert.equal("bodyText" in edits["hr@school.org"], false);
  gs.editOne_(edits, { to: "hr@school.org", ok: false });
  assert.equal("hr@school.org" in edits, false);
});

test("a letter waiting for your line goes only once you ticked it and saved it with the gap filled", () => {
  const gap = "Dear team,\n\n[YOUR LINE: one sentence on why this school.]\n\nRegards";
  const toWrite = [1, 2, 3, 4].map((i) => ({ to: `w${i}@x.org`, subject: "S", bodyText: gap, country: "China", city: "Beijing" }));
  const edits = {
    "w1@x.org": { ok: true, bodyText: "Dear team,\n\nYour rowing club drew me.\n\nRegards" },
    "w2@x.org": { ok: true, bodyText: gap },
    "w3@x.org": { ok: false, bodyText: "Dear team,\n\nFilled.\n\nRegards" },
    "w4@x.org": { ok: true },
  };
  const out = JSON.parse(JSON.stringify(gs.ownLetters_(toWrite, edits)));
  assert.deepEqual(out.map((l: any) => l.to), ["w1@x.org"]);
  assert.match(out[0].bodyHtml, /<p>Your rowing club drew me.<\/p>/);
  // The shape for ranking in the tab carries a body that is never sent.
  assert.equal(gs.pickable_(toWrite)[0].bodyHtml, "-");
  assert.equal(gs.pickable_(toWrite)[0].needsYou, true);
});

test("a school already written to at another of its addresses is not written to again", () => {
  const l = { ...letter("recruitment@school.org"), also: ["Info@School.org", "head@school.org"] };
  assert.deepEqual(pick([l], { "info@school.org": true }, noTargets, 10), []);
  assert.deepEqual(pick([l], {}, noTargets, 10).map((x: any) => x.to), ["recruitment@school.org"]);
});

test("inside a country your cities come first as a group, then the queue's order (top school first), not the city order", () => {
  const q = [letter("b1@x.org", "China", "Shanghai"), letter("o1@x.org", "China", "Wuhan"), letter("a1@x.org", "China", "Beijing"), letter("t1@x.org", "Thailand", "Bangkok")];
  const t = { countries: ["china"], cities: ["beijing", "shanghai"], onlyTargets: false };
  assert.deepEqual(pick(q, {}, t, 10).map((l: any) => l.to), ["b1@x.org", "a1@x.org", "o1@x.org", "t1@x.org"]);
});

test("a bounce notice names who was not reached; a bounced address is passed over for the school's next one", () => {
  assert.deepEqual([...gs.failedRecipients_("hr@gone.edu", "anything")], ["hr@gone.edu"]);
  assert.deepEqual([...gs.failedRecipients_("", "Address not found\nYour message wasn't delivered to hr@gone.edu because the address couldn't be found.")], ["hr@gone.edu"]);
  assert.deepEqual([...gs.failedRecipients_(null, "Final-Recipient: rfc822; jobs@old.cn\nAction: failed")], ["jobs@old.cn"]);
  assert.deepEqual([...gs.failedRecipients_("", "Thank you, Leo, see you at careers@school.edu")], []);
  assert.equal(gs.nextAddress_("hr@gone.edu", ["Info@School.edu"], { "hr@gone.edu": true }), "info@school.edu");
  assert.equal(gs.nextAddress_("hr@gone.edu", [], { "hr@gone.edu": true }), null);
  assert.equal(gs.nextAddress_("hr@ok.edu", ["x@y.edu"], {}), "hr@ok.edu");
});

test("one follow-up, 10 to 14 days after a letter that went, never twice, never to a bounced address", () => {
  const rows = [
    ["2026-12-01", "a@s.edu", "A School", "Leo Sevin — Application: PE Teacher — A School", "sent", ""],
    ["2026-12-01", "b@s.edu", "B School", "x", "sent", ""],
    ["2026-12-01", "b@s.edu", "B School", "Re: x", "followup", ""],
    ["2026-12-01", "c@s.edu", "C School", "x", "sent", "already in Gmail Sent (c@s.edu), skipped"],
    ["2026-12-01", "d@s.edu", "D School", "x", "sent", ""],
    ["2026-12-05", "e@s.edu", "E School", "x", "sent", ""],
    ["2026-11-20", "f@s.edu", "F School", "x", "sent", ""],
  ];
  const due = gs.followUpsDue_(rows, "2026-12-12", { "d@s.edu": true });
  assert.deepEqual([...due].map((f: { email: string }) => f.email), ["a@s.edu"]);
  const text = gs.followUpText_(due[0], false);
  assert.match(text, /^Dear Principal and the HR Team,/);
  assert.match(text, /my application for the PE Teacher position at A School, sent on 1 December\./);
  assert.match(text, /my calendar: https:\/\/calendar\.google\.com\//);
  assert.match(gs.followUpText_(due[0], true), /<a href="https:\/\/calendar\.google\.com\/[^"]+">my calendar<\/a>/);
});

test("a Chinese or Japanese automatic reply is not an answer", () => {
  assert.equal(gs.replyKind_("talent@buaa.edu.cn", "自動回復: Leo Sevin — Application: PE Teacher — Beihang University"), "auto");
  assert.equal(gs.replyKind_("hr@x.cn", "自动回复：Leo Sevin — Application"), "auto");
  assert.equal(gs.replyKind_("hr@x.jp", "自動返信: Leo Sevin"), "auto");
  assert.equal(gs.replyKind_("hr@x.cn", "Re: Leo Sevin — Application: PE Teacher"), "reply");
});

test("a receipt or a no-reply sender is a machine, not an answer", () => {
  assert.equal(gs.replyKind_("recruiting@headstartphuket.com", "Receipt of Application / Reference Re: Leo Sevin — Application: PE Teacher"), "auto");
  assert.equal(gs.replyKind_("recrutement+noreply@lfseoul.org", "Leo Sevin — Application: PE Teacher — Lycée Français de Séoul"), "auto");
  assert.equal(gs.replyKind_("hr@school.edu", "Thank you for your application"), "auto");
  assert.equal(gs.replyKind_("lynn.chen2@wellingtoncollege.cn", "Leo Sevin — Application: Teacher of Physical Education"), "reply");
  assert.equal(gs.replyKind_("secretariat@lfbali.com", "RE: Leo Sevin — Application: PE Teacher — Lycée Français de Bali"), "reply");
});

test("an answer is read as portal, no vacancy, no foreigners, or nothing special", () => {
  const o = (t: string) => JSON.parse(JSON.stringify(gs.replyOutcome_(gs.freshText_(t))));
  assert.deepEqual(o("Dear Mr. Sevin, Please note that we do not accept applications via email. Apply at https://harrowhongkong.hrportal.com/jobs."), { kind: "portal", link: "https://harrowhongkong.hrportal.com/jobs" });
  assert.deepEqual(o("Thank you for sending us your CV. So that we can review your application, please complete our online application form: https://forms.gle/abc123."), { kind: "portal", link: "https://forms.gle/abc123" });
  assert.equal(o("Malheureusement, nous n'avons pas de poste à pourvoir concernant l'année scolaire 2027/2028.").kind, "vacancy");
  assert.equal(o("We have no vacancies at present, but we will keep your CV on file.").kind, "vacancy");
  assert.equal(o("Unfortunately we aren't in a position to hire foreign nationals right now.").kind, "foreign");
  assert.equal(o("Could you tell me what certificates and awards you hold? Please send them.").kind, "");
  // The letter quoted under the answer is not the school's own words.
  assert.equal(o("Can we talk on Monday?\n\nOn Mon, 14 Dec 2026 at 09:00 Leo wrote:\n> I would apply online through your portal https://x.org").kind, "");
});

test("a school with an open PE advert goes before the country order", () => {
  const adv = { ...letter("adv@x.org", "Malaysia", "Kuala Lumpur"), advert: true };
  const t = { countries: ["china", "malaysia"], cities: [], onlyTargets: true };
  assert.deepEqual(pick([letter("a@x.org", "China", "Beijing"), adv], {}, t, 2).map((l: any) => l.to), ["adv@x.org", "a@x.org"]);
});

test("an advert goes first only inside the countries you picked", () => {
  const t = { countries: ["china", "malaysia"], cities: [], onlyTargets: false };
  const outside = { ...letter("nz@x.org", "New Zealand", "Auckland"), advert: true };
  assert.deepEqual(pick([letter("a@x.org", "China", "Beijing"), outside], {}, t, 2).map((l: any) => l.to), ["a@x.org", "nz@x.org"]);
});

test("Gmail search terms: a school's domain, or the address itself on a free mailbox", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(gs.searchTerms_(["hr@ais.com.sg", "admissions@ais.com.sg", "head@gmail.com"]))), ["@ais.com.sg", "head@gmail.com"]);
});

test("an answer that names another school address sends the application there; any other address does not", () => {
  const known = ["applications@taylors.edu.my"];
  const taylors = "Dear Mr. Leo,\nKindly be advised that you are required to submit your resume to Taylor's Human Resources team via taylent@taylors.edu.my.\nBest regard,";
  assert.equal(gs.redirectAddress_(taylors, known), "taylent@taylors.edu.my");
  assert.equal(gs.redirectAddress_("Please send your CV to hr@other-agency.com.", known), "");
  assert.equal(gs.redirectAddress_("Thank you, we will contact you at applications@taylors.edu.my.", known), "");
  assert.equal(gs.redirectAddress_("Thank you for your interest.", known), "");
  assert.equal(gs.baseDomain_("hr.taylors.edu.my"), "taylors.edu.my");
  assert.equal(gs.baseDomain_("mail.school.org"), "school.org");
});

test("the form link skips signature images and mail banners, and unwraps Google's redirect", () => {
  assert.equal(gs.formLink_("Logo https://ci3.googleusercontent.com/mail-sig/AIorK4w then apply at https://gisthailand.org/jobs/inquiry/."), "https://gisthailand.org/jobs/inquiry/");
  assert.equal(gs.formLink_("https://aka.ms/LearnAboutSenderIdentification please use https://form.jotform.com/220758826749471"), "https://form.jotform.com/220758826749471");
  assert.equal(gs.formLink_("https://www.google.com/url?q=https://forms.gle/MbUmhJ2UJRMh57JGA&source=gmail&ust=1"), "https://forms.gle/MbUmhJ2UJRMh57JGA");
  assert.equal(gs.formLink_("no link here"), "");
});

test("a no in any wording counts as a decline; the thank-you waits 5 to 10 minutes", () => {
  const k = (t: string) => gs.replyOutcome_(t).kind;
  assert.equal(k("Thank you for applying. Unfortunately the position has already been filled."), "vacancy");
  assert.equal(k("We have decided to proceed with another candidate."), "vacancy");
  assert.equal(k("We regret to inform you that you have not been shortlisted."), "vacancy");
  assert.equal(k("We are sorry, we have already recruited a PE teacher for next year."), "vacancy");
  assert.equal(k("Thank you, we will review your application and contact you."), "");
  for (const id of ["18c2f", "abc", "19a0b7d4e2", ""]) {
    const d = gs.thanksDelay_(id);
    assert.ok(d >= 5 && d <= 10, `delay ${d}`);
  }
});

test("an answer that asks to talk is an invitation; a receipt that mentions interviews is not", () => {
  const k = (t: string) => gs.answerMeaning_(t).kind;
  assert.equal(k("We would like to invite you for an interview next week."), "interview");
  assert.equal(k("Are you available for a short call on Thursday?"), "interview");
  assert.equal(k("Only shortlisted candidates will be contacted for an interview."), "reply");
  assert.equal(k("Unfortunately the position has already been filled."), "vacancy");
  assert.equal(k("Please apply online through our careers portal."), "portal");
  assert.equal(k("Thank you, we will review your application."), "reply");
  // Receipts and dead ends that name an interview, as they came in (2026-12-22), reworded.
  assert.equal(k("We will read your material and be back in touch if we would like to move forward with an interview."), "reply");
  assert.equal(k("Only candidates selected for an interview will be contacted."), "reply");
  assert.equal(k("You need to decide by Monday, as we have other candidates that we have interviewed."), "reply");
  assert.equal(k("HR has canceled this appointment. Interview with the candidate, Friday 9am."), "reply");
  assert.equal(k("I'm not sure we can arrange an interview before the end of the month."), "reply");
  assert.equal(k("We are grateful for your email, but due to the volume of applications we receive we cannot reply to each. Only those invited to interview will hear from us."), "reply");
  // Still invitations: a slot asked for, an interview being arranged.
  assert.equal(k("Please let me know your availability for a quick online interview."), "interview");
  assert.equal(k("We are arranging the interview schedule and will get back to you once a time is confirmed."), "interview");
  assert.equal(gs.schoolInSubject_("Re: Leo Sevin — Application: PE Teacher — Harrow Bangkok"), "Harrow Bangkok");
  assert.equal(gs.schoolInSubject_("Your application"), "");
});

test("the site's marks merge in, an undo drops one, and a bad value is never kept", () => {
  const stored = { "applied-dates": { "tes:1": "2026-12-01T00:00:00Z" }, "email-marks": { "a@x.org": { s: "applied", at: "2026-11-01" } } };
  const out = JSON.parse(JSON.stringify(gs.applyMarks_(stored,
    { "skipped-dates": { "tes:2": "2026-12-22T01:00:00Z" }, "email-marks": { "b@y.org": { s: "skipped", at: "2026-12-22" }, "c@z.org": { s: "x".repeat(300) }, "d@z.org": null }, "norobot-ticked": { "rcpt|d@w.org": 1 }, "evil": { k: "v" } },
    { "applied-dates": ["tes:1"] })));
  assert.deepEqual(out, {
    "applied-dates": {},
    "skipped-dates": { "tes:2": "2026-12-22T01:00:00Z" },
    "email-marks": { "a@x.org": { s: "applied", at: "2026-11-01" }, "b@y.org": { s: "skipped", at: "2026-12-22" } },
    "norobot-ticked": { "rcpt|d@w.org": 1 },
  });
  // Not interested blocks the letter at any of the school's addresses; NEVER_WRITE still blocks too.
  const no = gs.notInterested_(out);
  const ok = gs.wanted_({ NEVER_WRITE: "@own.edu.my" }, no);
  assert.equal(ok({ to: "B@y.org" }), false);
  assert.equal(ok({ to: "hr@q.org", also: ["b@y.org"] }), false);
  assert.equal(ok({ to: "hr@own.edu.my" }), false);
  assert.equal(ok({ to: "hr@q.org" }), true);
});

test("the totals and a school's file come from the log and the Answers tab", () => {
  const rows = [
    ["2026-10-22", "admissions@school.my", "School", "Leo Sevin — Application", "sent", ""],
    ["2026-12-21", "hr@school.my", "School", "Leo Sevin — Application", "sent", ""],
    ["2026-12-21", "info@other.org", "Other", "s", "sent", "already in Gmail Sent (you wrote to this school in the last 60 days), skipped"],
    ["2026-11-02", "old@me.com", "", "", "sent", "from the sent log on your PC"],
  ];
  const answers = [["2026-12-22", "sereena@school.my", "hr@school.my", "School", "vacancy", "", "no PE post", "m1", "t1"]];
  const t = JSON.parse(JSON.stringify(gs.tally_(rows, answers, "2026-12-16")));
  assert.deepEqual(t, { letters: 3, lettersWeek: 1, answers: 1, answersWeek: 1, kinds: { vacancy: 1 } });
  assert.equal(gs.totalsLine_(t), "3 letters · 1 answer (1 no PE post) · last 7 days: 1 letter, 1 answer");
  const file = JSON.parse(JSON.stringify(gs.historyFor_(gs.pastIndex_(rows, answers), ["recruitment@school.my"])));
  assert.deepEqual(file, [
    "2026-10-22 · letter to admissions@school.my",
    "2026-12-21 · letter to hr@school.my",
    "2026-12-22 · answer from sereena@school.my: no PE post now",
  ]);
});

test("the summary puts invitations first and groups the day's letters by country", () => {
  const m = gs.summaryMail_(false, null,
    [{ school: "A", country: "Malaysia" }, { school: "B", country: "Thailand" }, { school: "C", country: "Malaysia" }], [],
    [{ from: "x@a.my", school: "A", kind: "vacancy", link: "", thread: "t1" }, { from: "y@b.th", school: "B", kind: "interview", link: "", thread: "t2" }],
    ["Malaysia: every ready letter has gone."], "3 letters · 2 answers");
  assert.ok(m.text.indexOf("B (y@b.th): wants to talk") < m.text.indexOf("A (x@a.my): no PE post now"));
  assert.ok(m.text.includes("Malaysia (2): A, C") && m.text.includes("Thailand (1): B"));
  assert.ok(m.html.includes("<b>B (y@b.th): wants to talk: answer today</b>"));
  assert.ok(m.html.includes("#all/t2") && m.text.includes("SO FAR: 3 letters · 2 answers"));
  assert.ok(!gs.summaryMail_(false, null, [{ school: "<script>", country: "X" }], [], [], [], "").html.includes("<script>"));
});

test("an invitation that asks you something waits for your answer; one that only informs does not", () => {
  const a = (t: string) => gs.asksYou_(t);
  assert.equal(a("Please let me know your availability for a quick online interview."), true);
  assert.equal(a("We would like to invite you to an interview."), true);
  assert.equal(a("Could you please confirm whether the proposed time works for you?"), true);
  assert.equal(a("We are unable to schedule an interview during those times. Could you share some alternative dates"), true);
  assert.equal(a("We are arranging the interview schedule and will get back to you once a time is confirmed."), false);
  assert.equal(a("Thank you for taking part in the interview rounds. We will update you by next week. Should you have any questions, please let us know."), false);
  assert.equal(a("Please let us know if you have any questions."), false);
  // The same ask still reads as an invitation, not as "we cannot arrange one".
  assert.equal(gs.answerMeaning_("We are unable to schedule an interview during those times. Could you share some alternative dates?").kind, "interview");
});

test("per thread only its last invitation of the last 14 days waits, never one from a NEVER_WRITE address", () => {
  const row = (date: string, from: string, kind: string, msg: string, thread: string) => [date, from, "", "S", kind, "", "", msg, thread];
  const rows = [
    row("2026-12-01", "a@x.org", "interview", "m1", "t1"),
    row("2026-12-15", "b@y.org", "interview", "m2", "t2"),
    row("2026-12-18", "b@y.org", "interview", "m3", "t2"),
    row("2026-12-20", "c@z.org", "vacancy", "m4", "t3"),
    row("2026-12-21", "hr@work.example", "interview", "m5", "t4"),
    row("2026-12-22", "d@w.org", "interview", "m6", "t5"),
  ];
  const got = gs.waitingRows_(rows, "2026-12-23", { NEVER_WRITE: "@work.example" }).map((r: string[]) => r[7]);
  assert.deepEqual(JSON.parse(JSON.stringify(got)), ["m3", "m6"]);
});

test("the summary lists the invitations still waiting for your answer", () => {
  const w = [{ school: "K School", from: "hr@k.org", date: "2026-12-15", days: 8, thread: "t9", link: "https://mail.google.com/mail/u/0/#all/t9" }];
  const m = gs.summaryMail_(false, null, [], [], [], [], "", w);
  assert.ok(m.text.includes("WAITING FOR YOUR ANSWER:") && m.text.includes("K School (hr@k.org): asked to talk 8 days ago, no answer from you yet"));
  assert.ok(m.html.includes("<b>K School (hr@k.org): asked to talk 8 days ago, no answer from you yet</b>") && m.html.includes("#all/t9"));
  assert.ok(!gs.summaryMail_(false, null, [], [], [], [], "").text.includes("WAITING"));
});

test("a no that names the post still counts as a decline (Marlborough, 2026-12-22)", () => {
  const k = (t: string) => gs.replyOutcome_(t).kind;
  assert.equal(k("Unfortunately, we do not have any PE Teacher position available at the moment. Should you find a position of interest, an application can be submitted through the MyNewTerm recruitment system."), "vacancy");
  assert.equal(k("There is no PE teaching post this year."), "vacancy");
  assert.equal(k("Please apply through our recruitment portal."), "portal");
});

test("marks that cannot be read count as none, so the morning run still sends", () => {
  gs.console = { log() {} };
  assert.equal(JSON.stringify(gs.marksOrNone_({ MARKS_FILE_ID: "a file that is gone" })), "{}");
  assert.equal(JSON.stringify(gs.marksOrNone_({})), "{}");
});
