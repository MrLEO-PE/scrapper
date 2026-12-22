#!/usr/bin/env node
/**
 * Command line entry point.
 *
 *   scrape   pull vacancies from the boards
 *   enrich   build school profiles (website + PDFs + emails)
 *   export   write the ticked columns for Google Sheets
 *   run      scrape + enrich + export in one go
 *   fields   show / set which columns the sheet gets
 *   stats    what is in the database
 */

import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadSentLog, recordSent } from "./sentlog.ts";
import { loadSkipLog, recordSkipped } from "./skiplog.ts";
import { appendLedger, type LedgerEntry, type LedgerEvent } from "./ledger.ts";
import { OUT_DIR, loadFields, loadTargets, writeFieldsConfig } from "./config.ts";
import { stats as httpStats } from "./core/http.ts";
import { log, setLogLevel, type LogLevel } from "./core/logger.ts";
import { FIELDS, FIELD_MAP } from "./export/fields.ts";
import {
  clearCountries,
  printLocations,
  setCountries,
  setRegion,
} from "./locations.ts";
import {
  installSchedule,
  listSchedule,
  parseEvery,
  removeSchedule,
  watch,
} from "./schedule.ts";
import { findAlerts, formatAlerts, markAlerted, summariseAlerts } from "./alerts.ts";
import {
  STATUSES,
  STATUS_LABEL,
  counts,
  findJobs,
  isStatus,
  needsAttention,
  pipeline,
  setStatus,
} from "./track.ts";
import { closeDb, dedupeSchools, getSchools, queryJobs, rerankCountries } from "./store/db.ts";
import { readLedger } from "./ledger.ts";
import { checkHealth, healthMarkdown, problems } from "./health.ts";
import { forgetVerified, loadVerified, recordRejected, recordVerified } from "./export/verifiednames.ts";
import { principalFor } from "./export/factsource.ts";
import { needsCheckMarkdown, portalMarkdown, writeReadyQueue } from "./export/readyqueue.ts";
import { importFacts } from "./importfacts.ts";
import { isTargetCountry, targetCountries } from "./directoryconfig.ts";
import {
  ALL_SOURCES,
  printStats,
  runEnrich,
  runDirectory,
  runSite,
  runExport,
  runFindSites,
  runSchoolsDb,
  runDoris,
  runKnownSchools,
  runScrape,
  type ScrapeSummary,
} from "./pipeline.ts";

interface Args {
  command: string;
  flags: Map<string, string | true>;
  positional: string[];
}

function parseArgs(argv: string[]): Args {
  const [command = "help", ...rest] = argv;
  const flags = new Map<string, string | true>();
  const positional: string[] = [];

  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]!;
    if (!token.startsWith("--")) {
      positional.push(token);
      continue;
    }
    const body = token.slice(2);
    const eq = body.indexOf("=");
    if (eq !== -1) {
      flags.set(body.slice(0, eq), body.slice(eq + 1));
    } else if (rest[i + 1] && !rest[i + 1]!.startsWith("--")) {
      flags.set(body, rest[++i]!);
    } else {
      flags.set(body, true);
    }
  }
  return { command, flags, positional };
}

const str = (a: Args, k: string): string | undefined => {
  const v = a.flags.get(k);
  return typeof v === "string" ? v : undefined;
};
const bool = (a: Args, k: string): boolean => a.flags.has(k);
const num = (a: Args, k: string): number | undefined => {
  const v = str(a, k);
  const n = v != null ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};
const csv = (a: Args, k: string): string[] | undefined =>
  str(a, k)?.split(",").map((s) => s.trim()).filter(Boolean);

function reportScrape(s: ScrapeSummary): void {
  log.step("Scrape summary");
  for (const [id, r] of Object.entries(s.bySource)) {
    const source = ALL_SOURCES.find((x) => x.id === id);
    if (r.failed) log.error(`${source?.label ?? id}: FAILED — ${r.failed}`);
    else log.plain(`  ${(source?.label ?? id).padEnd(20)} ${String(r.pe).padStart(4)} PE-linked  (${r.raw} scanned)`);
  }
  log.plain("");
  log.plain(`  new vacancies        ${s.inserted}`);
  log.plain(`  updated              ${s.updated}`);
  if (s.reopened) log.plain(`  re-opened            ${s.reopened}`);
  if (s.duplicates) log.plain(`  cross-board dupes    ${s.duplicates}`);
  if (s.stale) log.plain(`  now possibly filled  ${s.stale}`);
  if (s.closed) log.plain(`  closed               ${s.closed}`);
  if (s.expired) log.plain(`  past deadline        ${s.expired}`);
  log.plain(`  http requests        ${httpStats.requests} (${httpStats.cacheHits} from cache)`);

  // A source that quietly returned nothing looks exactly like a quiet day, so
  // say so here rather than leave it to be noticed.
  const bad = problems(checkHealth());
  if (bad.length) {
    log.plain("");
    log.warn(`SOURCE HEALTH — ${bad.length} source${bad.length === 1 ? "" : "s"} not working as usual:`);
    for (const b of bad) log.warn(`  ${b.source}: ${b.message}`);
  }
}

