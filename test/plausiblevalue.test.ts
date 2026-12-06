import { test } from "node:test";
import assert from "node:assert/strict";
import { plausibleValue } from "../src/export/hooktrust.ts";

test("a heading, a greeting, initials or a garbled line is not a value the school states", () => {
  for (const q of ["What do we aim to achieve", "Welcome to the place where abundance in life flows", "to provide the B.E.S.T",
    "Two core stances that define how we see education and the goal we set for the future",
    "to make global citizens based on Indian values is deeply rooted in Indian values IB's philosophy",
    "Our educational philosophy is a tapestry of tradition and transformation"]) assert.equal(plausibleValue(q), false, q);
  for (const q of ["Shaping lives to change the world", "Bring out the best in every child", "to educate global citizens and develop each student to their maximum potential",
    "We foster a love of learning and confidence for life in every child"]) assert.equal(plausibleValue(q), true, q);
});
