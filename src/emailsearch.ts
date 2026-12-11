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
import { alsoFor } from "./export/readyqueue.ts";
import { AGENCY_ADDRESS, loadBounced, usableAddress } from "./export/mailcheck.ts";
import { targetCountries, isTargetCountry } from "./directoryconfig.ts";
import { scanOrder } from "./match/payswell.ts";
import { log } from "./core/logger.ts";

const OUT = "data/email-search.jsonl";
const RETRY_DAYS = 60;

/** Addresses that belong to whoever published the page, not to the school. */
const NOT_A_SCHOOL_ADDRESS =
  /@(?:[a-z0-9-]+\.)*(?:tes|teachaway|teacherhorizons|seekteachers|edvectus|schrole|searchassociates|tieonline|wishlistjobs|teast|linkedin|facebook|indeed|glassdoor|jobstreet|seek|reed|eteach|internationalschoolsdatabase|edarabia|example|sentry|wixpress|domain)\./i;

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9@.\s-]/g, " ");

/** Pages written by job boards, agencies and aggregators: an address there may be the agent's or another branch's. */
const THIRD_PARTY_PAGE =
  /(?:^|\.)(?:tes|teast|teachaway|teacherhorizons|seekteachers|schrole|searchassociates|toptutorjob|eslcafe|tavily|wishlistjobs|indeed|glassdoor|jobstreet|seek|linkedin|cloudfront)\.[a-z.]+$/i;
const FREE_MAILBOX = /@(?:gmail|googlemail|yahoo|hotmail|outlook|live|qq|163|126|sina|sohu|foxmail|naver|daum|yandex)\./i;
/** "kings-school" from www.kings-school.com.cn: the label a school's addresses and site share. */
const siteLabel = (host: string) => {
  const parts = host.toLowerCase().replace(/^www\./, "").split(".");
  const tail = parts.length > 2 && /^(?:com|edu|ac|org|net|co|sch|gov)$/.test(parts[parts.length - 2]!) ? 3 : 2;
  return parts[parts.length - tail] ?? "";
};

/** Mailboxes that never hire: investors, sales, the press, a page's placeholder (doe@company.com). */
const NOT_HIRING = /^(?:ir|investors?|investor[._-]?relations|sales|marketing|media|press|pr|import|export|doe|john\.doe|jane\.doe|test|example|webmaster|abuse|privacy|legal|billing)$/i;
const hostOf = (url: string | null) => { try { return url ? new URL(url).hostname : ""; } catch { return ""; } };

/** The school's name in a domain ("lis-chengdu.com" for Léman ... Chengdu). */
export function carriesName(domain: string, words: string[]): boolean {
  const label = siteLabel(domain);
  return words.some((w) => w.length >= 4 && label.includes(w));
}

/** The page is the school's own: on its known site, or on a domain carrying its name. */
export function pageIsSchools(pageUrl: string, website: string | null, words: string[]): boolean {
  const host = hostOf(pageUrl);
  if (!host) return false;
  const site = hostOf(website);
  return (!!site && siteLabel(site) === siteLabel(host)) || carriesName(host, words);
}

/**
 * Whether an address found on a page may be taken for this school (8 Dec: a stricter check after a
 * spot-check found investor-relations, placeholder and other companies' addresses):
 *   - never a mailbox that does not hire (ir@, sales@, marketing@, doe@…) nor a job board's or agency's;
 *   - on a job board, agency or aggregator page, only the school's own domain;
 *   - a personal free mailbox (163, qq, outlook…) only when the school's own page published it;
 *   - where the school's site is known the address must share its domain, and where it is not,
 *     the address's domain must carry the school's name.
 */
export function addressFits(email: string, pageUrl: string, website: string | null, onOwnDomain: boolean, pageOwn = false): boolean {
  const [local = "", domain = ""] = email.toLowerCase().split("@");
  if (NOT_HIRING.test(local) || AGENCY_ADDRESS.test(email)) return false;
  if (THIRD_PARTY_PAGE.test(hostOf(pageUrl)) && !onOwnDomain) return false;
  if (FREE_MAILBOX.test(email)) return pageOwn;
  const site = hostOf(website);
  return site ? siteLabel(site) === siteLabel(domain) : onOwnDomain;
}