function showFields(args: Args): void {
  const enabled = new Set(loadFields());

  if (bool(args, "set")) {
    const keys = csv(args, "set") ?? [];
    const valid = keys.filter((k) => FIELD_MAP.has(k));
    const unknown = keys.filter((k) => !FIELD_MAP.has(k));
    if (unknown.length) log.warn(`unknown: ${unknown.join(", ")}`);
    writeFieldsConfig(new Set(valid));
    log.ok(`${valid.length} columns ticked`);
    return;
  }
  if (str(args, "enable")) {
    for (const k of csv(args, "enable") ?? []) if (FIELD_MAP.has(k)) enabled.add(k);
    writeFieldsConfig(enabled);
    return;
  }
  if (str(args, "disable")) {
    for (const k of csv(args, "disable") ?? []) enabled.delete(k);
    writeFieldsConfig(enabled);
    return;
  }

  log.step("Columns (tick these in config/fields.json)");
  let group = "";
  for (const f of FIELDS) {
    if (f.group !== group) {
      group = f.group;
      log.plain(`\n  ${group.toUpperCase()}`);
    }
    const mark = enabled.has(f.key) ? "[x]" : "[ ]";
    log.plain(`   ${mark} ${f.key.padEnd(17)} ${f.label.padEnd(26)} ${f.help}`);
  }
  log.plain(`\n  ${enabled.size} of ${FIELDS.length} ticked.`);
  log.plain("  Change with:  npm run fields -- --enable pe_score,website");
  log.plain("                npm run fields -- --disable description");
}

/**
 * Open the newest HTML report in the default browser.
 *
 * The report is a single self-contained file — inline styles and script, no
 * external assets — so it opens straight from disk and needs no web server.
 */
function openLatestReport(outDir?: string): void {
  const dir = outDir ?? OUT_DIR;
  let newest: { path: string; at: number } | null = null;

  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".html")) continue;
      const full = join(dir, name);
      const at = statSync(full).mtimeMs;
      if (!newest || at > newest.at) newest = { path: full, at };
    }
  } catch {
    /* directory does not exist yet */
  }

  if (!newest) {
    log.warn(`no HTML report in ${dir}`);
    log.plain("  Generate one with:  npm run export");
    return;
  }

  const opener =
    process.platform === "win32" ? ["cmd", ["/c", "start", "", newest.path]]
    : process.platform === "darwin" ? ["open", [newest.path]]
    : ["xdg-open", [newest.path]];

  try {
    execFile(opener[0] as string, opener[1] as string[], { windowsHide: true });
    log.ok(`opened ${newest.path}`);
  } catch (err) {
    log.warn(`could not open it automatically: ${(err as Error).message}`);
    log.plain(`  Open this file yourself: ${newest.path}`);
  }
}

/**
 * `track` — record where you stand with a role, and show what needs doing.
 *
 * Roles are chosen by typing part of the title or school; an exact id is
 * accepted too. An ambiguous phrase lists the candidates rather than guessing,
 * because marking the wrong role "applied" quietly loses you a real one.
 */
function trackCommand(args: Args): void {
  const [verb, ...rest] = args.positional;
  const query = rest.join(" ").trim();

  // No arguments: show the pipeline and what is about to close.
  if (!verb) {
    const entries = pipeline();
    const urgent = needsAttention(7);

    if (entries.length) {
      log.step("Your pipeline");
      for (const { job, daysLeft } of entries) {
        const due = daysLeft === null ? "" : daysLeft < 0 ? " · closed" : ` · ${daysLeft}d left`;
        log.plain(
          `  ${(STATUS_LABEL[job.my_status ?? ""] ?? "").padEnd(12)}` +
            `${job.title.slice(0, 44).padEnd(46)}${String(job.school_name ?? "").slice(0, 26)}${due}`,
        );
      }
      const c = counts();
      log.plain(
        "\n  " + Object.entries(c).map(([k, v]) => `${v} ${STATUS_LABEL[k] ?? k}`).join(" · "),
      );
    } else {
      log.info("Nothing tracked yet.");
    }

    if (urgent.length) {
      log.step(`Closing within 7 days and not dealt with (${urgent.length})`);
      for (const { job, daysLeft } of urgent) {
        log.plain(
          `  ${String(daysLeft).padStart(2)}d  ${job.title.slice(0, 46).padEnd(48)}` +
            `${String(job.school_name ?? "").slice(0, 28)}`,
        );
      }
      log.plain(`\n  Mark one with:  npm run track -- applied "part of the title"`);
    }

    if (!entries.length && !urgent.length) {
      log.plain(`\n  npm run track -- applied "head of sport kdu"`);
      log.plain(`  statuses: ${STATUSES.join(", ")}`);
    }
    return;
  }

  if (!isStatus(verb)) {
    log.error(`"${verb}" is not a status.`);
    log.plain(`  Try one of: ${STATUSES.join(", ")}`);
    process.exitCode = 1;
    return;
  }
  if (!query) {
    log.error("Say which role — part of the title or school is enough.");
    log.plain(`  npm run track -- ${verb} "head of sport kdu"`);
    process.exitCode = 1;
    return;
  }

  const matches = findJobs(query, true);
  if (!matches.length) {
    log.error(`Nothing matches "${query}".`);
    return;
  }

  const pick = num(args, "pick");
  let chosen = matches[0];

  if (matches.length > 1) {
    if (pick != null) {
      chosen = matches[pick - 1];
      if (!chosen) {
        log.error(`There is no match number ${pick} — there are ${matches.length}.`);
        process.exitCode = 1;
        return;
      }
    } else {
      // Never guess. Marking the wrong role "applied" silently loses a real
      // application, so an ambiguous phrase lists the options instead.
      log.warn(`"${query}" matches ${matches.length} roles. Add a word, or pick a number:`);
      for (const [i, m] of matches.slice(0, 10).entries()) {
        log.plain(
          `  ${String(i + 1).padStart(2)}. ${m.job.title.slice(0, 48).padEnd(50)}` +
            `${String(m.job.school_name ?? "").slice(0, 30)}`,
        );
      }
      if (matches.length > 10) log.plain(`      … and ${matches.length - 10} more`);
      log.plain(`\n  npm run track -- ${verb} "${query}" --pick 1`);
      process.exitCode = 1;
      return;
    }
  }

  const job = chosen!.job;
  setStatus(job.id, verb, str(args, "note"));
  // The permanent record. "Applied" and anything past it is an application;
  // "skip" is a decision not to. Interested is a bookmark and is not recorded.
  const event: LedgerEvent | null = ["applied", "interview", "offer", "rejected"].includes(verb) ? "applied" : verb === "skip" ? "skipped" : null;
  if (event) appendLedger([{ at: new Date().toISOString(), event, job_id: job.id, dedupe_key: job.dedupe_key, school_key: job.school_key, school: job.school_name, title: job.title, url: job.url }]);
  log.ok(`${STATUS_LABEL[verb]}: ${job.title} — ${job.school_name ?? "unknown school"}`);
}

