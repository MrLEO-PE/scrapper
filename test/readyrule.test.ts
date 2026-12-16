import { test } from "node:test";
import assert from "node:assert/strict";
import { notReadyReason, toWriteReason, withYourLine, YOUR_LINE } from "../src/export/readyqueue.ts";
import type { Recipient } from "../src/export/recipients.ts";

const r = (over: Partial<Recipient> & { schoolFact?: string | null; peFact?: string | null }): Recipient => ({
  missing: [], flags: [], factQuality: "unique", hookKind: null, applications: [], appliedRecently: false, lastSent: undefined, skipped: undefined,
  ...over,
  brief: { website: null, careersPage: null, curriculum: [], jobs: [], principal: null, schoolFact: over.schoolFact ?? null, peFact: over.peFact ?? null },
} as unknown as Recipient);

test("a letter goes when its line rests on a stated value, an advert duty, or a league or sports programme", () => {
  assert.equal(notReadyReason(r({ hookKind: "value", schoolFact: "states its mission as “To inspire”" })), null);
  assert.equal(notReadyReason(r({ hookKind: "advert" })), null);
  assert.equal(notReadyReason(r({ hookKind: "pe", peFact: "competing in the Bangkok International Schools Athletic Conference" })), null);
  assert.equal(notReadyReason(r({ hookKind: "pe", peFact: "your sports programme covering football and swimming" })), null);
});

test("an accreditation, an age or a bare facility is still not a reason, and a doubt still holds a letter", () => {
  assert.equal(notReadyReason(r({ hookKind: "school", schoolFact: "is accredited by WASC" })), "no value line from the school yet");
  assert.equal(notReadyReason(r({ hookKind: "pe", peFact: "the outdoor tennis courts" })), "no value line from the school yet");
  assert.equal(notReadyReason(r({ hookKind: null, factQuality: "none" })), "no fact held for this school alone");
  assert.match(notReadyReason(r({ hookKind: "advert", flags: ["advert asks for IB PYP, which is not in my profile"] }))!, /^needs a check/);
});

test("a letter with how I see PE goes without a school fact; a doubt or a recent letter still holds it", () => {
  assert.equal(notReadyReason(r({ hookKind: "general", factQuality: "none" })), null);
  assert.equal(notReadyReason(r({ hookKind: "general", factQuality: "group" })), null);
  assert.match(notReadyReason(r({ hookKind: "general", flags: ["advert wants a start in January 2027, but I am free from 2027-08"] }))!, /^needs a check/);
  assert.equal(notReadyReason(r({ hookKind: "general", lastSent: { date: new Date().toISOString() } } as Partial<Recipient>)), "already written to in the last two months");
});

test("a letter waiting for your line gets the gap after its opening paragraph", () => {
  const body = withYourLine("Dear team,\n\nI am applying for a PE position.\n\nWHAT I WOULD BRING");
  assert.equal(body, `Dear team,\n\nI am applying for a PE position.\n\n${YOUR_LINE}\n\nWHAT I WOULD BRING`);
  assert.equal(toWriteReason(r({ hookKind: "school", schoolFact: "is accredited by WASC" })), "no line about this school yet");
  assert.equal(toWriteReason(r({ hookKind: "value", schoolFact: "states its mission as “To inspire”" })), null);
});

test("what the careers page says the school looks for counts as a reason, like a stated value", () => {
  assert.equal(notReadyReason(r({ hookKind: "seeks", schoolFact: "says on its careers page “We look for educators who care”" })), null);
});

test("a queued letter lists every other address the school publishes", async () => {
  const { alsoFor } = await import("../src/export/readyqueue.ts");
  const rec = { email: "hr@school.org", schools: [{ career_email: "HR@school.org", contact_email: null, school_email: "info@school.org", known_addresses: ["info@school.org", "Admissions@school.org"] }] } as unknown as Recipient;
  assert.deepEqual(alsoFor(rec), ["info@school.org", "admissions@school.org"]);
});

test("a school written to in the last two months waits; one written to before that may get a new letter", async () => {
  const { writtenRecently } = await import("../src/export/readyqueue.ts");
  const now = Date.parse("2026-12-07");
  assert.equal(writtenRecently({ lastSent: { email: "a@x.org", date: "2026-11-20", schools: [] } }, now), true);
  assert.equal(writtenRecently({ lastSent: { email: "a@x.org", date: "2026-09-20", schools: [] } }, now), false);
  assert.equal(writtenRecently({ lastSent: undefined }, now), false);
});

test("an unconfirmed head's name never holds a letter; another doubt still does", () => {
  assert.equal(notReadyReason(r({ hookKind: "general", flags: ['possible principal "A B" (read from https://x.edu) is NOT used — not confirmed.'] })), null);
  assert.equal(notReadyReason(r({ hookKind: "general", flags: ['"A B" was confirmed as principal here before, but that was over nine months ago'] })), null);
  assert.match(notReadyReason(r({ hookKind: "general", flags: ['possible principal "A B" is NOT used', "advert asks for Duke of Edinburgh, which is not in my profile"] }))!, /Duke of Edinburgh/);
});
