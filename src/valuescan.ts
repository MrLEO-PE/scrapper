/**
 * The school's own mission, vision or values, for every school whose letter still lacks one.
 *
 *   node --experimental-strip-types --no-warnings src/valuescan.ts [--limit N]
 *
 * Reads the home page and up to six "about / mission / values" pages on the school's own site,
 * and keeps the sentence that follows a "Mission", "Vision" or "Values" heading when it has the
 * shape import-facts accepts. Nothing is paraphrased: the CSV it writes to data/facts-inbox/ goes
 * through import-facts, which checks every quote word for word on its page again before use.
 *
 * Runs daily in the scrape workflow, a batch at a time, in this order: schools that can pay
 * well first, then China, Vietnam, Malaysia, Indonesia and the other target countries.
 * data/values-scan.jsonl remembers who was read; a school with nothing found is read again
 * after RESCAN_DAYS, and one whose letter is ready drops out on its own.
 */

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { fetchText, mapLimit } from "./core/http.ts";
import { htmlToText } from "./core/text.ts";
import { log } from "./core/logger.ts";
import { isNeverFetch } from "./enrich/social.ts";
import { closeDb, getSchools, type SchoolRow } from "./store/db.ts";
import { buildRecipients } from "./export/recipients.ts";
import { notReadyReason } from "./export/readyqueue.ts";
import { plausibleValue } from "./export/hooktrust.ts";
import { isTargetCountry, targetCountries } from "./directoryconfig.ts";
import { salaryToUsdAverage } from "./enrich/salary.ts";
import { loadFxRates, toUsd } from "./enrich/fx.ts";

const OUT = "data/values-scan.jsonl";
const RESCAN_DAYS = 60;
const LINK = /mission|vision|value|ethos|philosoph|about|who-?we-?are|guiding|statement|our-?school|welcome/i;
const HEAD = /\b(mission|vision|values|core values|ethos)(?: statement)?\b/gi;
/** Your order after the well-paying schools; every other target country follows. */
const FIRST_COUNTRIES = ["china", "vietnam", "malaysia", "indonesia"];
/** About 3,000 USD a month. An advertised figure may be gross; that is the best evidence there is. */
const WELL_PAID_USD_YEAR = 36_000;
/**
 * Where no salary is published, top yearly tuition stands in for what a school can pay.
 * shortcut: a rule of thumb, not a fact about any school (it orders the work, it is never
 * written in a letter); replace it when enough schools publish salaries to calibrate it.
 */
const HIGH_FEE_USD_YEAR = 20_000;

interface Found { key: string; type: string; quote: string; url: string }
/** v 2: the careers page was read too, for schools with no value line. A school read before that is read once more. */
interface Result { key: string; found: Found | null; pages: number; at?: string; v?: number }

type Money = Pick<SchoolRow, "salary_json" | "salary_basis" | "fee_high" | "fee_currency">;

/** A published salary of about 3,000 USD a month or more, or failing one, top fees of 20,000 USD a year. */
export function paysWell(s: Money): boolean {
  if (s.salary_json && /^(?:advert|advert-text|job-pack|school-site)$/.test(s.salary_basis ?? "")) {
    try {
      const usd = salaryToUsdAverage(JSON.parse(s.salary_json));
      if (usd != null) return usd >= WELL_PAID_USD_YEAR;
    } catch { /* unreadable figure: fall back to fees */ }
  }
  const fee = s.fee_high ? toUsd(s.fee_high, s.fee_currency) : null;
  return fee != null && fee >= HIGH_FEE_USD_YEAR;
}

/** Sort key: well-paying first, then your country order, then the dearest school first. */
export function scanOrder(s: Money & { country: string | null }): [number, number, number] {
  const c = FIRST_COUNTRIES.indexOf((s.country ?? "").trim().toLowerCase());
  const fee = s.fee_high ? toUsd(s.fee_high, s.fee_currency) ?? 0 : 0;
  return [paysWell(s) ? 0 : 1, c < 0 ? FIRST_COUNTRIES.length : c, -fee];
}

/** The sentence after a Mission / Vision / Values heading, when import-facts would take it; else null. */
export function valueAfterHeading(text: string): { type: string; quote: string } | null {
  const order = ["mission", "vision", "values"];
  let best: { type: string; quote: string } | null = null;
  for (const h of text.matchAll(HEAD)) {
    // A heading, not "personal values" mid-sentence: capitalised, or "our mission".
    if (!/^[A-Z]/.test(h[1]!) && !/\bour\s$/i.test(text.slice(Math.max(0, h.index! - 4), h.index!))) continue;
    const type = /values|ethos/i.test(h[1]!) ? "values" : h[1]!.toLowerCase();
    const raw = text.slice(h.index! + h[0].length, h.index! + h[0].length + 220).replace(/^\s*(?:&|and)\s*(?:vision|values|mission)\b/i, "");
    // "Our mission is to…" or "Mission: to…" leads into the statement; "Vision to life and…" does not.
    const led = /^\s*(?:[:–—-]|(?:is|are)\s)/i.test(raw);
    const after = raw.replace(/^[\s:–—-]+/, "").replace(/^(?:is|are)\s+(?=to\b|that\b)/i, "");
    const end = /[.!?](?:\s|$)/.exec(after);
    if (!end || after[end.index - 1] === "." || (/^to\s/.test(after) && !led)) continue;
    const quote = after.slice(0, end.index).trim();
    if (!goodQuote(quote)) continue;
    if (!best || order.indexOf(type) < order.indexOf(best.type)) best = { type, quote };
  }
  return best;
}

