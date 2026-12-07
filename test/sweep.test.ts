import { test } from "node:test";
import assert from "node:assert/strict";
import { enumeratedThatRan } from "../src/pipeline.ts";

test("a board cut short is not swept: what it did not reach is not taken as closed", () => {
  const ran = enumeratedThatRan(["tes", "teachaway"], { tes: { raw: 967, pe: 40 }, teachaway: { raw: 300, pe: 12 } }, new Set(["tes"]));
  assert.deepEqual(ran, ["teachaway"]);
  assert.deepEqual(enumeratedThatRan(["tes"], { tes: { raw: 2471, pe: 90 } }, new Set()), ["tes"]);
  assert.deepEqual(enumeratedThatRan(["tes"], { tes: { raw: 0, pe: 0, failed: "timeout" } }, new Set()), []);
});
