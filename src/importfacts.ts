/**
 * Facts gathered by hand (Cowork / Claude.ai) → school_hook, only when they can be said back to a
 * school as a true sentence.
 *
 * The collector hands over whole quotes, often in another language or about a group, and a letter
 * needs a short phrase ("is accredited by WASC"). So nothing is paraphrased: a quote is accepted
 * only if it matches one of the shapes below AND its text is found on the page it cites. Anything
 * else goes to the report for a person to look at.
 *
 *   npm run import-facts -- <facts-found-1.csv> ...  [--apply]
 */

import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { fetchText } from "./core/http.ts";
import { htmlToText } from "./core/text.ts";
import { log } from "./core/logger.ts";
import { closeDb, getDb } from "./store/db.ts";

/** scanned: the row came from the values scan (values-*.csv), which read the quote off that page itself. */
interface Row { key: string; type: string; quote: string; url: string; scanned: boolean }

/** RFC-4180-ish: quoted fields may hold commas, doubled quotes and newlines. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((f) => f !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f !== "")) rows.push(row);
  return rows;
}

const ORGS: [RegExp, string][] = [
  [/\bWASC\b/, "WASC"],
  [/\bCognia\b/i, "Cognia"],
  [/\bNEASC\b/, "NEASC"],
  [/\bCIS\b|Council of International Schools/, "the Council of International Schools"],
];

const GENERIC = /^(?:international|school|academy|college|the|of|and|for|in|at|christian|british|american|primary|secondary|high|private|preparatory|world|day|boarding|state|public|independent|catholic|national|local|new|first|our|every|each|german|french|baccalaureate|cambridge|council|diploma|programme|primary|years)$/i;

/** A quote that names some other school ("Yantai Huasheng International School…") says nothing about this one. */
function namesAnotherSchool(quote: string, schoolName: string): boolean {
  const mine = new Set(schoolName.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2 && !GENERIC.test(w)));
  for (const m of quote.matchAll(/((?:[A-Z][\w'\u2019-]+ )+)(?:International )?(?:School|Academy|College)\b/g)) {
    const words = m[1]!.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2 && !GENERIC.test(w));
    if (words.length && !words.some((w) => mine.has(w))) return true;
  }
  return false;
}

/** The phrase that follows the school's name in the letter, or null when the quote does not earn one. */
export function shapeFact(quote: string, schoolName: string): string | null {
  // Not English: a letter in English must not quote a language the reader may not share.
  if (/[㐀-鿿À-ÿ]/.test(quote)) return null;
  if (/\b(?:candidate|pending|seeking|applying)\b/i.test(quote)) return null;
  // A tutoring or language centre is not a school a PE letter can be written to.
  if (/\b(?:english|language|tutor\w*|learning cent(?:re|er)|recruit\w*|consult\w*|agency)\b/i.test(schoolName)) return null;
  if (namesAnotherSchool(quote, schoolName)) return null;

  // "Accredited Member (WASC) Status by COBIS" does not say who accredited whom.
  if (/COBIS/i.test(quote)) return null;
  const accredited = /accredit/i.test(quote) ? ORGS.find(([re]) => re.test(quote)) : undefined;
  if (accredited) return `is accredited by ${accredited[1]}`;

  if (/\b(?:IB|International Baccalaureate) world school\b/i.test(quote)) return "is an IB World School";

  const founded = /\b(founded|established)\b[^.]{0,30}?\b((?:18|19|20)\d{2})\b/i.exec(quote);
  if (founded) {
    // "Founded in 1999, Seadragon Education…" was a recruiter. The subject has to be a school.
    const operator = /education|consult|recruit|group|network|agency/i.test(schoolName);
    const nameWords = schoolName.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3 && !/school|international|academy|college|education/.test(w));
    const aboutSchool = /\b(?:school|academy|college|campus)\b/i.test(quote) || nameWords.some((w) => quote.toLowerCase().includes(w));
    if (aboutSchool && !(operator && !/\b(?:school|academy|college)\b/i.test(quote))) {
      return `was ${founded[1]!.toLowerCase()} in ${founded[2]}`;
    }
  }
  return null;
}

const norm = (s: string) =>
  s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").replace(/[\s.…]+$/, "").trim();

/** Whether the quote is on the page; null when the page would not load from here. */
async function onPage(url: string, quote: string): Promise<boolean | null> {
  const html = await fetchText(url, { retries: 1, soft: true, timeoutMs: 15000, label: `fact ${url}` });
  return html ? norm(htmlToText(html)).includes(norm(quote)) : null;
}

/**
 * The quote is on its page. Many school sites refuse GitHub's servers; a values-scan row whose page
 * will not load here was still read word for word off that page by the scan, so it counts as checked.
 * A page that loads without the quote is rejected either way.
 */
async function checked(r: Row, text: string): Promise<boolean> {
  return (await onPage(r.url, text)) ?? r.scanned;
}

export async function importFacts(files: string[], apply: boolean): Promise<void> {
  const rows: Row[] = files.flatMap((f) =>
    parseCsv(readFileSync(f, "utf8")).slice(1).map(([key, type, quote, url]) => ({ key: key ?? "", type: type ?? "", quote: quote ?? "", url: url ?? "", scanned: basename(f).startsWith("values-") })));
  const db = getDb();
  db.exec("PRAGMA busy_timeout = 30000");
  const school = db.prepare("SELECT name, school_hook, pe_hook, provenance_json FROM schools WHERE school_key = ?");
  // A value the school states itself outranks an accreditation or a founding year, so it replaces them.
  const override = db.prepare("UPDATE schools SET school_hook = ?, provenance_json = ? WHERE school_key = ?");
  const write = db.prepare("UPDATE schools SET school_hook = ?, provenance_json = ? WHERE school_key = ? AND COALESCE(school_hook,'') = ''");
  // A league replaces a weaker PE fact; the check before it keeps any league or sports programme.
  const writePe = db.prepare("UPDATE schools SET pe_hook = ?, provenance_json = ? WHERE school_key = ?");

  const report: string[] = ["status,school_key,hook,reason,quote,url"];
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const counts: Record<string, number> = {};
  const done = new Set<string>();

  for (const r of rows) {
    const note = (status: string, hook: string, reason: string) => {
      counts[status] = (counts[status] ?? 0) + 1;
      report.push([status, r.key, hook, reason, r.quote, r.url].map(q).join(","));
    };
    // Cowork writes the country slug hyphenated ("south-korea"); the key holds a space.
    const key = school.get(r.key) ? r.key : (([name, country]) => (country === undefined ? name! : `${name}|${country.replace(/-/g, " ")}`))(r.key.split("|"));
    r.key = key;
    const s = school.get(r.key) as { name: string; school_hook: string | null; provenance_json: string | null } | undefined;
    if (!s) { note("rejected", "", "school_key not in the database"); continue; }
    if (r.type === "none") { note("skipped", "", "collector found nothing"); continue; }
    if (/^(?:mission|vision|values?)$/.test(r.type)) {
      // A value the school states itself, kept word for word between quote marks so nothing is paraphrased.
      const quote = r.quote.trim().replace(/[.\s]+$/, "");
      const words = quote.split(/\s+/).length;
      if (/[\u3400-\u9fff\u00c0-\u00ff]/.test(quote) || /\.\.\.|\u2026/.test(quote) || quote.length < 15 || quote.length > 140 || words < 4 || words > 22) { note("review", "", "value quote not English, cut off or too long/short"); continue; }
      // "states its mission as “Our mission is…”" repeats itself, and a tutoring centre is not a school to write to.
      if (/\b(?:mission|vision)\b/i.test(quote) || /\b(?:english|language|tutor\w*|learning cent(?:re|er)|recruit\w*|consult\w*|agency)\b/i.test(s.name)) { note("review", "", "quote repeats the word mission/vision, or not a school"); continue; }
      if (/^I\b/.test(quote)) { note("review", "", "a first-person pupil pledge, not the school speaking"); continue; }
      const kind = r.type === "mission" ? "mission" : r.type === "vision" ? "vision" : "values";
      const vhook = `states its ${kind} as “${quote}”`;
      if (!(await checked(r, quote))) { note("rejected", vhook, "quote not found on the cited page"); continue; }
      if (apply) {
        const prov = { ...(s.provenance_json ? JSON.parse(s.provenance_json) : {}), schoolHook: { confidence: 0.95, source: `school's own words, ${r.url}` } };
        override.run(vhook, JSON.stringify(prov), r.key);
      }
      done.add(r.key);
      note(apply ? "imported" : "would-import", vhook, "");
      log.plain(`  ${s.name}  ${vhook}`);
      continue;
    }
    if (r.type === "seeks") {
      // What the school's careers page says it looks for in teachers, word for word. A value line outranks it.
      const quote = r.quote.trim().replace(/[.\s]+$/, "");
      const words = quote.split(/\s+/).length;
      if (/[㐀-鿿À-ÿ]/.test(quote) || /\.\.\.|…|[“”"]/.test(quote) || quote.length < 30 || quote.length > 220 || words < 6 || words > 30) { note("review", "", "careers line not English, cut off or too long/short"); continue; }
      if (s.school_hook?.startsWith("states its")) { note("skipped", "", "school already has a value line"); continue; }
      const shook = `says on its careers page “${quote}”`;
      if (!(await checked(r, quote))) { note("rejected", shook, "quote not found on the cited page"); continue; }
      if (apply) {
        const prov = { ...(s.provenance_json ? JSON.parse(s.provenance_json) : {}), schoolHook: { confidence: 0.9, source: `school's careers page, ${r.url}` } };
        override.run(shook, JSON.stringify(prov), r.key);
      }
      done.add(r.key);
      note(apply ? "imported" : "would-import", shook, "");
      log.plain(`  ${s.name}  ${shook}`);
      continue;
    }
    if (r.type === "league") {
      // A sports league the school's teams play in, named exactly as on its own page.
      const name = r.quote.trim().replace(/^the\s+/i, "").replace(/[.\s]+$/, "");
      if (!/^[A-Z][A-Za-z&'’ -]{3,70}$/.test(name) || !/\b(?:league|conference|association|ACAMIS)\b/i.test(name) || /\b(?:academic|debate|model united|maths?|science|poetry|music|arts?)\b/i.test(name)) { note("review", "", "not a sports league name"); continue; }
      const phook = `competing in the ${name}`;
      // It replaces a weaker PE fact (a facility, a list of activities), never another league or sports programme.
      if (/^(?:competing in|your sports programme)/.test((s as { pe_hook?: string | null }).pe_hook ?? "")) { note("skipped", phook, "school already has a league or sports programme"); continue; }
      if (!(await checked(r, name))) { note("rejected", phook, "league not found on the cited page"); continue; }
      if (apply) {
        const prov = { ...(s.provenance_json ? JSON.parse(s.provenance_json) : {}), peHook: { confidence: 0.9, source: `school's own page, ${r.url}` } };
        writePe.run(phook, JSON.stringify(prov), r.key);
      }
      note(apply ? "imported" : "would-import", phook, "");
      log.plain(`  ${s.name}  ${phook}`);
      continue;
    }
    if (r.type === "pe") { note("review", "", "PE fact: not auto-imported, read it yourself"); continue; }
    if (s.school_hook) { note("skipped", "", "school already has a fact"); continue; }
    if (done.has(r.key)) { note("skipped", "", "second fact for the same school"); continue; }
    const hook = shapeFact(r.quote, s.name);
    if (!hook) { note("review", "", "not English, a group or a plain claim: no safe phrase"); continue; }
    if (hook.length < 12 || hook.length > 110) { note("rejected", hook, "bad length"); continue; }
    if (!(await checked(r, r.quote))) { note("rejected", hook, "quote not found on the cited page"); continue; }
    if (apply) {
      const prov = { ...(s.provenance_json ? JSON.parse(s.provenance_json) : {}), schoolHook: { confidence: 0.9, source: `collected by hand, ${r.url}` } };
      write.run(hook, JSON.stringify(prov), r.key);
    }
    done.add(r.key);
    note(apply ? "imported" : "would-import", hook, "");
    log.plain(`  ${s.name}  ${hook}`);
  }
  const out = "data/facts-import-report.csv";
  writeFileSync(out, report.join("\n"));
  log.ok(`${rows.length} rows: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ")}  ->  ${out}`);
  closeDb();
}