/** A whole sentence of the school's own, in the shape import-facts accepts; not a menu, an advert or a fragment. */
export function goodQuote(quote: string): boolean {
  if (!plausibleValue(quote)) return false;
  const words = quote.split(/\s+/);
  if (words.length < 4 || words.length > 22 || quote.length < 15 || quote.length > 140) return false;
  // Menus, separators, the heading word again, or an advert to parents ("your child…").
  if (/[•|©>»«{}<\\/]|\b(?:mission|vision|click|read more|learn more|cookie|copyright|menu|your|enrol\w*|apply)\b/i.test(quote)) return false;
  if (words.filter((w) => /^[A-Z]/.test(w)).length > words.length / 2) return false;
  // A sentence start, not the tail of one (", Integrity…", "of integrity…"), and no shouted motto in front.
  if (!/^(?:[A-Z]|to\s)/.test(quote) || words.filter((w) => /^[A-Z]{2,}\W*$/.test(w)).length > 1) return false;
  // A label run into its sentence ("Love Treat everyone…", "Respect Fostering…", "First Choice of…").
  if (/^[A-Z]/.test(words[1] ?? "") && !/^(?:A|An)$/.test(words[0]!)) return false;
  // A heading run into the next sentence ("Our reason for being To empower…").
  if (/[a-z,]\s(?:To|We|Our|In|This|It|They)\s[a-z]/.test(quote)) return false;
  if (/^I\b|^(?:we|our)\s+(?:team|staff|school)\s+(?:is|are)\s+(?:located|open)/i.test(quote)) return false;
  // A head count or a grade range is a fact about the school, not what it stands for ("home to 550 students…").
  if (/\d/.test(quote)) return false;
  // A link's teaser, not the statement ("Discover the core principles that guide…").
  if (/^(?:Discover|Explore|Learn|Find|Meet|Join|Read|See|Take|Visit|Unlock|Book|Watch|Check)\b/.test(quote)) return false;
  return !/[㐀-鿿À-ÿ]/.test(quote);
}

function links(html: string, base: string): string[] {
  const host = new URL(base).hostname.replace(/^www\./, "");
  const out = new Set<string>();
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]{0,120}?)<\/a>/gi)) {
    let u: URL;
    try { u = new URL(m[1]!, base); } catch { continue; }
    if (!/^https?:$/.test(u.protocol) || u.hostname.replace(/^www\./, "") !== host) continue;
    if (/\.(?:pdf|jpe?g|png|gif|docx?|xlsx?|zip)$/i.test(u.pathname) || isNeverFetch(u.href)) continue;
    if (!LINK.test(u.pathname + " " + htmlToText(m[2]!))) continue;
    u.hash = "";
    out.add(u.href);
  }
  // Mission / values pages first: they hold the statement; "about" pages only sometimes.
  return [...out].sort((a, b) => Number(/mission|vision|value|ethos|philosoph/i.test(b)) - Number(/mission|vision|value|ethos|philosoph/i.test(a))).slice(0, 6);
}

const SEEK = /\bwe (?:are )?(?:always |continually |constantly |actively )?(?:look(?:ing)? for|seek(?:ing)?|search(?:ing)? for|want|recruit(?:ing)?|hire|hiring|value)\b[^.!?]{0,40}?\b(?:teachers|educators|staff|people|colleagues|professionals|individuals)\b/i;

/**
 * What the school's careers page says it looks for in teachers, as one whole sentence of its own:
 * it opens "We…" (or "At X, we…"), names the teachers it wants, and is not addressed to "you".
 */
