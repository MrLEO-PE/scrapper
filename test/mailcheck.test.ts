import { test } from "node:test";
import assert from "node:assert/strict";
import { deadMailDomains, type Resolver } from "../src/export/mailcheck.ts";

const fail = (code: string) => Promise.reject(Object.assign(new Error(code), { code }));
const fake: Resolver = {
  resolveMx: (async (d: string) => {
    if (d === "good.edu") return [{ exchange: "aspmx.l.google.com", priority: 1 }];
    if (d === "nullmx.edu") return [{ exchange: ".", priority: 0 }];
    if (d === "gone.edu") return fail("ENOTFOUND");
    if (d === "slow.edu") return fail("ETIMEOUT");
    return fail("ENODATA"); // a.edu has an address to fall back to, none.edu has nothing
  }) as Resolver["resolveMx"],
  resolve4: (async (d: string) => (d === "a.edu" ? ["192.0.2.1"] : fail("ENODATA"))) as Resolver["resolve4"],
  resolve6: (async () => fail("ENODATA")) as Resolver["resolve6"],
};

test("a domain that cannot take mail is dead; a slow lookup is not proof", async () => {
  const dead = await deadMailDomains(["hr@good.edu", "x@nullmx.edu", "y@gone.edu", "z@slow.edu", "p@a.edu", "q@none.edu", "HR@Gone.edu"], fake);
  assert.deepEqual([...dead].sort(), ["gone.edu", "none.edu", "nullmx.edu"]);
});

test("a bounced address is passed over for the school's next one; none left means no letter", async () => {
  const { usableAddress } = await import("../src/export/mailcheck.ts");
  const bounced = new Set(["hr@gone.edu"]);
  assert.equal(usableAddress("HR@gone.edu", ["info@school.edu"], (a) => bounced.has(a)), "info@school.edu");
  assert.equal(usableAddress("hr@gone.edu", [], (a) => bounced.has(a)), null);
});

test("a job board's or agency's address is never a school's", async () => {
  const { AGENCY_ADDRESS } = await import("../src/export/mailcheck.ts");
  assert.ok(AGENCY_ADDRESS.test("cv@toptutorjob.cn"));
  assert.ok(AGENCY_ADDRESS.test("jobs@mail.teachaway.com"));
  assert.ok(!AGENCY_ADDRESS.test("hr@seoulacademy.org"));
  assert.ok(!AGENCY_ADDRESS.test("hr@testschool.edu"));
});