const HELP = `
International school PE job scraper

USAGE
  npm run scrape                     pull vacancies from all boards
  npm run enrich                     build school profiles (website, PDFs, emails)
  npm run export                     write the sheet
  npm run ready -- --cv <file>       write data/ready-queue.json: letters needing no edit, for Gmail
  npm run run-all                    scrape + enrich + export
  npm run fields                     show which columns are ticked
  npm run locations                  show / tick countries and cities
  npm run directory                  top schools per country, recruiting or not
  npm run rank                       re-rank each country by package and salary
  npm run find-websites              track down the school websites we lack
  npm run schoolsdb                  add schools and tuition fees from the schools database
  npm run doris                      add schools from the second database (covers India, Sri Lanka...)
  npm run known                      verify and add schools recorded by hand
  npm run dedupe -- --dry-run        find schools stored twice
  npm run watch -- --every 24h       keep running on an interval
  npm run schedule -- --daily 07:00  install an OS scheduled task
  npm run track                      your pipeline + what closes soon
  npm run mark-sent -- a@b.com       permanently record an address as emailed today
  npm run verify-name                list principals to confirm; confirm one with: verify-name -- "school" "Name"
                                     or drop a wrong one: verify-name -- --reject "school" "Name" --why "…"
  npm run import-marks -- marks.json make the site's applied / not-interested marks permanent
  npm run alerts                     list roles worth acting on now
  npm run health                     did every source return what it usually does?
  npm run site                       build the publishable site/ folder (includes the Email tab)
  npm run report                     open the latest HTML report
  npm run stats                      what's in the database

LOCATIONS
  --list [--cities]                  show the country list
  --on AE,QA,SG                      tick these countries
  --only AE                          tick only this one
  --off AE                           untick
  --region "Middle East"             tick a whole region
  --clear                            untick everything

DIRECTORY
  --top 30                           schools per country (default 30)
  --countries "Qatar,Oman"           override the ticked list
  --cities Dubai,Doha                narrow to cities
  --list-only                        collect and rank without crawling sites

WATCH / SCHEDULE
  --every 24h | 6h | 30m             watch interval
  --max-runs 10                      stop after N cycles
  --daily HH:MM                      schedule daily
  --weekly MON --at 07:00            schedule weekly
  --remove                           delete the scheduled task
  --list                             show the installed task

SCRAPE
  --sources tes,teachaway            limit to certain sources. Available:
                                     tes, teachaway, teacherhorizons, nordanglia,
                                     inspired, schoolsite, europeanchamber, mailalert
  --fresh                            ignore the cache
  --shallow                          skip vacancy detail pages (faster, much less data)
  --max-jobs 50                      stop early (useful for a quick test)

ENRICH
  --limit 20                         only enrich N schools
  --no-crawl                         board data only, no website visits
  --max-pages 8                      pages per school website
  --max-pdfs 3                       job-pack PDFs to read per school
  --max-age-days 30                  re-enrich profiles older than this
  --concurrency 4                    schools in parallel
  --budget-ms 90000                  time budget per school website

EXPORT
  --format csv,html,tsv,json         output formats (default csv,html)
  --fields country,city,...          override the ticked columns
  --schools                          one row per school instead of per vacancy
  --status open|stale|closed|any     which vacancies (default open)
  --min-score 55                     only strong PE matches
  --countries "United Arab Emirates,Spain"
  --seniority head_of_department,director_of_sport
  --since 2026-09-01                 only vacancies first seen since then
  --out data/out                     output directory
  --sheet-id <id>                    also push to this Google Sheet
  --sheet-tab "PE Jobs"              tab name to write
  --key-file key.json                service-account key (or set
                                     GOOGLE_APPLICATION_CREDENTIALS)

ALERTS
  --all                              include roles already alerted about
  --mark                             mark them as alerted (stops repeats)
  --site-url <url>                   add a link back to the published site
  --out alert.md                     write the body to a file, print a summary

GLOBAL
  --verbose / --quiet                logging level
`;

