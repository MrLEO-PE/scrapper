/**
 * Finds the schools that say, on their own careers page, that they do not take applications by email
 * (Leo, 2026-12-15): Harrow Hong Kong, La Petite Ecole and others answered "use our portal". Such a school is
 * left out of the email queue and listed in the weekly issue with its page, so you can apply there.
 *
 * Only a clear sentence counts ("we do not accept applications by email", "applications are made through
 * our online portal only"); an ATS link alone does not, because most such schools still read an email.
 * The memo data/portal-scan.jsonl holds school keys, a page and dates only.
 */

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fetchText, mapLimit } from "./core/http.ts";
import { htmlToText } from "./core/text.ts";
import { log } from "./core/logger.ts";
import { isNeverFetch } from "./enrich/social.ts";
import { closeDb, getSchools, type SchoolRow } from "./store/db.ts";
import { buildRecipients } from "./export/recipients.ts";
import { writtenRecently } from "./export/readyqueue.ts";
import { isTargetCountry, targetCountries } from "./directoryconfig.ts";
import { scanOrder } from "./match/payswell.ts";
import { loadFxRates } from "./enrich/fx.ts";

export const PORTAL_PATH = join(process.cwd(), "data", "portal-scan.jsonl");
const RESCAN_DAYS = 90;

const NO_EMAIL =
  /(?:do not|don't|cannot|can't|will not|won't|unable to|no longer) (?:accept|consider|review|process|respond to|take)[^.]{0,60}(?:e-?mail|by post)|(?:e-?mailed|e-?mail) (?:applications|cvs?|resumes?)[^.]{0,30}(?:are|will) not (?:be )?(?:accepted|considered|reviewed)|applications? (?:by|via|through|sent by|submitted by) e-?mail (?:are|will be) not|(?:accepted|considered|received|reviewed) (?:only|solely|exclusively) (?:through|via|on|by|using)[^.]{0,30}(?:online|portal|form|system)|(?:only|solely|exclusively) (?:accept|consider|review|receive)[^.]{0,60}(?:online|portal|through our|via our)|(?:must|should|need to|have to) (?:be )?(?:submitted|made|applied|apply)[^.]{0,40}(?:online|through our|via our)[^.]{0,40}(?:portal|system|website|form)/i;

export type Portal = { key: string; portal: boolean; url: string; at: string };

/** Pure: the sentence that says "not by email", or null. */
export function noEmailSentence(text: string): string | null {
  return NO_EMAIL.exec(text.replace(/\s+/g, " "))?.[0] ?? null;
}

/** The latest result per school: only those that say "not by email". */
export function loadPortals(path = PORTAL_PATH): Map<string, Portal> {
  const last = new Map<string, Portal>();
  if (existsSync(path)) for (const l of readFileSync(path, "utf8").split("\n")) {
    if (!l) continue;
    try { const r = JSON.parse(l) as Portal; last.set(r.key, r); } catch { /* torn line */ }
  }
  return new Map([...last].filter(([, v]) => v.portal));
}

const CAREERS = /career|vacanc|employ|recruit|join-us|work-with-us|jobs|opportunit|apply/i;

async function scan(s: SchoolRow): Promise<Portal> {
  const out: Portal = { key: s.school_key, portal: false, url: "", at: new Date().toISOString().slice(0, 10) };
  const urls = new Set<string>(s.careers_url ? [s.careers_url] : []);
  if (!urls.size) {
    const home = await fetchText(s.website!, { soft: true, retries: 0, timeoutMs: 15_000 });
    for (const m of (home ?? "").matchAll(/href=["']([^"'#]+)["']/gi)) {
      try {
        const u = new URL(m[1]!, s.website!);
        if (u.hostname === new URL(s.website!).hostname && CAREERS.test(u.pathname)) urls.add(u.href);
      } catch { /* bad link */ }
      if (urls.size >= 3) break;
    }
  }
  for (const u of urls) {
    const h = await fetchText(u, { soft: true, retries: 0, timeoutMs: 15_000 });
    if (h && noEmailSentence(htmlToText(h).slice(0, 150_000))) return { ...out, portal: true, url: u };
  }
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const limit = Number(args[args.indexOf("--limit") + 1]) || 300;
  const cutoff = new Date(Date.now() - RESCAN_DAYS * 86_400_000).toISOString().slice(0, 10);
  const seen = new Set<string>();
  if (existsSync(PORTAL_PATH)) for (const l of readFileSync(PORTAL_PATH, "utf8").split("\n")) {
    if (!l) continue;
    try { const r = JSON.parse(l) as Portal; if (r.at >= cutoff) seen.add(r.key); } catch { /* torn line */ }
  }
  await loadFxRates();
  const targets = targetCountries();
  const all = getSchools();
  const want = new Map<string, SchoolRow>();
  for (const r of buildRecipients([...all.values()])) {
    if (writtenRecently(r) || r.skipped) continue;
    for (const s of r.schools) {
      const row = all.get(s.school_key);
      if (row && (row.careers_url || row.website) && !isNeverFetch(row.careers_url ?? row.website!) && !seen.has(s.school_key) && isTargetCountry(row.country, targets)) want.set(s.school_key, row);
    }
  }
  const todo = [...want.values()].sort((a, b) => { const x = scanOrder(a), y = scanOrder(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; }).slice(0, limit);
  closeDb();
  log.step(`${todo.length} careers pages to read for "not by email" wording, of ${want.size} not read in ${RESCAN_DAYS} days`);
  let n = 0, found = 0;
  await mapLimit(todo, 6, async (s) => {
    const r = await scan(s).catch((): Portal => ({ key: s.school_key, portal: false, url: "", at: new Date().toISOString().slice(0, 10) }));
    appendFileSync(PORTAL_PATH, JSON.stringify(r) + "\n");
    if (r.portal) found++;
    if (++n % 50 === 0) log.plain(`  ${n}/${todo.length}`);
  });
  log.ok(`${todo.length} read, ${found} take applications on a portal, not by email`);
}

if (process.argv[1]?.endsWith("portalscan.ts")) await main();
