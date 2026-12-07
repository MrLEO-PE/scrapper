/**
 * Email discovery and ranking.
 *
 * The "Career Email" column is the single most valuable cell in the sheet, so
 * the rules that pick it are worth pinning down: a recruitment address must
 * beat a general inbox, obfuscated addresses must still be found, and template
 * or tracking junk must never reach the output.
 */

import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  bestCareerEmail,
  bestSchoolEmail,
  domainOf,
  extractEmails,
  mergeEmails,
} from "../src/enrich/email.ts";

test("finds plain addresses in prose", () => {
  const found = extractEmails(
    "Applications to recruitment@school.ae or call us. General: info@school.ae",
    "https://school.ae/careers",
    "html",
  );
  const addresses = found.map((e) => e.email).sort();
  assert.deepEqual(addresses, ["info@school.ae", "recruitment@school.ae"]);
});

test("sees through common obfuscation", () => {
  for (const raw of [
    "careers (at) school (dot) ae",
    "careers [at] school [dot] ae",
    "careers&#64;school.ae",
  ]) {
    const found = extractEmails(raw, "page", "html");
    assert.equal(found[0]?.email, "careers@school.ae", `failed on: ${raw}`);
  }
});

test("classifies recruitment addresses above general ones", () => {
  const found = extractEmails(
    "recruitment@s.ae hr@s.ae info@s.ae reception@s.ae j.smith@s.ae",
    "page",
    "html",
  );
  const kind = (email: string) => found.find((e) => e.email === email)?.kind;
  assert.equal(kind("recruitment@s.ae"), "careers");
  assert.equal(kind("hr@s.ae"), "hr");
  assert.equal(kind("info@s.ae"), "info");
  assert.equal(kind("reception@s.ae"), "admin");
});

test("drops junk and non-contact addresses", () => {
  const found = extractEmails(
    "no-reply@school.ae postmaster@school.ae logo@2x.png hello@example.com support@wix.com real@school.ae",
    "page",
    "html",
  );
  const addresses = found.map((e) => e.email);
  assert.ok(addresses.includes("real@school.ae"));
  for (const junk of ["no-reply@school.ae", "postmaster@school.ae", "hello@example.com"]) {
    assert.ok(!addresses.includes(junk), `${junk} should have been dropped`);
  }
});

test("rejects a student careers adviser", () => {
  // Real case from the school directory: a school's only "careers" address was
  // career_counsellor@. That person advises pupils on universities — writing
  // to them about a teaching post reaches entirely the wrong desk.
  const found = extractEmails(
    "career_counsellor.mtp@school.org careers.adviser@school.org " +
      "university.guidance@school.org recruitment@school.org",
    "page",
    "html",
  );
  assert.deepEqual(found.map((e) => e.email), ["recruitment@school.org"]);
});

test("recognises a recruitment address written in another language", () => {
  // Real case: the American School of Quito publishes rrhh@fcaq.k12.ec —
  // Recursos Humanos, the address to write to — and it was filed as "other"
  // because the rules only spoke English. Eight configured countries are
  // Spanish-speaking.
  const cases: [string, string][] = [
    ["rrhh@fcaq.k12.ec", "hr"],
    ["recursoshumanos@colegio.edu.co", "hr"],
    ["empleo@colegio.edu.pe", "careers"],
    ["vacantes@colegio.edu.gt", "careers"],
    ["trabajaconnosotros@colegio.cr", "careers"],
    ["vagas@escola.co.mz", "careers"],
    ["rh@escola.co.mz", "hr"],
    ["karir@sekolah.sch.id", "careers"],
    ["lowongan@sekolah.sch.id", "careers"],
    ["kariyer@okul.k12.tr", "careers"],
    ["recrutement@ecole.edu", "careers"],
  ];
  for (const [email, kind] of cases) {
    const found = extractEmails(email, "page", "html")[0];
    assert.equal(found?.kind, kind, `${email} should be ${kind}, was ${found?.kind}`);
  }
});

test("a short HR abbreviation must stand alone, not sit inside a name", () => {
  // "rh" and "ik" are real HR addresses in Portuguese and Turkish, but they
  // are two letters — matching them loosely would capture half the staff.
  assert.equal(extractEmails("rh@escola.mz", "p", "html")[0]?.kind, "hr");
  assert.equal(extractEmails("rh.lisboa@escola.mz", "p", "html")[0]?.kind, "hr");
  for (const notHr of ["rhodes@school.org", "rhiannon.jones@school.org", "ikeda@school.jp"]) {
    assert.notEqual(extractEmails(notHr, "p", "html")[0]?.kind, "hr", `${notHr} is a person`);
  }
});

test("rejects a Spanish student guidance counsellor", () => {
  // The same trap as career_counsellor@, in another language: orientación
  // vocacional advises pupils on universities.
  const found = extractEmails(
    "orientacion.vocacional@colegio.edu.co consejeria@colegio.edu.co rrhh@colegio.edu.co",
    "page",
    "html",
  );
  assert.deepEqual(found.map((e) => e.email), ["rrhh@colegio.edu.co"]);
});