/** The addresses a page ties to this school (see the header). */
export function addressesForSchool(name: string, url: string, text: string, website: string | null = null): DiscoveredEmail[] {
  const words = distinctiveWords(name);
  if (!words.length) return [];
  const flat = norm(text);
  const out: DiscoveredEmail[] = [];
  for (const e of extractEmails(text, url, "search")) {
    if (NOT_A_SCHOOL_ADDRESS.test(e.email)) continue;
    const onOwnDomain = carriesName(e.email.split("@")[1] ?? "", words);
    let named = false;
    for (let at = flat.indexOf(e.email); at >= 0 && !named; at = flat.indexOf(e.email, at + 1)) {
      const before = flat.slice(Math.max(0, at - 300), at);
      // Only what follows the last other address counts: that address's own school stands before it.
      const ownStretch = before.slice(before.lastIndexOf("@") + 1);
      named = words.every((w) => new RegExp(`\\b${w}\\b`).test(ownStretch));
    }
    if ((onOwnDomain || named) && addressFits(e.email, url, website, onOwnDomain, pageIsSchools(url, website, words))) out.push(classifyEmail(e.email, url, "search"));
  }
  return out;
}

interface Tried { key: string; at: string; found: boolean; url?: string }

async function main() {
  const args = process.argv.slice(2);
  const limit = Number(args[args.indexOf("--limit") + 1]) || 10;
  const cutoff = new Date(Date.now() - RETRY_DAYS * 86_400_000).toISOString().slice(0, 10);
  const tried = new Set(
    (existsSync(OUT) ? readFileSync(OUT, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Tried) : [])
      .filter((t) => t.at >= cutoff).map((t) => t.key),
  );

  // Target schools no letter can reach: no address at all.
  const targets = targetCountries();
  const all = [...getSchools().values()].filter((s) => isTargetCountry(s.country, targets));
  // A school whose every known address bounced counts as having none.
  const bounced = loadBounced();
  const reached = new Set(buildRecipients(all)
    .filter((r) => usableAddress(r.email, alsoFor(r), (a) => bounced.has(a) || AGENCY_ADDRESS.test(a)))
    .flatMap((r) => r.schools.map((s) => s.school_key)));
  const todo = all
    .filter((s) => !reached.has(s.school_key) && !tried.has(s.school_key) && distinctiveWords(s.name).length)
    .sort((a, b) => { const x = scanOrder(a), y = scanOrder(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; })
    .slice(0, limit);
  log.step(`Searching the web for an address: ${todo.length} schools (of ${all.length - reached.size} with none)`);

  const db = getDb();
  // Addresses found under earlier, looser rules are checked again; one that fails is removed.
  const clear = db.prepare("UPDATE schools SET career_email = NULLIF(career_email, ?), school_email = NULLIF(school_email, ?), provenance_json = ? WHERE school_key = ?");
  for (const s of all) {
    const prov = s.provenance_json ? JSON.parse(s.provenance_json) : {};
    const page = /published on (\S+)/.exec(prov.searchEmail?.source ?? "")?.[1];
    const email = (s.career_email ?? s.school_email ?? "").toLowerCase();
    if (!page || !email) continue;
    const words = distinctiveWords(s.name);
    const own = carriesName(email.split("@")[1] ?? "", words);
    if (!NOT_A_SCHOOL_ADDRESS.test(email) && addressFits(email, page, s.website, own, pageIsSchools(page, s.website, words))) continue;
    delete prov.searchEmail;
    clear.run(email, email, JSON.stringify(prov), s.school_key);
    log.info(`  removed ${s.name.slice(0, 50)}: its address failed the stricter check`);
  }
  if (!searchKey()) { closeDb(); return log.info("no SCRAPPER_SEARCH_KEY: the email search is skipped"); }
  const save = db.prepare(
    `UPDATE schools SET career_email = COALESCE(career_email, ?), school_email = COALESCE(school_email, ?), provenance_json = ? WHERE school_key = ?`,
  );
  const today = new Date().toISOString().slice(0, 10);
  let found = 0;
  for (const s of todo as SchoolRow[]) {
    const where = [s.city, s.country].filter(Boolean).join(" ");
    const { pages, ok } = await searchPages(`"${s.name}" ${where} email recruitment teacher job`);
    if (!ok) continue; // a search that could not run says nothing: try again next run
    const hits = pages.flatMap((p) => addressesForSchool(s.name, p.url, p.text, s.website).map((e) => ({ ...e, page: p.url })));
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
