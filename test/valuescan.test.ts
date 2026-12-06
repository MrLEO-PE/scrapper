import { test } from "node:test";
import assert from "node:assert/strict";
import { goodQuote, paysWell, scanOrder, seeksLine, valueAfterHeading } from "../src/valuescan.ts";

test("takes the sentence after a Mission / Vision / Values heading", () => {
  assert.deepEqual(valueAfterHeading("Home About Our Vision To inspire young minds to seek purpose and shape the future. Our Staff"),
    { type: "vision", quote: "To inspire young minds to seek purpose and shape the future" });
  assert.deepEqual(valueAfterHeading("Our mission is to nurture curious, kind and confident learners. Admissions open"),
    { type: "mission", quote: "to nurture curious, kind and confident learners" });
});

test("prefers the mission over the vision on the same page", () => {
  const t = "Vision A school where every child grows in confidence each day. Mission To develop caring and principled young people.";
  assert.equal(valueAfterHeading(t)?.type, "mission");
});

test("ignores menus, cut-offs and lines that are not a sentence", () => {
  assert.equal(valueAfterHeading("Mission & Vision Our Staff Contact Us Admissions Fees Calendar News Events Careers"), null);
  assert.equal(valueAfterHeading("Vision • Arts & Design • Counselling • News • Community events today."), null);
  assert.equal(valueAfterHeading("Mission Statement Read More."), null);
  assert.equal(valueAfterHeading("Our values We use cookie settings to improve your experience here."), null);
  assert.equal(valueAfterHeading("Talking about personal values gives children a grounding as they face pressures."), null);
  assert.equal(valueAfterHeading("Our Values , Integrity, and Strength are the values that run through it."), null);
  assert.equal(valueAfterHeading("Bringing our Vision to life and establish a vibrant environment for global citizens."), null);
  assert.equal(valueAfterHeading("Our Vision To help every child grow not only intellectua.. Read on"), null);
  assert.equal(valueAfterHeading("Our Vision Start your child's Repton Journey and unlock their full potential today."), null);
  assert.equal(valueAfterHeading("Our Mission RISE, WONDER, ACHIEVE To empower students with a holistic education for success."), null);
  assert.equal(valueAfterHeading("Core Values of integrity, diversity, and support, celebrating individuality and kindness."), null);
  // A heading repeated before its sentence: the second one carries it.
  assert.equal(valueAfterHeading("Our Mission Our mission is to be the best school in the region.")?.quote, "to be the best school in the region");
});

test("well-paying schools come first, then China, Vietnam, Malaysia, Indonesia, then the rest", () => {
  const school = (country: string, extra: object = {}) => ({ country, salary_json: null, salary_basis: null, fee_high: null, fee_currency: null, ...extra });
  const highSalary = school("Japan", { salary_json: JSON.stringify({ currency: "USD", period: "ANNUALLY", min: 40000, max: 50000 }), salary_basis: "advert" });
  const lowSalary = school("China", { salary_json: JSON.stringify({ currency: "USD", period: "ANNUALLY", min: 20000, max: 24000 }), salary_basis: "advert", fee_high: 40000, fee_currency: "USD" });
  const highFee = school("Vietnam", { fee_high: 25000, fee_currency: "USD" });
  assert.equal(paysWell(highSalary), true);
  // A published salary outranks the fee guess, either way.
  assert.equal(paysWell(lowSalary), false);
  assert.equal(paysWell(highFee), true);
  assert.equal(paysWell(school("China", { salary_json: "{}", salary_basis: "benchmark" })), false);
  const list = [school("Thailand"), school("Indonesia"), lowSalary, highFee, school("Malaysia"), highSalary];
  const sorted = list.slice().sort((a, b) => { const x = scanOrder(a), y = scanOrder(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; });
  assert.deepEqual(sorted.map((s) => s.country), ["Vietnam", "Japan", "China", "Malaysia", "Indonesia", "Thailand"]);
});

test("a value label or a heading run into its sentence is not a quote", () => {
  for (const q of ["Love Treat everyone with a deep sense of respect and kindness", "Respect Fostering empathy, inclusivity, and appreciation for others",
    "Innovation We challenge conventional teaching methods every day", "Our reason for being To empower children through learning",
    "First Choice of Global Migrating Families across the world", "Discover the core principles that guide our community", "Beacon is home to 550 students from K-12 and over 50 faculty"]) assert.equal(goodQuote(q), false, q);
  for (const q of ["Equipping students to walk with Jesus and impact the world", "A caring international community dedicated to student success",
    "to inspire a passion for learning that enables all to reach their potential", "Hillview is a vibrant, family orientated community"]) assert.equal(goodQuote(q), true, q);
});

test("takes what a careers page says the school looks for in teachers, in its own whole sentence", () => {
  assert.equal(seeksLine("Careers. We are always looking for educators who will be good role models for all our students. Apply now."),
    "We are always looking for educators who will be good role models for all our students");
  assert.equal(seeksLine("At Hillside School, we seek teachers who are reflective, collaborative and caring."), "At Hillside School, we seek teachers who are reflective, collaborative and caring");
  // A heading run in, a line to "you", English teaching, or no teachers named: nothing.
  assert.equal(seeksLine("Experienced Teachers We look for licensed educators who bring strong experience."), null);
  assert.equal(seeksLine("We are looking for teachers like you to join our growing team."), null);
  assert.equal(seeksLine("We are continually looking for TEFL teachers who share our passion for learning."), null);
  assert.equal(seeksLine("We look for ways to make every school day joyful and safe."), null);
});