test("picks the recruitment address as the career email", () => {
  const found = extractEmails("info@school.ae admin@school.ae careers@school.ae", "page", "html");
  assert.equal(bestCareerEmail(found, "school.ae")?.email, "careers@school.ae");
});

test("prefers an address on the school's own domain", () => {
  const found = mergeEmails(
    extractEmails("recruitment@agency.com", "page", "html"),
    extractEmails("recruitment@school.ae", "page", "html"),
  );
  assert.equal(bestCareerEmail(found, "school.ae")?.email, "recruitment@school.ae");
});

test("returns nothing rather than guessing when no careers address exists", () => {
  const found = extractEmails("info@school.ae reception@school.ae", "page", "html");
  assert.equal(bestCareerEmail(found, "school.ae"), undefined);
  // The general inbox still belongs in the School Email column.
  assert.equal(bestSchoolEmail(found, "school.ae")?.email, "info@school.ae");
});

test("a careers page lifts an otherwise generic address", () => {
  const onCareers = extractEmails("apply@school.ae", "https://school.ae/vacancies", "html")[0]!;
  const onHome = extractEmails("apply@school.ae", "https://school.ae/", "html")[0]!;
  assert.ok(onCareers.score > onHome.score);
});

test("an address found in a job pack outranks the same one in page text", () => {
  const fromPdf = extractEmails("jobs@school.ae", "https://school.ae/pack.pdf", "pdf")[0]!;
  const fromHtml = extractEmails("jobs@school.ae", "https://school.ae/about", "html")[0]!;
  assert.ok(fromPdf.score > fromHtml.score);
});

test("merge keeps the highest-scoring instance of each address", () => {
  const merged = mergeEmails(
    extractEmails("jobs@school.ae", "https://school.ae/about", "html"),
    extractEmails("jobs@school.ae", "https://school.ae/pack.pdf", "pdf"),
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.via, "pdf");
});

test("reads the domain from a website URL", () => {
  assert.equal(domainOf("https://www.school.ae/careers"), "school.ae");
  assert.equal(domainOf("school.ae"), "school.ae");
  assert.equal(domainOf(undefined), undefined);
});

test("admissions is a real desk, but never the careers desk", () => {
  // The commonest address a school publishes, and the commonest mistake
  // available: 169 unclassified addresses were admissions or a translation.
  // It is staffed, so it outranks an anonymous mailbox — but it handles
  // prospective parents, so a teaching application sent there is as
  // misdirected as one sent to the student careers adviser.
  for (const e of [
    "admissions@s.edu", "admission@s.edu", "admisiones@s.edu.co",
    "registrar@s.edu", "enrolments@s.edu.au",
    "tuyensinh@s.edu.vn", "matriculas@s.edu.es",
  ]) {
    const found = extractEmails(e, "page", "html")[0];
    assert.equal(found?.kind, "admin", `${e} should be admin, was ${found?.kind}`);
  }

  // And it must not be picked as the careers address.
  const found = extractEmails("admissions@s.edu info@s.edu", "page", "html");
  assert.equal(bestCareerEmail(found, "s.edu"), undefined);

  // A general inbox is still the better front door — admissions is one
  // department, info@ is the school. But admissions must beat an anonymous
  // named mailbox, which is the case this reclassification was for.
  assert.equal(bestSchoolEmail(found, "s.edu")?.email, "info@s.edu");
  const noInfo = extractEmails("admissions@s.edu j.smith@s.edu", "page", "html");
  assert.equal(bestSchoolEmail(noInfo, "s.edu")?.email, "admissions@s.edu");
});

test("recognises a recruitment department abbreviation", () => {
  // "recdept@" appeared in the data and was sitting unclassified.
  for (const e of ["recdept@s.edu", "rec-dept@s.edu", "recruitment.team@s.edu", "hiring-office@s.edu"]) {
    assert.equal(extractEmails(e, "page", "html")[0]?.kind, "careers", e);
  }
  // Not a false friend: reception is not recruitment.
  assert.equal(extractEmails("reception@s.edu", "page", "html")[0]?.kind, "admin");
});

test("never invents an address from an accented one it cannot read", () => {
  // The address pattern is ASCII-only, so "admisión@s.edu.pe" matched from
  // after the accent and produced "n@s.edu.pe" — a mailbox that does not
  // exist, offered with exactly the confidence of one that does. A word
  // boundary does not catch it, because \b treats "ó" as a boundary.
  assert.deepEqual(extractEmails("Contact admisión@s.edu.pe", "p", "html"), []);
  assert.deepEqual(extractEmails("Écrire à inscripción@s.edu.pe", "p", "html"), []);

  // Addresses that genuinely start where they appear are unaffected.
  assert.equal(extractEmails("careers@s.edu", "p", "html")[0]?.email, "careers@s.edu");
  assert.equal(extractEmails("Email:careers@s.edu", "p", "html")[0]?.email, "careers@s.edu");
  assert.equal(extractEmails("(hr@s.edu)", "p", "html")[0]?.email, "hr@s.edu");
});

