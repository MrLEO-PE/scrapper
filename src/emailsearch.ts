/**
 * Finding an address for a school whose own site publishes none, or that has no known site.
 *
 * A web search (the free search key the website finder already uses) for the school's name with
 * "email", "recruitment" and "teacher job". The results come back with their text: job adverts,
 * PDF and Word job packs, directory and news pages. An address is taken only when the page ties it
 * to this school, never guessed:
 *
 *   - its domain carries a distinctive word of the school's name, or
 *   - the school's full name (every distinctive word) stands just before it, with no other address
 *     in between, so a directory listing many schools cannot lend one school's address to the next.
 *
 * Job boards, recruiters and social networks are never a school's address. Facebook and similar are
 * not read: their robots.txt refuses crawlers. Each school is searched once in 60 days
 * (data/email-search.jsonl, committed, school keys and dates only: the repo is public).
 *
 *   node --experimental-strip-types --no-warnings src/emailsearch.ts [--limit N]
 */

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { classifyEmail, extractEmails } from "./enrich/email.ts";

type DiscoveredEmail = ReturnType<typeof classifyEmail>;
import { distinctiveWords, searchKey, searchPages } from "./enrich/findsite.ts";
import { closeDb, getDb, getSchools, type SchoolRow } from "./store/db.ts";
import { buildRecipients } from "./export/recipients.ts";
import { targetCountries, isTargetCountry } from "./directoryconfig.ts";
import { scanOrder } from "./match/payswell.ts";
import { log } from "./core/logger.ts";

const OUT = "data/email-search.jsonl";
const RETRY_DAYS = 60;

/** Addresses that belong to whoever published the page, not to the school. */
const NOT_A_SCHOOL_ADDRESS =
  /@(?:[a-z0-9-]+\.)*(?:tes|teachaway|teacherhorizons|seekteachers|edvectus|schrole|searchassociates|tieonline|wishlistjobs|teast|linkedin|facebook|indeed|glassdoor|jobstreet|seek|reed|eteach|internationalschoolsdatabase|edarabia|example|sentry|wixpress|domain)\./i;

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9@.\s-]/g, " ");

/** The addresses a page ties to this school (see the header). */
export function addressesForSchool(name: string, url: string, text: string): DiscoveredEmail[] {
  const words = distinctiveWords(name);
  if (!words.length) return [];
  const flat = norm(text);
  const out: DiscoveredEmail[] = [];
  for (const e of extractEmails(text, url, "search")) {
    if (NOT_A_SCHOOL_ADDRESS.test(e.email)) continue;
    const domain = e.email.split("@")[1] ?? "";
    const onOwnDomain = words.some((w) => w.length >= 4 && domain.split(".")[0]!.includes(w));
    let named = false;
    for (let at = flat.indexOf(e.email); at >= 0 && !named; at = flat.indexOf(e.email, at + 1)) {
      const before = flat.slice(Math.max(0, at - 300), at);
      // Only what follows the last other address counts: that address's own school stands before it.
      const ownStretch = before.slice(before.lastIndexOf("@") + 1);
      named = words.every((w) => new RegExp(`\\b${w}\\b`).test(ownStretch));
    }
    if (onOwnDomain || named) out.push(classifyEmail(e.email, url, "search"));
  }
  return out;
}

interface Tried { key: string; at: string; found: boolean; url?: string }

async function main() {
  const args = process.argv.slice(2);
  const limit = Number(args[args.indexOf("--limit") + 1]) || 10;
  if (!searchKey()) return log.info("no SCRAPPER_SEARCH_KEY: the email search is skipped");
  const cutoff = new Date(Date.now() - RETRY_DAYS * 86_400_000).toISOString().slice(0, 10);
  const tried = new Set(
    (existsSync(OUT) ? readFileSync(OUT, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Tried) : [])
      .filter((t) => t.at >= cutoff).map((t) => t.key),
  );

  // Target schools no letter can reach: no address at all.
  const targets = targetCountries();
  const all = [...getSchools().values()].filter((s) => isTargetCountry(s.country, targets));
  const reached = new Set(buildRecipients(all).flatMap((r) => r.schools.map((s) => s.school_key)));
  const todo = all
    .filter((s) => !reached.has(s.school_key) && !tried.has(s.school_key) && distinctiveWords(s.name).length)
    .sort((a, b) => { const x = scanOrder(a), y = scanOrder(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; })
    .slice(0, limit);
  log.step(`Searching the web for an address: ${todo.length} schools (of ${all.length - reached.size} with none)`);

  const db = getDb();
  const save = db.prepare(
    `UPDATE schools SET career_email = COALESCE(career_email, ?), school_email = COALESCE(school_email, ?), provenance_json = ? WHERE school_key = ?`,
  );
  const today = new Date().toISOString().slice(0, 10);
  let found = 0;
  for (const s of todo as SchoolRow[]) {
    const where = [s.city, s.country].filter(Boolean).join(" ");
    const { pages, ok } = await searchPages(`"${s.name}" ${where} email recruitment teacher job`);
    if (!ok) continue; // a search that could not run says nothing: try again next run
    const hits = pages.flatMap((p) => addressesForSchool(s.name, p.url, p.text).map((e) => ({ ...e, page: p.url })));
    const best = hits.sort((a, b) => b.score - a.score)[0];
    if (best) {
      const career = best.kind === "careers" || best.kind === "hr" ? best.email : null;
      const prov = { ...(s.provenance_json ? JSON.parse(s.provenance_json) : {}), searchEmail: { source: `web search ${today}, published on ${best.page}` } };
      save.run(career, career ? null : best.email, JSON.stringify(prov), s.school_key);
      found++;
      log.info(`  found  ${s.name.slice(0, 50)}  (${best.kind}, ${new URL(best.page).hostname})`);
    }
    appendFileSync(OUT, JSON.stringify({ key: s.school_key, at: today, found: !!best, ...(best ? { url: best.page } : {}) }) + "\n");
  }
  closeDb();
  log.ok(`${found} of ${todo.length} schools got an address from the web`);
}

if (process.argv[1]?.endsWith("emailsearch.ts")) await main();
