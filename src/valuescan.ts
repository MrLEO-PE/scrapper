/**
 * The school's own mission, vision or values, for every school whose letter still lacks one.
 *
 *   node --experimental-strip-types --no-warnings src/valuescan.ts [--limit N]
 *
 * Reads the home page and up to six "about / mission / values" pages on the school's own site,
 * and keeps the sentence that follows a "Mission", "Vision" or "Values" heading when it has the
 * shape import-facts accepts. Nothing is paraphrased: the CSV it writes to data/facts-inbox/ goes
 * through import-facts, which checks every quote word for word on its page again before use.
 * Resumable: results append to data/values-scan.jsonl.
 */

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { fetchText, mapLimit } from "./core/http.ts";
import { htmlToText } from "./core/text.ts";
import { log } from "./core/logger.ts";
import { isNeverFetch } from "./enrich/social.ts";
import { closeDb, getSchools } from "./store/db.ts";
import { buildRecipients } from "./export/recipients.ts";
import { notReadyReason } from "./export/readyqueue.ts";

const OUT = "data/values-scan.jsonl";
const LINK = /mission|vision|value|ethos|philosoph|about|who-?we-?are|guiding|statement|our-?school|welcome/i;
const HEAD = /\b(mission|vision|values|core values|ethos)(?: statement)?\b/gi;

interface Found { key: string; type: string; quote: string; url: string }
interface Result { key: string; found: Found | null; pages: number }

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
    const words = quote.split(/\s+/);
    if (words.length < 4 || words.length > 22 || quote.length < 15 || quote.length > 140) continue;
    // Menus and headings run together: many capitalised words, separators, or the heading word again.
    // Menus and adverts to parents ("your child…") are not the school stating what it stands for.
    if (/[•|©>»«{}<\\/]|\b(?:mission|vision|click|read more|learn more|cookie|copyright|menu|your|enrol\w*|apply)\b/i.test(quote)) continue;
    if (words.filter((w) => /^[A-Z]/.test(w)).length > words.length / 2) continue;
    // A sentence start, not the tail of one (", Integrity…", "of integrity…"), and no shouted motto in front.
    if (!/^(?:[A-Z]|to\s)/.test(quote) || words.filter((w) => /^[A-Z]{2,}\W*$/.test(w)).length > 1) continue;
    if (/^I\b|^(?:we|our)\s+(?:team|staff|school)\s+(?:is|are)\s+(?:located|open)/i.test(quote)) continue;
    if (/[㐀-鿿À-ÿ]/.test(quote)) continue;
    if (!best || order.indexOf(type) < order.indexOf(best.type)) best = { type, quote };
  }
  return best;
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

async function scan(key: string, website: string): Promise<Result> {
  const res: Result = { key, found: null, pages: 0 };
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
  return res;
}

async function main() {
  const args = process.argv.slice(2);
  const limit = Number(args[args.indexOf("--limit") + 1]) || Infinity;
  const done = new Set<string>();
  if (existsSync(OUT)) for (const l of readFileSync(OUT, "utf8").split("\n")) if (l) done.add((JSON.parse(l) as Result).key);

  // Only schools whose letter waits for a fact: no point re-reading the others.
  const all = getSchools();
  const want = new Map<string, string>();
  for (const r of buildRecipients([...all.values()])) {
    const why = notReadyReason(r) ?? "";
    if (r.lastSent || r.skipped || !/^(?:no fact held|no value line)/.test(why)) continue;
    for (const s of r.schools) {
      const w = all.get(s.school_key)?.website;
      if (w && !isNeverFetch(w) && !done.has(s.school_key)) want.set(s.school_key, w);
    }
  }
  const todo = [...want].slice(0, limit);
  // The reading takes an hour or more; holding jobs.db open that long blocks git pulls.
  closeDb();
  log.step(`${todo.length} schools to read for a mission, vision or values line`);
  let n = 0;
  await mapLimit(todo, 6, async ([key, website]) => {
    const r = await scan(key, website).catch((): Result => ({ key, found: null, pages: 0 }));
    appendFileSync(OUT, JSON.stringify(r) + "\n");
    if (++n % 25 === 0) log.plain(`  ${n}/${todo.length}`);
  });

  const found = readFileSync(OUT, "utf8").split("\n").filter(Boolean).map((l) => (JSON.parse(l) as Result).found).filter((f): f is Found => !!f);
  // The same sentence on two schools is a group's or a template's, not this school's own.
  const seen = new Map<string, number>();
  for (const f of found) seen.set(f.quote, (seen.get(f.quote) ?? 0) + 1);
  const rows = found.filter((f) => seen.get(f.quote) === 1);
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const path = `data/facts-inbox/values-${new Date().toISOString().slice(0, 10)}.csv`;
  writeFileSync(path, ["school_key,type,quote,url", ...rows.map((f) => [f.key, f.type, f.quote, f.url].map(q).join(","))].join("\n") + "\n", "utf8");
  log.ok(`${found.length} found, ${rows.length} unique -> ${path}  (import-facts checks each one again)`);
}

// Run only as a script, so the tests can import valueAfterHeading.
if (process.argv[1]?.endsWith("valuescan.ts")) await main();