test("a league the school's teams play in reads as a sentence, answered with my events work; a debating league is not PE", async () => {
  const { speculativeEmail } = await import("../src/export/email.ts");
  const d = speculativeEmail({ school: "Test School", peHook: "competing in the Bangkok International Schools Athletic Conference" });
  assert.match(d.body, /I noticed your teams compete in the Bangkok International Schools Athletic Conference\. That is what I do now: I organise events/);
  assert.equal(d.hookKind, "pe");
  const n = speculativeEmail({ school: "Test School", peHook: "competing in the MESAC Academic Games" });
  assert.doesNotMatch(n.body, /Academic Games/);
  assert.equal(n.hookKind, "general");
});

test("a school with no reason of its own gets how I see PE, named for it; a facility gives way to it, a group gets 'your schools'", async () => {
  const { speculativeEmail, groupSpeculativeEmail: groupEmail } = await import("../src/export/email.ts");
  const none = speculativeEmail({ school: "Test School" });
  assert.match(none.body, /Assessment is at the heart of my PE teaching: students should know what is expected of them and see how they progress\. I believe students grow/);
  assert.equal(none.hookKind, "general");
  assert.equal(none.flags.length, 0);
  const pool = speculativeEmail({ school: "Test School", peHook: "the 25m swimming pool" });
  assert.equal(pool.hookKind, "general");
  assert.doesNotMatch(pool.body, /swimming pool/);
  const value = speculativeEmail({ school: "Test School", schoolHook: "states its mission as “To inspire every learner to lead”" });
  assert.equal(value.hookKind, "value");
  assert.doesNotMatch(value.body, /Assessment is at the heart/);
  const g = groupEmail({ schools: ["A School", "B School"] });
  assert.match(g.body, /Assessment is at the heart of my PE teaching/);
  // A letter must never let on that it goes to other schools.
  for (const d of [none, pool, g]) assert.doesNotMatch(d.body, /\b(?:any|every|other) schools?\b/i);
});

test("a speculative letter can quote one duty from the school's recent PE advert, without applying to it", async () => {
  const { speculativeEmail } = await import("../src/export/email.ts");
  const d = speculativeEmail({ school: "Test School", pastAdvertText: "Responsibilities:\n- Assess and monitor student progress, providing constructive feedback\n- Salary is competitive" });
  assert.match(d.body, /One line in your recent PE advert stood out: "Assess and monitor student progress, providing constructive feedback\."/);
  assert.match(d.subject, /Application: PE Teacher/);
  assert.equal(d.hookKind, "advert");
});

test("a past advert's duty that names a course I do not teach is not quoted", async () => {
  const { speculativeEmail } = await import("../src/export/email.ts");
  const d = speculativeEmail({ school: "Test School", pastAdvertText: "Duties:\n- Lead the planning, delivery, and review of the academic PE curriculum (KS3, IGCSE, A-Level/BTEC)." });
  assert.doesNotMatch(d.body, /A-Level/);
  assert.notEqual(d.hookKind, "advert");
});

test("a careers-page line is quoted back as the school's own words", async () => {
  const { speculativeEmail } = await import("../src/export/email.ts");
  const d = speculativeEmail({ school: "Test School", schoolHook: "says on its careers page “We are always looking for educators who will be good role models for all our students”" });
  assert.match(d.body, /Your careers page says: “We are always looking for educators who will be good role models for all our students”\. /);
  assert.equal(d.hookKind, "seeks");
});

test("the closing links my calendar so a school can book a call", async () => {
  const { speculativeEmail } = await import("../src/export/email.ts");
  const { letterHtml } = await import("../src/export/readyqueue.ts");
  const d = speculativeEmail({ school: "Test School" });
  assert.match(d.body, /you can choose a time in my calendar: https:\/\/calendar\.google\.com\/calendar\/u\/0\/appointments\/schedules\/\S+$/m);
  const html = letterHtml(d.marked);
  assert.match(html, /<a href="https:\/\/calendar\.google\.com\/calendar\/u\/0\/appointments\/schedules\/[A-Za-z0-9_-]+">my calendar<\/a>\./);
  assert.match(html, /<a href="https:\/\/mrleo-pe\.github\.io\/CV\/">my website<\/a>\./);
});

test("an advert asking for a curriculum I have not taught says I adapt, and no longer holds the letter", async () => {
  const { draftEmail } = await import("../src/export/email.ts");
  const d = draftEmail({ role: "PE Teacher", school: "Test School", advertText: "Experience of the IB PYP and A Level PE is essential." });
  assert.equal(d.flags.filter((f) => /advert asks for/.test(f)).length, 0);
  assert.match(d.body, /I have planned and taught PE across many curricula, including Cambridge IGCSE/);
  assert.doesNotMatch(d.body.replace(/including[^.]*\./, ""), /\bIB\b|A Level/);
  const plain = draftEmail({ role: "PE Teacher", school: "Test School", advertText: "Teach PE across the school." });
  assert.doesNotMatch(plain.body, /many curricula/);
  const doe = draftEmail({ role: "PE Teacher", school: "Test School", advertText: "Lead the Duke of Edinburgh award." });
  assert.ok(doe.flags.some((f) => /Duke of Edinburgh/.test(f)));
});
