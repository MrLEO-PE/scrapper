/**
 * What the scraper has learned about one school over time, in one line for its letter card in the Sender tab
 * (Leo, 2026-12-22: the data should keep growing more exact about each school's routine and package).
 *
 * It needs no store of its own: jobs.db keeps every PE advert ever seen, closed ones too, and outcomes.jsonl
 * keeps each school's answer by school. Every hiring season adds adverts; from the second year the months a
 * school recruits in show as a routine. Public facts only, never who you wrote to.
 */

import { getDb } from "../store/db.ts";
import { loadOutcomes, type Outcome } from "../outcomes.ts";

export interface MemoJob {
  school_key: string;
  title: string;
  first_seen_at: string;
  salary_json: string | null;
  benefits_json: string | null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const PER: Record<string, string> = { MONTHLY: "a month", ANNUAL: "a year", ANNUALLY: "a year", WEEKLY: "a week", DAILY: "a day", HOURLY: "an hour" };
const ANSWER: Record<string, string> = { vacancy: "no PE post", portal: "apply on their form", foreign: "no foreign teachers" };

const when = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1] ?? "?"} ${iso.slice(0, 4)}`;

/** An advert's pay as written, when it has numbers: "4,600–6,000 USD a month". */
function payText(json: string | null): string {
  if (!json) return "";
  try {
    const s = JSON.parse(json) as { min?: number; max?: number; currency?: string; period?: string };
    const nums = [s.min, s.max].filter((x): x is number => typeof x === "number" && x > 0);
    if (!nums.length) return "";
    const range = [...new Set(nums)].map((x) => x.toLocaleString("en-US")).join("–");
    return [range, s.currency, s.period ? PER[s.period.toUpperCase()] : ""].filter(Boolean).join(" ");
  } catch {
    return "";
  }
}

/** The benefits adverts name most often, at most four; board noise ("$53", bullet blobs) left out. */
function benefitsSeen(jobs: MemoJob[]): string[] {
  const count = new Map<string, number>();
  for (const j of jobs) {
    let list: unknown = [];
    try { list = JSON.parse(j.benefits_json ?? "[]"); } catch { /* unreadable: none */ }
    if (!Array.isArray(list)) continue;
    const items = list.flatMap((b) => String(b).split(/\n|•/)).map((b) => b.trim().toLowerCase()).filter((b) => b.length >= 3 && b.length <= 40 && !/^[$\d]/.test(b));
    for (const b of new Set(items)) count.set(b, (count.get(b) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 4).map(([b]) => b);
}

/** The line: adverts (latest first), the months it recruits in most years, pay and benefits seen, the last answer. */
export function memoFor(jobs: MemoJob[], outcome?: Outcome): string {
  const parts: string[] = [];
  const latest = [...jobs].sort((a, b) => b.first_seen_at.localeCompare(a.first_seen_at));
  const titles = new Set<string>();
  const ads = latest.filter((j) => {
    const k = j.title.trim().toLowerCase();
    return titles.has(k) ? false : (titles.add(k), true);
  });
  if (ads.length) parts.push(`PE adverts: ${ads.slice(0, 3).map((j) => `${j.title.trim()} (${when(j.first_seen_at)})`).join(", ")}${ads.length > 3 ? `, +${ads.length - 3} more` : ""}`);
  // A routine needs two hiring seasons: one year of adverts is only a date.
  const yearsByMonth = new Map<number, Set<string>>();
  for (const j of jobs) {
    const m = Number(j.first_seen_at.slice(5, 7)) - 1;
    (yearsByMonth.get(m) ?? yearsByMonth.set(m, new Set()).get(m)!).add(j.first_seen_at.slice(0, 4));
  }
  const usual = [...yearsByMonth].filter(([, years]) => years.size >= 2).map(([m]) => m).sort((a, b) => a - b);
  if (usual.length) parts.push(`recruits most years in ${usual.map((m) => MONTHS[m]).join(", ")}`);
  const pay = latest.map((j) => payText(j.salary_json)).find(Boolean);
  if (pay) parts.push(`pay seen: ${pay}`);
  const perks = benefitsSeen(jobs);
  if (perks.length) parts.push(`benefits seen: ${perks.join(", ")}`);
  if (outcome && ANSWER[outcome.kind]) parts.push(`last answer: ${ANSWER[outcome.kind]} (${when(outcome.at)})`);
  return parts.join(" · ");
}

/** The line for each of these schools that has one. */
export function schoolMemos(keys: string[]): Map<string, string> {
  const want = new Set(keys);
  const rows = getDb()
    .prepare("SELECT school_key, title, first_seen_at, salary_json, benefits_json FROM jobs WHERE is_pe = 1 AND school_key IS NOT NULL")
    .all() as unknown as MemoJob[];
  const by = new Map<string, MemoJob[]>();
  for (const r of rows) if (want.has(r.school_key)) (by.get(r.school_key) ?? by.set(r.school_key, []).get(r.school_key)!).push(r);
  const outcomes = loadOutcomes();
  const out = new Map<string, string>();
  for (const k of want) {
    const m = memoFor(by.get(k) ?? [], outcomes.get(k));
    if (m) out.set(k, m);
  }
  return out;
}
