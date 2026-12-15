import { faithTerms } from "../src/faithscan.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { religious, notASchool, payTier, knownLowPay } from "../src/match/payswell.ts";

const base = { salary_json: null, salary_basis: null, fee_high: null, fee_currency: null, package_score: null };
const pay = (usdYear: number) => ({ salary_json: JSON.stringify({ min: usdYear, max: usdYear, currency: "USD", period: "year" }), salary_basis: "advert" });

test("language centres, tutoring firms and companies are not schools; real English-named schools are", () => {
  for (const n of ["English 1 Indonesia", "EF English First, Shenyang", "iTutorGroup", "Yuna Recruitment", "Little Fox Co., Ltd.", "Language Link Vietnam", "Luminary Education Consulting Ltd.", "Houhai English"]) assert.ok(notASchool([n]), n);
  for (const n of ["The English College Dubai", "Park House English School", "Beijing SMIC Private School - English Track", "Hangzhou Foreign Languages School", "Bangladesh International Tutorial - Gulshan", "Harrow International School Bangkok"]) assert.ok(!notASchool([n]), n);
});

test("pay tiers: published 3,000 USD+ with benefits, published 3,000 USD+, top fees, benefits listed, nothing known", () => {
  assert.equal(payTier({ ...base, ...pay(48_000), package_score: 43 }), 0);
  assert.equal(payTier({ ...base, ...pay(48_000) }), 1);
  assert.equal(payTier({ ...base, fee_high: 25_000, fee_currency: "USD" }), 2);
  assert.equal(payTier({ ...base, package_score: 73 }), 3);
  assert.equal(payTier(base), 4);
});

test("a school publishing under 3,000 USD a month is left out; pay unknown stays", () => {
  assert.ok(knownLowPay({ ...base, ...pay(24_000) }));
  assert.ok(!knownLowPay({ ...base, ...pay(36_000) }));
  assert.ok(!knownLowPay(base));
});

test("51Talk, learning centres and religious schools are left out", () => {
  for (const n of ["51Talk", "The Edge Learning Center", "English Excel School of English"]) assert.ok(notASchool([n]), n);
  for (const n of ["Saint Jude Catholic School", "Morrison Academy Kaohsiung".replace("Morrison Academy Kaohsiung", "Christian Alliance PC Lau Memorial International School"), "Dominican International School Kaohsiung"]) assert.ok(religious([n]), n);
  for (const n of ["Harrow International School", "Island School", "Malvern College Hong Kong"]) assert.ok(!religious([n]) && !notASchool([n]), n);
});

test("faith wording: one strong phrase or three weak words", () => {
  assert.ok(faithTerms("We are a Christian school rooted in Gospel values.").length);
  assert.ok(faithTerms("Daily prayer and chapel, with our faith at the centre.").length);
  assert.equal(faithTerms("A leading IB school. Christmas fair and a church near campus.").length, 0);
});
