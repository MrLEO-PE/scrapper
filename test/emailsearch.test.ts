import { test } from "node:test";
import assert from "node:assert/strict";
import { addressesForSchool } from "../src/emailsearch.ts";

const emails = (name: string, text: string) => addressesForSchool(name, "https://news.example.org/p", text).map((e) => e.email);

test("an address is taken when the page names the school just before it", () => {
  assert.deepEqual(emails("Harbour Pine International School", "Harbour Pine International School is hiring a PE teacher. Send your CV to hr@hpis-asia.com by May."), ["hr@hpis-asia.com"]);
});

test("an address on a domain carrying the school's name is taken anywhere on the page", () => {
  assert.deepEqual(emails("Harbour Pine International School", "Questions? careers@harbourpine.edu.sg"), ["careers@harbourpine.edu.sg"]);
});

test("a directory never lends one school's address to the next", () => {
  const page = "Harbour Pine International School, Jurong. Lakeview Academy, Tampines. Email: office@lakeview.sg";
  // Harbour Pine's words stand before Lakeview's address, but another school's address is not ours...
  assert.deepEqual(emails("Lakeview Academy", page), ["office@lakeview.sg"]);
  const listing = "Harbour Pine International School: a@hp-mail.com. Next entry: b@other-school.com";
  assert.deepEqual(emails("Harbour Pine International School", listing), ["a@hp-mail.com"]);
});

test("an address the page does not tie to the school, or a job board's, is never taken", () => {
  assert.deepEqual(emails("Harbour Pine International School", "Contact the editor at desk@citynews.com"), []);
  assert.deepEqual(emails("Harbour Pine International School", "Harbour Pine International School vacancy, apply via jobs@tes.com"), []);
  assert.deepEqual(emails("International School", "International School: info@x.com"), []);
});

test("a job board's or agency's page gives only an address on the school's own domain; a known site must match", async () => {
  const { addressFits } = await import("../src/emailsearch.ts");
  assert.equal(addressFits("cv@toptutorjob.cn", "https://www.toptutorjob.com/school/x", "https://www.swis.cn/", false), false);
  assert.equal(addressFits("eslhiring@foxmail.com", "https://teast.co/job/abc", "https://www.i-s-d.org/", false), false);
  assert.equal(addressFits("admissions@basis.ac.th", "https://tavily.com/knowledge/x", "https://biwh.basischina.com/", true), false);
  assert.equal(addressFits("recruitment@kings-school.com.cn", "https://www.tes.com/jobs/1", "https://www.kings-school.com.cn/en/", true), true);
  assert.equal(addressFits("info@dspeking.cn", "https://news.example.org/a", "http://www.dspeking.de/", true), true);
  assert.equal(addressFits("hr123@qq.com", "https://www.someschool-news.cn/a", "https://www.x.cn/", false), true);
});