export function seeksLine(text: string): string | null {
  for (const raw of text.split(/(?<=[.!?])\s+/)) {
    const s = raw.trim().replace(/[.!?]+$/, "");
    if (!SEEK.test(s) || !/^(?:At [^,]{2,60}, )?we\b/i.test(s)) continue;
    const words = s.split(/\s+/);
    if (words.length < 6 || words.length > 30 || s.length < 30 || s.length > 220) continue;
    if (/[•|©<>{}“”"]|\b(?:TEFL|TESOL|ESL|EFL|English teachers?|you|your|click|apply|salary|visa)\b/i.test(s)) continue;
    if (/[㐀-鿿À-ÿ]/.test(s)) continue;
    return s;
  }
  return null;
}

const CAREERS = /careers?|join-?us|join-?our|work-?with-?us|work-?at|vacanc|recruit|employment|opportunit/i;

async function scan(key: string, website: string, careersUrl: string | null): Promise<Result> {
  const res: Result = { key, found: null, pages: 0, v: 2 };
  const home = await fetchText(website, { soft: true, retries: 0, timeoutMs: 15_000 });
  if (!home) return res;
  const pages: [string, string][] = [[website, home]];
  for (const u of links(home, website)) {
    const h = await fetchText(u, { soft: true, retries: 0, timeoutMs: 15_000 });
    if (h) pages.push([u, h]);
  }
  res.pages = pages.length;
  const order = ["mission", "vision", "values"];
  for (const [url, html] of pages) {
    const v = valueAfterHeading(htmlToText(html).replace(/\s+/g, " ").slice(0, 200_000));
    if (v && (!res.found || order.indexOf(v.type) < order.indexOf(res.found.type))) res.found = { key, ...v, url };
  }
  if (res.found) return res;
  // No value line: what the careers page says the school looks for in teachers.
  const careers = new Set<string>(careersUrl ? [careersUrl] : []);
  for (const m of home.matchAll(/href=["']([^"'#]+)["']/gi)) {
    try { const u = new URL(m[1]!, website); if (u.hostname === new URL(website).hostname && CAREERS.test(u.pathname)) careers.add(u.href); } catch { /* bad link */ }
    if (careers.size >= 3) break;
  }
  for (const u of careers) {
    const h = pages.find(([p]) => p === u)?.[1] ?? (await fetchText(u, { soft: true, retries: 0, timeoutMs: 15_000 }));
    const line = h ? seeksLine(htmlToText(h).replace(/\s+/g, " ").slice(0, 200_000)) : null;
    if (line) { res.found = { key, type: "seeks", quote: line, url: u }; break; }
  }
  return res;
}

async function main() {
  const args = process.argv.slice(2);
  const limit = Number(args[args.indexOf("--limit") + 1]) || Infinity;
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const cutoff = new Date(now.getTime() - RESCAN_DAYS * 86_400_000).toISOString().slice(0, 10);
  const history = existsSync(OUT) ? readFileSync(OUT, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Result) : [];
  // Lines from the first run carry no date; they were read on 2026-12-06.
  const done = new Set(history.filter((r) => (r.at ?? "2026-12-06") >= cutoff && (r.v ?? 1) >= 2).map((r) => r.key));

  // Only schools in your countries whose letter waits for a fact: no point re-reading the others.
  await loadFxRates();
  const targets = targetCountries();
  const all = getSchools();
  const want = new Map<string, SchoolRow>();
  for (const r of buildRecipients([...all.values()])) {
    const why = notReadyReason(r) ?? "";
    if (r.lastSent || r.skipped || !/^(?:no fact held|no value line)/.test(why)) continue;
    for (const s of r.schools) {
      const row = all.get(s.school_key);
      if (row?.website && !isNeverFetch(row.website) && !done.has(s.school_key) && isTargetCountry(row.country, targets)) want.set(s.school_key, row);
    }
  }
  const order = (s: SchoolRow) => scanOrder(s);
  const todo = [...want.values()].sort((a, b) => { const x = order(a), y = order(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; }).slice(0, limit);
  // The reading takes a while; holding jobs.db open that long blocks git pulls.
  closeDb();
  log.step(`${todo.length} schools to read (${todo.filter(paysWell).length} paying well), of ${want.size} waiting for a value line`);
  const fresh: Result[] = [];
  let n = 0;
  await mapLimit(todo, 6, async (s) => {
    const r: Result = { ...(await scan(s.school_key, s.website!, s.careers_url).catch((): Result => ({ key: s.school_key, found: null, pages: 0, v: 2 }))), at: today };
    appendFileSync(OUT, JSON.stringify(r) + "\n");
    fresh.push(r);
    if (++n % 25 === 0) log.plain(`  ${n}/${todo.length}`);
  });

  // The same sentence on two schools is a group's or a template's, not this school's own.
  const schoolsSaying = new Map<string, Set<string>>();
  for (const r of [...history, ...fresh]) if (r.found) schoolsSaying.set(r.found.quote, (schoolsSaying.get(r.found.quote) ?? new Set()).add(r.key));
  const rows = fresh.map((r) => r.found).filter((f): f is Found => !!f && schoolsSaying.get(f.quote)!.size === 1);
  if (!rows.length) return log.ok(`${fresh.length} read, no new value line`);
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  // One file per run (three a day in term time), so a run never overwrites one waiting to be imported.
  const path = `data/facts-inbox/values-${now.toISOString().slice(0, 16).replace(/[-:T]/g, "")}.csv`;
  writeFileSync(path, ["school_key,type,quote,url", ...rows.map((f) => [f.key, f.type, f.quote, f.url].map(q).join(","))].join("\n") + "\n", "utf8");
  log.ok(`${fresh.length} read, ${rows.length} value lines -> ${path}  (import-facts checks each one again)`);
}

// Run only as a script, so the tests can import valueAfterHeading.
if (process.argv[1]?.endsWith("valuescan.ts")) await main();
