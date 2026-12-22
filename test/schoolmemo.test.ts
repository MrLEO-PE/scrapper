import { test } from "node:test";
import assert from "node:assert/strict";
import { memoFor, type MemoJob } from "../src/export/schoolmemo.ts";

const job = (title: string, at: string, salary: object | null = null, benefits: string[] | null = null): MemoJob =>
  ({ school_key: "k", title, first_seen_at: at, salary_json: salary && JSON.stringify(salary), benefits_json: benefits && JSON.stringify(benefits) });

test("a school's line lists its adverts, latest first, with the pay and benefits they showed", () => {
  const line = memoFor([
    job("Head of PE", "2026-10-30T13:04:06Z", { min: 4600, max: 6000, currency: "USD", period: "MONTHLY" }, ["Housing Support", "$53"]),
    job("Head of PE", "2026-11-05T00:01:57Z"),
    job("PE Teacher (Primary)", "2026-12-21T15:36:06Z", null, ["• Airfare, insurance, visa\n• Housing Support"]),
  ], { key: "k", kind: "vacancy", at: "2026-12-22" });
  assert.equal(line, "PE adverts: PE Teacher (Primary) (Dec 2026), Head of PE (Nov 2026) · pay seen: 4,600–6,000 USD a month · benefits seen: housing support, airfare, insurance, visa · last answer: no PE post (Dec 2026)");
});

test("a routine shows only once the same month comes back in a second year", () => {
  assert.ok(!memoFor([job("PE", "2026-10-01T00:00:00Z"), job("PE Lead", "2026-10-20T00:00:00Z")]).includes("recruits"));
  assert.ok(memoFor([job("PE", "2026-10-01T00:00:00Z"), job("PE Lead", "2027-10-20T00:00:00Z"), job("Sport", "2027-01-05T00:00:00Z")]).includes("recruits most years in Oct"));
  assert.equal(memoFor([]), "");
});
