import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { isRejected, recordRejected } from "../src/export/verifiednames.ts";

test("a head candidate checked and rejected is recognised, whatever its case, for that school only", () => {
  const path = join(mkdtempSync(join(tmpdir(), "rej-")), "rejected.json");
  recordRejected("school-a|china", "Li Min", "a 2015 news item", path);
  assert.equal(isRejected("school-a|china", "li min", path), true);
  assert.equal(isRejected("school-b|china", "Li Min", path), false);
  assert.equal(isRejected(undefined, "Li Min", path), false);
});

test("a rejected name is recognised with or without its honorific", () => {
  const path = join(mkdtempSync(join(tmpdir(), "rej-")), "rejected.json");
  recordRejected("school-a|singapore", "James Sweeney", "not plainly the head", path);
  assert.equal(isRejected("school-a|singapore", "Mr James Sweeney", path), true);
  assert.equal(isRejected("school-a|singapore", "Mr. James Sweeney", path), true);
  assert.equal(isRejected("school-a|singapore", "Asst. Prof. Dr. James Sweeney", path), true);
  assert.equal(isRejected("school-a|singapore", "Jane Sweeney", path), false);
});
