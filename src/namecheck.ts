/**
 * Re-reads a school's own site before its confirmed head's name is used again (Leo, 2026-12-15): heads change in
 * January and August. The home page and up to four team, leadership or about pages are read; if the surname is on
 * none of them, that reading says "not seen". After two "not seen" readings in a row the name is dropped
 * (src/export/verifiednames.ts, goneNames) and the letter greets "Dear Principal and the HR Team".
 *
 * A site that cannot be read writes nothing, so a down website never costs a name. A site that shows its staff only
 * through scripts reads as "not seen" and loses the name too; the neutral greeting is the safe side of that.
 * The memo data/name-check.jsonl holds school keys, the confirmed name and dates.
 */

import { appendFileSync } from "node:fs";
import { fetchText, mapLimit } from "./core/http.ts";
import { htmlToText } from "./core/text.ts";
import { log } from "./core/logger.ts";
import { isNeverFetch } from "./enrich/social.ts";
import { closeDb, getSchools } from "./store/db.ts";
import { isTargetCountry, targetCountries } from "./directoryconfig.ts";
import { loadVerified, loadNameChecks, NAME_CHECK_PATH, goneNames, type NameCheck } from "./export/verifiednames.ts";

const RECHECK_DAYS = 30;
const TEAM = /team|staff|leader|principal|head|about|people|contact|governance|management|administration|our-school|welcome/i;

/** Pure: the surname of "Mr. Andrew J. Bowers", lower case, or null when there is none worth looking for. */
export function surnameOf(name: string): string | null {
  const parts = name.replace(/\b(?:mr|mrs|ms|miss|dr|prof|sir|madam|mme|monsieur)\b\.?/gi, " ").split(/[\s,]+/).filter((p) => p.replace(/\./g, "").length >= 2);
  const last = parts[parts.length - 1]?.replace(/[^\p{L}'-]/gu, "").toLowerCase();
  return last && last.length >= 3 ? last : null;
}

/** Pure: whether the page text carries the surname as a word of its own. */
export function showsName(text: string, name: string): boolean {
  const s = surnameOf(name);
  return !!s && new RegExp(`(?:^|[^\\p{L}])${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^\\p{L}])`, "iu").test(text);
}

async function read(website: string): Promise<string[] | null> {
  const home = await fetchText(website, { soft: true, retries: 0, timeoutMs: 15_000 });
  if (!home) return null;
  const pages = [home];
  const seen = new Set<string>([website]);
  for (const m of home.matchAll(/href=["']([^"'#]+)["']/gi)) {
    if (pages.length >= 5) break;
    try {
      const u = new URL(m[1]!, website);
      if (u.hostname !== new URL(website).hostname || seen.has(u.href) || !TEAM.test(u.pathname)) continue;
      seen.add(u.href);
      const h = await fetchText(u.href, { soft: true, retries: 0, timeoutMs: 15_000 });
      if (h) pages.push(h);
    } catch { /* bad link */ }
  }
  return pages.map((h) => htmlToText(h).replace(/\s+/g, " ").slice(0, 150_000));
}

async function main() {
  const args = process.argv.slice(2);
  const limit = Number(args[args.indexOf("--limit") + 1]) || 200;
  const today = new Date().toISOString().slice(0, 10);
  const cutoff = new Date(Date.now() - RECHECK_DAYS * 86_400_000).toISOString().slice(0, 10);
  const checks = loadNameChecks();
  const gone = goneNames(checks);
  const last = new Map<string, NameCheck>();
  for (const c of checks) last.set(c.key + "|" + c.name, c);
  const all = getSchools();
  const targets = targetCountries();
  const todo = Object.entries(loadVerified())
    .map(([key, v]) => ({ key, name: v.name, row: all.get(key) }))
    .filter((x) => x.row?.website && !isNeverFetch(x.row.website) && isTargetCountry(x.row.country, targets) && !gone.has(x.key + "|" + x.name) && surnameOf(x.name))
    .filter((x) => { const c = last.get(x.key + "|" + x.name); return !c || (c.seen ? c.at < cutoff : c.at < today); })
    // A name that was not seen last time is read again first: two misses in a row settle it.
    .sort((a, b) => Number(last.get(b.key + "|" + b.name)?.seen === false) - Number(last.get(a.key + "|" + a.name)?.seen === false))
    .slice(0, limit);
  closeDb();
  log.step(`${todo.length} head names to look for on the schools' own sites`);
  let n = 0, missing = 0;
  await mapLimit(todo, 6, async (x) => {
    const pages = await read(x.row!.website!).catch(() => null);
    if (!pages) return;
    const seen = pages.some((t) => showsName(t, x.name));
    if (!seen) missing++;
    appendFileSync(NAME_CHECK_PATH, JSON.stringify({ key: x.key, name: x.name, seen, at: today } satisfies NameCheck) + "\n");
    if (++n % 50 === 0) log.plain(`  ${n}/${todo.length}`);
  });
  log.ok(`${n} sites read, ${missing} did not show the confirmed name`);
}

if (process.argv[1]?.endsWith("namecheck.ts")) await main();
