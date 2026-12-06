import { test } from "node:test";
import assert from "node:assert/strict";
import { valueAfterHeading } from "../src/valuescan.ts";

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
