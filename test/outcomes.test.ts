import { test } from "node:test";
import assert from "node:assert/strict";
import { heldByOutcome } from "../src/outcomes.ts";
import { noEmailSentence } from "../src/portalscan.ts";
import { surnameOf, showsName } from "../src/namecheck.ts";
import { goneNames } from "../src/export/verifiednames.ts";

test("a school's answer holds it out of the queue for a while", () => {
  const now = Date.parse("2026-12-15");
  assert.ok(heldByOutcome({ key: "a|x", kind: "vacancy", at: "2026-09-01" }, now));
  assert.ok(!heldByOutcome({ key: "a|x", kind: "vacancy", at: "2026-01-01" }, now));
  assert.ok(heldByOutcome({ key: "a|x", kind: "portal", at: "2026-01-01" }, now));
  assert.ok(!heldByOutcome(undefined, now));
});

test("only a clear sentence says a school takes no applications by email", () => {
  assert.ok(noEmailSentence("Please note that we do not accept applications via email. Apply on our portal."));
  assert.ok(noEmailSentence("Applications are accepted only through our online portal."));
  assert.equal(noEmailSentence("Send your CV to hr@school.org or apply on our portal."), null);
});

test("the head's surname is looked for as a word", () => {
  assert.equal(surnameOf("Mr. Andrew J. Bowers"), "bowers");
  assert.equal(surnameOf("Dr Fabrice Humann"), "humann");
  assert.ok(showsName("Our Principal, Andrew Bowers, welcomes you", "Mr. Andrew Bowers"));
  assert.ok(!showsName("Our Principal, Jane Smith, welcomes you", "Mr. Andrew Bowers"));
  assert.ok(!showsName("Bowersville Academy", "Andrew Bowers"));
});

test("a name is dropped only after two misses in a row", () => {
  const c = (seen: boolean, at: string) => ({ key: "s|c", name: "A B", seen, at });
  assert.equal(goneNames([c(false, "2026-12-01")]).size, 0);
  assert.equal(goneNames([c(false, "2026-12-01"), c(false, "2026-12-02")]).size, 1);
  assert.equal(goneNames([c(false, "2026-12-01"), c(true, "2026-12-02")]).size, 0);
});
