/**
 * Reads each school's own site for faith wording, so a religious school with a neutral name is still left out
 * (Leo, 2026-12-15: "delete all the religious schools because i am atheist").
 *
 * Reads the home page and up to three about/ethos pages. A school is marked religious on one strong phrase
 * ("Christian school", "Islamic values", "faith-based"…) or on three different faith words. The result memo
 * data/faith-scan.jsonl holds school keys, terms and dates only, so it is safe in the public repo.
 * A site that cannot be read leaves the school in: the name check still applies, and nothing is guessed.
 */

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fetchText, mapLimit } from "./core/http.ts";
import { htmlToText } from "./core/text.ts";
import { log } from "./core/logger.ts";
import { isNeverFetch } from "./enrich/social.ts";
import { closeDb, getSchools } from "./store/db.ts";
import { buildRecipients } from "./export/recipients.ts";
import { writtenRecently } from "./export/readyqueue.ts";
import { isTargetCountry, targetCountries } from "./directoryconfig.ts";
import { scanOrder } from "./match/payswell.ts";
import { loadFxRates } from "./enrich/fx.ts";

export const FAITH_PATH = join(process.cwd(), "data", "faith-scan.jsonl");
const RESCAN_DAYS = 120;

/** One of these is enough: the school says what it is. */
const STRONG =
  /\b(?:(?:christian|catholic|islamic|muslim|buddhist|jewish|hindu|lutheran|baptist|adventist|anglican|methodist|evangelical|biblical|bible-based|faith-based|church-affiliated) (?:school|ethos|values|education|community|heritage|tradition|worldview)|(?:based on|rooted in|grounded in|guided by|founded on|in the) (?:christian|catholic|islamic|biblical|gospel|buddhist) (?:values|principles|faith|tradition|teachings|ethos)|our (?:christian|catholic|islamic|faith|lord)|(?:daily|morning|weekly) (?:prayer|chapel|worship|devotion|assembly of prayer)|bible (?:class|study|lessons?|studies)|religious (?:education|instruction|studies) (?:is )?(?:compulsory|mandatory)|jesus christ|quran|holy (?:mass|bible)|salvation|evangeli[sz]e|spiritual formation)\b/i;
/** Weaker words: three different ones on a school's own pages count. */
const WEAK = ["christ", "jesus", "god", "prayer", "chapel", "church", "worship", "bible", "gospel", "faith", "catholic", "christian", "islam", "muslim", "mosque", "buddha", "scripture", "pastor", "ministry"];

export type Faith = { key: string; religious: boolean; terms: string[]; pages: number; at: string };

/** Pure: does this page text show a religious school? Returns the terms that decided it. */
export function faithTerms(text: string): string[] {
  const strong = text.match(STRONG);
  if (strong) return [strong[0].toLowerCase()];
  const hits = WEAK.filter((w) => new RegExp(`\\b${w}\\b`, "i").test(text));
  return hits.length >= 3 ? hits : [];
}

/** The school keys the scan marked religious (latest line per school wins). */
export function loadFaith(path = FAITH_PATH): Set<string> {
  const last = new Map<string, boolean>();
  if (existsSync(path)) for (const l of readFileSync(path, "utf8").split("\n")) {
    if (!l) continue;
    try { const r = JSON.parse(l) as Faith; last.set(r.key, r.religious); } catch { /* torn line */ }
  }
  return new Set([...last].filter(([, v]) => v).map(([k]) => k));
}

const ABOUT = /about|ethos|mission|values|faith|who-we-are|our-school|philosophy|history|vision|welcome/i;

async function scan(key: string, website: string): Promise<Faith> {
  const out: Faith = { key, religious: false, terms: [], pages: 0, at: new Date().toISOString().slice(0, 10) };
  const home = await fetchText(website, { soft: true, retries: 0, timeoutMs: 15_000 });
  if (!home) return out;
  const pages = [home];
  const seen = new Set<string>([website]);
  for (const m of home.matchAll(/href=["']([^"'#]+)["']/gi)) {
    if (pages.length >= 4) break;
    try {
      const u = new URL(m[1]!, website);
      if (u.hostname !== new URL(website).hostname || seen.has(u.href) || !ABOUT.test(u.pathname)) continue;
      seen.add(u.href);
      const h = await fetchText(u.href, { soft: true, retries: 0, timeoutMs: 15_000 });
      if (h) pages.push(h);
    } catch { /* bad link */ }
  }
  out.pages = pages.length;
  out.terms = faithTerms(pages.map((h) => htmlToText(h).replace(/\s+/g, " ").slice(0, 150_000)).join(" "));
  out.religious = out.terms.length > 0;
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const limit = Number(args[args.indexOf("--limit") + 1]) || 300;
  const cutoff = new Date(Date.now() - RESCAN_DAYS * 86_400_000).toISOString().slice(0, 10);
  const seen = new Set<string>();
  if (existsSync(FAITH_PATH)) for (const l of readFileSync(FAITH_PATH, "utf8").split("\n")) {
    if (!l) continue;
    try { const r = JSON.parse(l) as Faith; if (r.at >= cutoff) seen.add(r.key); } catch { /* torn line */ }
  }
  await loadFxRates();
  const targets = targetCountries();
  const all = getSchools();
  const want = new Map<string, ReturnType<typeof all.get>>();
  for (const r of buildRecipients([...all.values()])) {
    if (writtenRecently(r) || r.skipped) continue;
    for (const s of r.schools) {
      const row = all.get(s.school_key);
      if (row?.website && !isNeverFetch(row.website) && !seen.has(s.school_key) && isTargetCountry(row.country, targets)) want.set(s.school_key, row);
    }
  }
  const todo = [...want.values()].filter((s): s is NonNullable<typeof s> => !!s)
    .sort((a, b) => { const x = scanOrder(a), y = scanOrder(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; })
    .slice(0, limit);
  closeDb();
  log.step(`${todo.length} school sites to read for faith wording, of ${want.size} not read in ${RESCAN_DAYS} days`);
  let n = 0, found = 0;
  await mapLimit(todo, 6, async (s) => {
    const r = await scan(s.school_key, s.website!).catch((): Faith => ({ key: s.school_key, religious: false, terms: [], pages: 0, at: new Date().toISOString().slice(0, 10) }));
    appendFileSync(FAITH_PATH, JSON.stringify(r) + "\n");
    if (r.religious) found++;
    if (++n % 50 === 0) log.plain(`  ${n}/${todo.length}`);
  });
  log.ok(`${todo.length} read, ${found} religious`);
}

// Run only as a script, so the tests can import faithTerms.
if (process.argv[1]?.endsWith("faithscan.ts")) await main();