async function main(): Promise<void> {
  // Pick up GOOGLE_SHEET_ID, GOOGLE_APPLICATION_CREDENTIALS, TH_COOKIE and the
  // SCRAPPER_* tuning knobs from a .env file, so scheduled runs get the same
  // environment as interactive ones without exporting anything.
  try {
    process.loadEnvFile(join(process.cwd(), ".env"));
  } catch {
    /* no .env file — everything has a default */
  }

  const args = parseArgs(process.argv.slice(2));

  if (bool(args, "verbose")) setLogLevel("debug");
  else if (bool(args, "quiet")) setLogLevel("warn");
  else setLogLevel((str(args, "log") as LogLevel) ?? "info");

  const targets = loadTargets();
  if (num(args, "threshold") != null) targets.threshold = num(args, "threshold")!;
  if (csv(args, "countries")) targets.countries = csv(args, "countries")!;
  if (csv(args, "cities")) targets.cities = csv(args, "cities")!;
  if (csv(args, "seniority")) targets.seniority = csv(args, "seniority")!;

  const scrapeOpts = {
    sources: csv(args, "sources"),
    fresh: bool(args, "fresh"),
    // On by default: vacancy detail pages carry the school website, country,
    // application email and job-pack PDFs, none of which the search API
    // returns. It costs about a minute and roughly triples the usable data,
    // so the useful mode should not depend on remembering a flag.
    deep: !bool(args, "shallow"),
    maxJobs: num(args, "max-jobs"),
    targets,
  };

  const enrichOpts = {
    limit: num(args, "limit"),
    only: csv(args, "only"),
    noCrawl: bool(args, "no-crawl"),
    maxPages: num(args, "max-pages"),
    maxPdfs: num(args, "max-pdfs"),
    maxAgeDays: num(args, "max-age-days"),
    concurrency: num(args, "concurrency"),
    budgetMs: num(args, "budget-ms"),
    fresh: bool(args, "fresh"),
  };

  const exportOpts = {
    formats: csv(args, "format"),
    fields: csv(args, "fields"),
    outDir: str(args, "out"),
    name: str(args, "name"),
    schoolsOnly: bool(args, "schools"),
    allCountries: bool(args, "all-countries"),
    sheetId: str(args, "sheet-id"),
    sheetTab: str(args, "sheet-tab"),
    keyFile: str(args, "key-file"),
    query: {
      status: (str(args, "status") as "open" | "stale" | "closed" | "any") ?? "open",
      minScore: num(args, "min-score"),
      countries: csv(args, "countries"),
      seniority: csv(args, "seniority"),
      since: str(args, "since"),
      limit: num(args, "limit"),
    },
  };

  switch (args.command) {
    case "scrape":
      reportScrape(await runScrape(scrapeOpts));
      break;

    case "enrich": {
      const r = await runEnrich(enrichOpts);
      log.step("Enrichment summary");
      log.plain(`  schools enriched     ${r.enriched}`);
      log.plain(`  with a careers email ${r.withCareerEmail}`);
      break;
    }

    case "export": {
      const r = await runExport(exportOpts);
      if (r.rows) log.ok(`${r.rows} rows exported`);
      break;
    }

    case "run": {
      reportScrape(await runScrape(scrapeOpts));
      const e = await runEnrich(enrichOpts);
      log.step("Enrichment summary");
      log.plain(`  schools enriched     ${e.enriched}`);
      log.plain(`  with a careers email ${e.withCareerEmail}`);
      await runExport(exportOpts);
      printStats();
      break;
    }

    case "fields":
      showFields(args);
      break;

    case "locations": {
      if (str(args, "on")) setCountries(csv(args, "on")!, true);
      else if (str(args, "only")) setCountries(csv(args, "only")!, true, true);
      else if (str(args, "off")) setCountries(csv(args, "off")!, false);
      else if (str(args, "region")) {
        const n = setRegion(str(args, "region")!, !bool(args, "off"));
        log.ok(`${n} countries updated in ${str(args, "region")}`);
      } else if (bool(args, "clear")) {
        clearCountries();
        log.ok("all countries unticked");
      }
      printLocations(bool(args, "cities"));
      break;
    }

    case "directory": {
      const r = await runDirectory({
        ...enrichOpts,
        countries: csv(args, "countries"),
        cities: csv(args, "cities"),
        top: num(args, "top"),
        listOnly: bool(args, "list-only"),
      });
      log.step("Directory summary");
      log.plain(`  countries            ${r.countries}`);
      log.plain(`  schools found        ${r.found}`);
      log.plain(`  enriched             ${r.enriched}`);
      log.plain(`  with a careers email ${r.withCareerEmail}`);
      if (r.skipped.length) log.warn(`no directory page for: ${r.skipped.join(", ")}`);
      break;
    }

    case "dedupe": {
      const dry = bool(args, "dry-run");
      const r = dedupeSchools(dry);
      log.step(dry ? "Duplicate schools (dry run — nothing written)" : "Merging duplicate schools");
      if (!r.merged.length) {
        log.ok(`no duplicates among ${r.scanned} schools`);
        break;
      }
      for (const m of r.merged) {
        log.plain(`  ${m.name}`);
        log.plain(`      keep ${m.kept}`);
        log.plain(`      fold ${m.removed}   (${m.reason})`);
      }
      log.ok(
        `${r.merged.length} duplicate${r.merged.length === 1 ? "" : "s"} of ${r.scanned} schools` +
          (dry ? " — re-run without --dry-run to merge" : " merged"),
      );
      if (!dry) {
        const ranked = rerankCountries();
        log.info(`re-ranked ${ranked.schools} schools after merging`);
      }
      break;
    }

    case "find-websites": {
      const r = await runFindSites({
        limit: num(args, "limit"),
        concurrency: num(args, "concurrency"),
        dryRun: bool(args, "dry-run"),
      });
      log.step("Website discovery");
      log.plain(`  schools without one   ${r.considered}`);
      log.plain(`  found from an email   ${r.fromEmail}`);
      log.plain(`  found by search       ${r.fromSearch}`);
      log.plain(`  still unknown         ${r.notFound}`);
      break;
    }

    case "schoolsdb": {
      const r = await runSchoolsDb({ fresh: bool(args, "fresh") });
      log.step("International Schools Database");
      log.plain(`  cities read       ${r.cities}`);
      log.plain(`  schools found     ${r.found}`);
      log.plain(`  with a website    ${r.withWebsite}`);
      log.plain(`  with tuition fees ${r.withFees}`);
      break;
    }

    case "doris": {
      const r = await runDoris({ fresh: bool(args, "fresh") });
      log.step("Second schools database");
      log.plain(`  countries read   ${r.cities}`);
      log.plain(`  schools found    ${r.found}`);
      log.plain(`  with a website   ${r.withWebsite}`);
      break;
    }

    case "known": {
      const r = await runKnownSchools({ concurrency: num(args, "concurrency") });
      log.step("Hand-recorded schools");
      log.plain(`  listed           ${r.listed}`);
      log.plain(`  added            ${r.added}`);
      log.plain(`  already had      ${r.alreadyHad}`);
      log.plain(`  could not verify ${r.unverified}`);
      break;
    }

    case "rank": {
      // Useful on its own after an enrich run, which fills in packages for
      // schools the directory had only listed.
      const r = rerankCountries();
      log.step("Ranking by package and salary");
      log.plain(`  countries              ${r.countries}`);
      log.plain(`  schools ranked         ${r.schools}`);
      log.plain(`  on package + salary    ${r.onSalary}`);
      log.plain(`  on package             ${r.onPackage}`);
      log.plain(`  on accreditation only  ${r.onProxy}   (not profiled yet)`);
      break;
    }

    case "watch": {
      const everyRaw = str(args, "every") ?? "24h";
      const everyMs = parseEvery(everyRaw);
      if (everyMs == null) {
        log.error(`could not read --every "${everyRaw}". Try 30m, 6h or 2d.`);
        process.exitCode = 1;
        break;
      }
      await watch({
        everyMs,
        maxRuns: num(args, "max-runs"),
        task: async () => {
          reportScrape(await runScrape(scrapeOpts));
          const e = await runEnrich(enrichOpts);
          log.info(`enriched ${e.enriched} schools, ${e.withCareerEmail} with a careers email`);
          await runExport(exportOpts);
        },
      });
      break;
    }

    case "schedule": {
      if (bool(args, "remove")) {
        await removeSchedule();
        break;
      }
      if (bool(args, "list") || args.flags.size === 0) {
        await listSchedule();
        break;
      }
      const passthrough = bool(args, "deep") ? ["--deep"] : [];
      if (str(args, "daily")) {
        await installSchedule({ cadence: "daily", at: str(args, "daily")!, args: passthrough });
      } else if (str(args, "weekly")) {
        await installSchedule({
          cadence: "weekly",
          day: str(args, "weekly")!,
          at: str(args, "at") ?? "07:00",
          args: passthrough,
        });
      } else if (str(args, "hourly")) {
        await installSchedule({ cadence: "hourly", at: str(args, "hourly")!, args: passthrough });
      } else {
        log.error("say when: --daily 07:00, --weekly MON --at 07:00, or --remove");
        process.exitCode = 1;
      }
      break;
    }

    case "track": {
      trackCommand(args);
      break;
    }

    case "address-book": {
      // Every address ever seen for a school; nothing is removed from it.
      // npm run address-book -- status | backfill <db...> | history
      const ab = await import("./addressbook.ts");
      const sub = args.positional[0];
      if (sub === "history") {
        const r = await ab.backfillFromGitHistory(str(args, "ref") ?? "origin/main");
        log.ok(`replayed ${r.versions} committed databases: ${r.added} addresses added to the book`);
      } else if (sub === "backfill" && args.positional.length > 1) {
        for (const f of args.positional.slice(1)) log.ok(`${f}: ${await ab.backfillFromDb(f, `file ${f.split(/[\/]/).pop()}`)} added`);
      } else if (sub !== "status") log.error("npm run address-book -- status | backfill <db...> | history");
      const s = ab.addressBookStatus();
      log.plain(`  address book: ${s.addresses} addresses across ${s.schools} schools`);
      break;
    }

    case "hr-scan": {
      // npm run hr-scan -- [--top 35] [--country Thailand] [--limit N] [--dry-run]
      const { runHrScan } = await import("./hrscan.ts");
      const r = await runHrScan({
        top: num(args, "top"), country: str(args, "country"), limit: num(args, "limit"),
        concurrency: num(args, "concurrency"), dryRun: bool(args, "dry-run"), forms: bool(args, "forms"),
      });
      log.step(`Found an HR address for ${r.hits.length} of ${r.scanned} schools${bool(args, "dry-run") ? " (dry run — nothing saved)" : ""}`);
      if (bool(args, "forms")) {
        log.step(`Found an application form for ${r.formHits.length} schools`);
        for (const f of r.formHits) log.plain(`  ${(f.school.country ?? "").padEnd(14)} ${f.school.name.slice(0, 40).padEnd(40)} ${f.kind.padEnd(6)} ${f.url}`);
      }
      for (const h of r.hits.sort((a, b) => (a.school.country ?? "").localeCompare(b.school.country ?? "") || (a.school.country_rank ?? 0) - (b.school.country_rank ?? 0)))
        log.plain(`  ${(h.school.country ?? "").padEnd(14)} ${String(h.school.country_rank ?? "").padStart(3)}  ${h.school.name.slice(0, 44).padEnd(44)} ${h.best.email}  [${h.best.kind}]`);
      break;
    }

    case "ats-scan": {
      // npm run ats-scan -- [--country Thailand] [--limit N]: hiring systems not read yet.
      const { runAtsScan } = await import("./atsscan.ts");
      const r = await runAtsScan({ country: str(args, "country"), limit: num(args, "limit"), concurrency: num(args, "concurrency") });
      log.step(`${r.hits.length} hiring-system accounts not read yet, from ${r.scanned} schools`);
      for (const h of r.hits)
        log.plain(`  ${h.system.padEnd(15)} ${h.account.padEnd(34)} ${h.schools.map((s) => `${s.name} (${s.country ?? "?"})`).join("; ").slice(0, 120)}`);
      break;
    }

    case "db": {
      // Long-term keeping of the database: npm run db -- backup | merge <file> | sync | status
      const { backupDb, mergeDb, syncFromGitHub, dbStatus } = await import("./dbtools.ts");
      const sub = args.positional[0];
      const said = (r: { schoolsAdded: number; schoolsUpdated: number; jobsAdded: number; jobsUpdated: number }) =>
        `${r.schoolsAdded} schools added, ${r.schoolsUpdated} updated; ${r.jobsAdded} jobs added, ${r.jobsUpdated} updated`;
      if (sub === "backup") backupDb();
      else if (sub === "merge" && args.positional[1]) log.ok(`merged: ${said(mergeDb(args.positional[1]))}`);
      else if (sub === "sync") log.ok(`synced with GitHub: ${said(syncFromGitHub())}`);
      else if (sub === "status") for (const [k, v] of Object.entries(dbStatus())) log.plain(`  ${k.padEnd(18)} ${v}`);
      else log.error("npm run db -- backup | merge <other.db> | sync | status");
      break;
    }

    case "import-marks": {
      // Takes the file the site's "Export marks" button downloads, and makes
      // it permanent: {"applied": {jobId: iso}, "skipped": {jobId: iso}}.
      const file = str(args, "file") ?? args.positional[0];
      if (!file) { log.error("say which file: npm run import-marks -- marks.json"); process.exitCode = 1; break; }
      const marks = JSON.parse(readFileSync(file, "utf8")) as {
        applied?: Record<string, string>; skipped?: Record<string, string>;
        emailApplied?: Record<string, string>; emailSkipped?: Record<string, string>;
      };
      const jobs = new Map(queryJobs({ peOnly: false, status: "any" }).map((j) => [j.id, j]));
      const have = new Set(readLedger().map((e) => `${e.event}|${e.dedupe_key}`));
      const entries: LedgerEntry[] = [];
      let unknown = 0;
      for (const [event, set] of [["applied", marks.applied ?? {}], ["skipped", marks.skipped ?? {}]] as const) {
        for (const [id, at] of Object.entries(set)) {
          const j = jobs.get(id);
          if (!j) { unknown++; continue; }
          if (have.has(`${event}|${j.dedupe_key}`)) continue;
          entries.push({ at, event, job_id: id, dedupe_key: j.dedupe_key, school_key: j.school_key, school: j.school_name, title: j.title, url: j.url });
        }
      }
      // The Email tab's marks: an address applied to goes in the sent log, one not wanted in the skip log.
      // Anything already recorded for that address on that day is left alone, so importing twice is harmless.
      const allSchools = [...getSchools().values()];
      const schoolsFor = (email: string) =>
        allSchools.filter((s) => [s.career_email, s.contact_email, s.school_email].some((e) => e?.toLowerCase() === email)).map((s) => s.school_key);
      const sentAlready = loadSentLog();
      const skippedAlready = loadSkipLog();
      const newSent = Object.entries(marks.emailApplied ?? {})
        .map(([e, at]) => ({ email: e.toLowerCase(), date: at.slice(0, 10) }))
        .filter((r) => sentAlready.get(r.email)?.date !== r.date)
        .map((r) => ({ ...r, schools: schoolsFor(r.email) }));
      const newSkips = Object.entries(marks.emailSkipped ?? {})
        .map(([e, at]) => ({ email: e.toLowerCase(), date: at.slice(0, 10) }))
        .filter((r) => skippedAlready.get(r.email)?.date !== r.date)
        .map((r) => ({ ...r, schools: schoolsFor(r.email) }));
      recordSent(newSent);
      recordSkipped(newSkips);
      if (newSent.length || newSkips.length) log.ok(`email marks recorded: ${newSent.length} applied, ${newSkips.length} not interested`);
      appendLedger(entries);
      log.ok(`recorded ${entries.length} marks permanently${unknown ? ` · ${unknown} not found in the database (an old advert that has left it)` : ""}`);
      for (const e of entries) log.plain(`  ${e.event.padEnd(8)} ${(e.school ?? "?").slice(0, 30).padEnd(32)} ${e.title.slice(0, 50)}`);
      break;
    }

    case "verify-name": {
      /*
       * A principal's name is used in a greeting only once a person has
       * confirmed it on the school's own page. This lists the candidates for the
       * schools you might apply to, and records a confirmation.
       */
      const schools = [...getSchools().values()];
      const forget = str(args, "forget");
      const [query, ...nameParts] = args.positional;

      const find = (q: string) => {
        const needle = q.toLowerCase();
        const byKey = schools.filter((s) => s.school_key.toLowerCase() === needle);
        if (byKey.length) return byKey;
        const byName = schools.filter((s) => s.name.toLowerCase() === needle);
        if (byName.length) return byName;
        // Whole words only: "Han Academy" must not find "Aga Khan Academy".
        const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const re = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i");
        return schools.filter((s) => re.test(s.name));
      };

      if (forget) {
        const hit = find(forget);
        if (hit.length !== 1) { log.error(hit.length ? `${hit.length} schools match "${forget}" — be more specific` : `no school matches "${forget}"`); process.exitCode = 1; break; }
        log.ok(forgetVerified(hit[0]!.school_key) ? `no longer confirmed: ${hit[0]!.name}` : `${hit[0]!.name} had no confirmed name`);
        break;
      }

      // Checked on the school's own pages and not the head: stop using and flagging that candidate.
      const reject = str(args, "reject");
      if (reject) {
        const hit = find(reject);
        const name = args.positional.join(" ").trim();
        if (hit.length !== 1 || !name) { log.error(!name ? 'give the name: verify-name -- --reject "school" "Name" --why "…"' : hit.length ? `${hit.length} schools match "${reject}" — use the key` : `no school matches "${reject}"`); process.exitCode = 1; break; }
        recordRejected(hit[0]!.school_key, name, str(args, "why") ?? "not confirmed on the school's own pages");
        log.ok(`not used: ${name} — ${hit[0]!.name}; the letter greets the team`);
        break;
      }

      if (query && nameParts.length) {
        const hit = find(query);
        if (hit.length !== 1) {
          log.error(hit.length ? `${hit.length} schools match "${query}" — be more specific, or use the key:` : `no school matches "${query}"`);
          for (const s of hit.slice(0, 8)) log.plain(`  ${s.school_key}   ${s.name}`);
          process.exitCode = 1;
          break;
        }
        const s = hit[0]!;
        const cand = principalFor(s);
        // Default the source to the page the scraper read it from, when it is the same name.
        const source = str(args, "source") ?? (cand.principal && nameParts.join(" ").includes(cand.principal.replace(/^(?:Mr|Mrs|Ms|Miss|Dr|Prof).?s+/i, "")) ? cand.principalSource?.where : undefined);
        const e = recordVerified(s.school_key, nameParts.join(" "), source);
        log.ok(`confirmed: ${e.name} — ${s.name}  (${e.verifiedOn}${e.source ? `, ${e.source}` : ""})`);
        log.plain("  letters will greet them by name from the next site build, for nine months.");
        break;
      }

      // Default: the candidates worth checking — schools with an open PE role.
      const open = new Set(queryJobs({ peOnly: true, status: "open" }).map((j) => j.school_key).filter((k): k is string => !!k));
      const confirmed = loadVerified();
      const todo = schools
        .filter((s) => open.has(s.school_key))
        .map((s) => ({ s, p: principalFor(s) }))
        .filter(({ s, p }) => !(s.school_key in confirmed) || p.principalSource?.kind !== "verified");
      log.step(`Principals to confirm — schools with an open PE role (${todo.length}); ${Object.keys(confirmed).length} confirmed so far`);
      // Those with a candidate first: they only need checking. The rest need
      // finding, which is a different job.
      const withName = todo.filter(({ p }) => p.principal);
      for (const { s, p } of withName) log.plain(`  ${s.name.slice(0, 44).padEnd(46)} ${p.principal!.padEnd(28)} ${p.principalSource?.where ?? ""}`);
      if (bool(args, "all")) {
        for (const { s } of todo.filter(({ p }) => !p.principal)) log.plain(`  ${s.name.slice(0, 44).padEnd(46)} — no candidate —`);
      } else {
        log.plain(`  (${todo.length - withName.length} more have no candidate name at all — add --all to list them)`);
      }
      log.plain("");
      log.plain('  Open the page, check the name, then:  npm run verify-name -- "school name or key" "Dr Jane Smith"');
      log.plain('  To withdraw one:                        npm run verify-name -- --forget "school name or key"');
      break;
    }

    case "import-facts": {
      if (!args.positional.length) { log.error("give the csv files: npm run import-facts -- facts-found-1.csv ... [--apply]"); process.exitCode = 1; break; }
      await importFacts(args.positional, bool(args, "apply"));
      break;
    }

    case "mark-sent": {
      const fromFile = str(args, "file");
      const addresses = [
        ...args.positional,
        ...(fromFile
          ? readFileSync(fromFile, "utf8").split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
          : []),
      ].map((a) => a.toLowerCase());

      if (!addresses.length) {
        log.error("say which addresses: npm run mark-sent -- a@b.com c@d.com, or --file sent.txt");
        process.exitCode = 1;
        break;
      }

      // Every school that resolves to this address, so the permanent record
      // also says what the letter actually covered — useful for the 66
      // shared inboxes, where "this address" and "this school" are not the same thing.
      const schools = [...getSchools().values()];
      const records = addresses.map((email) => ({
        email,
        schools: schools
          .filter((s) => [s.career_email, s.contact_email, s.school_email].some((e) => e?.toLowerCase() === email))
          .map((s) => s.school_key),
      }));

      recordSent(records);
      log.ok(`recorded ${records.length} address${records.length === 1 ? "" : "es"} sent today`);
      for (const r of records) {
        log.plain(`  ${r.email}${r.schools.length ? `  (${r.schools.length} school${r.schools.length === 1 ? "" : "s"})` : "  (not found in the schools table — recorded anyway)"}`);
      }
      break;
    }

    case "mark-alerted": {
      const file = str(args, "ids") ?? args.positional[0];
      if (!file) { log.error("say which file: mark-alerted --ids ids.json"); process.exitCode = 1; break; }
      const ids = JSON.parse(readFileSync(file, "utf8")) as string[];
      markAlerted(ids);
      log.ok(`marked ${ids.length} roles as alerted`);
      break;
    }

    case "health": {
      const h = checkHealth();
      for (const x of h) log.plain(`  ${(x.status === "ok" || x.status === "new" ? "ok  " : "BAD ")} ${x.source.padEnd(18)} ${x.message}`);
      const bad = problems(h);
      const out = str(args, "out");
      if (out && bad.length) writeFileSync(out, healthMarkdown(h), "utf8");
      // Exit 1 when something is wrong, so a workflow can open an issue.
      if (bad.length) process.exitCode = 1;
      break;
    }

    case "alerts": {
      const alerts = findAlerts({ includeAlerted: bool(args, "all") });
      const body = formatAlerts(alerts, str(args, "site-url"));
      const outFile = str(args, "out");

      if (outFile) {
        // Body to the file, one-line summary to stdout, so a workflow can use
        // the summary as a title and the file as the body in one invocation —
        // important because --mark means a second call would find nothing.
        writeFileSync(outFile, body, "utf8");
        process.stdout.write(summariseAlerts(alerts) + "\n");
      } else {
        process.stdout.write(body + "\n");
      }

      // Marking happens only after the notification really went out, as a
      // second step: --ids-out saves who is in this alert, --mark-ids stamps
      // them once the issue exists. (--mark stamps at once, and is how 117
      // roles were lost: marked as alerted, notification never created.)
      const idsOut = str(args, "ids-out");
      if (idsOut) writeFileSync(idsOut, JSON.stringify(alerts.map((a) => a.job.id)), "utf8");
      if (alerts.length && bool(args, "mark")) markAlerted(alerts.map((a) => a.job.id));
      // Exit 1 when there is nothing to report, so a workflow can skip quietly.
      if (!alerts.length) process.exitCode = 1;
      break;
    }

    case "ready": {
      const cv = str(args, "cv") ?? process.env.CV_PATH;
      const targets = targetCountries();
      const schools = [...getSchools().values()].filter((s) => isTargetCountry(s.country, targets));
      const r = await writeReadyQueue(schools, cv, Number(str(args, "limit") ?? 15));
      // A count only: the Actions log is public, so no address is printed.
      if (r.deadMail) log.warn(`${r.deadMail} letters left out: not a school, pay known to be low, or an address that takes no mail`);
      log.ok(`${r.readyTotal} letters ready in all (${r.ready} queued today), ${r.notReady} not ready (held back by a letter, an application or a "not interested", or waiting for a person)  ->  ${r.path}`);
      if (!r.cvOk) log.warn(`CV not found${cv ? ` at ${cv}` : ""} - pass --cv "full path to CV.pdf" or set CV_PATH`);
      break;
    }

    case "needs-check": {
      // The weekly issue: letters only a person can clear. Exits 1 when there are none, so the workflow opens nothing.
      const targets = targetCountries();
      const mine = [...getSchools().values()].filter((s) => isTargetCountry(s.country, targets));
      const md = [needsCheckMarkdown(mine), portalMarkdown(mine)].filter(Boolean).join("\n\n") || null;
      if (!md) { log.info("no letter waits for a check"); process.exitCode = 1; break; }
      const out = str(args, "out");
      if (out) writeFileSync(out, md); else log.plain(md);
      break;
    }

    case "sync-sent": {
      // Tells the Gmail sender (tools/gmail-sender.gs) every address in data/sent-log.jsonl, and brings
      // back your Gmail's own history: every application sent (by hand or by the script) and every answer.
      // Private both ways: the sent log and the replies never go in the public repo (data/ is gitignored).
      if (existsSync(".env")) process.loadEnvFile(".env");
      const url = process.env.SENDER_URL, secret = process.env.SENDER_SECRET;
      if (!url || !secret) { log.error("put SENDER_URL and SENDER_SECRET in a .env file first (README: Send the ready letters from Gmail)"); process.exitCode = 1; break; }
      const local = loadSentLog();
      // A POST to an Apps Script web app answers with a redirect to its reply, which fetch follows.
      const res = await fetch(url, { method: "POST", body: JSON.stringify({ secret, action: "sync", sent: [...local.values()] }) });
      type Received = { from: string; to: string[]; date: string; subject: string; kind: "reply" | "auto" | "bounce" };
      let reply: { ok?: boolean; error?: string; sent?: { email: string; date: string; schools: string[] }[]; history?: { sent: { email: string; date: string }[]; received: Received[] } } = {};
      try { reply = JSON.parse(await res.text()); } catch { /* an HTML error page: reported below */ }
      if (!reply.ok) { log.error(`the Gmail sender did not accept it: ${reply.error ?? `HTTP ${res.status}, is SENDER_URL the web-app address?`}`); process.exitCode = 1; break; }

      // Each address once, the first time it was written to; the schools it covers, as mark-sent records them.
      const schools = [...getSchools().values()];
      const fresh = new Map<string, { email: string; date: string; schools: string[] }>();
      for (const s of [...(reply.history?.sent ?? []), ...(reply.sent ?? [])].sort((a, b) => a.date.localeCompare(b.date))) {
        if (local.has(s.email) || fresh.has(s.email)) continue;
        fresh.set(s.email, { email: s.email, date: s.date, schools: schools.filter((x) => [x.career_email, x.contact_email, x.school_email].some((e) => e?.toLowerCase() === s.email)).map((x) => x.school_key) });
      }
      recordSent([...fresh.values()]);
      const received = reply.history?.received ?? [];
      writeFileSync(join("data", "replies.jsonl"), received.map((r) => JSON.stringify(r)).join("\n") + "\n");
      log.ok(`${local.size} addresses were already in data/sent-log.jsonl; ${fresh.size} more found in Gmail were added`);

      const kinds = (k: Received["kind"]) => received.filter((r) => r.kind === k).sort((a, b) => b.date.localeCompare(a.date));
      log.step(`${kinds("reply").length} replies, ${kinds("auto").length} automatic replies, ${kinds("bounce").length} bounces  ->  data/replies.jsonl`);
      for (const r of kinds("reply")) log.plain(`  ${r.date}  ${r.from.padEnd(36)} ${r.subject.slice(0, 70)}`);
      if (kinds("bounce").length) log.plain(`\n  Bounced (the address is dead; find another for these schools):\n${kinds("bounce").map((r) => `  ${r.date}  ${r.to.join(", ") || r.from}`).join("\n")}`);
      break;
    }

    case "site": {
      const r = await runSite(str(args, "out"), csv(args, "fields"));
      log.plain(`  open ${join(r.dir, "index.html")}`);
      break;
    }

    case "report":
      openLatestReport(str(args, "out"));
      break;

    case "stats":
      printStats();
      break;

    case "help":
    case "--help":
    case "-h":
      log.plain(HELP);
      break;

    default:
      log.error(`unknown command "${args.command}"`);
      log.plain(HELP);
      process.exitCode = 1;
  }
}

// AbortSignal.timeout's timer does not hold the process open, so when only
// stalled requests were left Node exited mid-command, silently, results unprinted.
const keepAlive = setInterval(() => {}, 60_000);
try {
  await main();
} catch (err) {
  log.error((err as Error).stack ?? String(err));
  process.exitCode = 1;
} finally {
  clearInterval(keepAlive);
  closeDb();
}
