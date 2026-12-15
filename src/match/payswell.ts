/**
 * Which schools come first: those that can pay well, then the best-placed in their country.
 *
 * Used twice: the value scan reads the best-paying schools' sites first, and the ready queue
 * lists letters top school first, so the Gmail sender writes to them in that order within each
 * destination you pick.
 */

import type { SchoolRow } from "../store/db.ts";
import { salaryToUsdAverage } from "../enrich/salary.ts";
import { toUsd } from "../enrich/fx.ts";

/** Your order after the well-paying schools; every other target country follows. */
export const FIRST_COUNTRIES = ["china", "vietnam", "malaysia", "indonesia"];
/** About 3,000 USD a month. An advertised figure may be gross; that is the best evidence there is. */
const WELL_PAID_USD_YEAR = 36_000;
/**
 * Where no salary is published, top yearly tuition stands in for what a school can pay.
 * shortcut: a rule of thumb, not a fact about any school (it orders the work, it is never
 * written in a letter); replace it when enough schools publish salaries to calibrate it.
 */
const HIGH_FEE_USD_YEAR = 20_000;

export type Money = Pick<SchoolRow, "salary_json" | "salary_basis" | "fee_high" | "fee_currency">;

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

/** Scan order: well-paying first, then your country order, then the dearest school first. */
export function scanOrder(s: Money & { country: string | null }): [number, number, number] {
  const c = FIRST_COUNTRIES.indexOf((s.country ?? "").trim().toLowerCase());
  const fee = s.fee_high ? toUsd(s.fee_high, s.fee_currency) ?? 0 : 0;
  return [paysWell(s) ? 0 : 1, c < 0 ? FIRST_COUNTRIES.length : c, -fee];
}

/**
 * Sending order, top school first: well-paying, then its place in its country (a share, so 3rd
 * of 40 beats 10th of 40 wherever the country), then the dearest. Unranked schools go last.
 */
export function sendOrder(s: Money & { rankShare: number | null; package_score?: number | null }): [number, number, number] {
  const fee = s.fee_high ? toUsd(s.fee_high, s.fee_currency) ?? 0 : 0;
  return [payTier(s), s.rankShare ?? 1, -fee];
}

/**
 * A language centre, a tutoring firm, a recruiter or a company: not an international school (Leo, 2026-12-11,
 * "focus on international schools"). Explicit patterns on purpose: "The English College Dubai" and "Beijing
 * SMIC Private School - English Track" are schools, so "english" alone never counts.
 */
const NOT_A_SCHOOL =
  /(?:\b(?:i?tutor(?:s|ing|group)?|itutor\w*|study abroad|consulting|consultancy|recruit(?:ment|ing|ers?)|staffing|agency|company|education exchange|vipkid|qkids|lingoace|dada|blingabc|little fox|(?:training|language) (?:centre|center|organi[sz]ation)|language link|51talk|school of english|learning (?:centre|center)|english (?:first|1|one|excel|training|classroom|corner|centre|center)|(?:kids|best learning|houhai|landi|whales|apax|uncle sam|sesame street|american tpr|spark|morris allen)\s+english|ef (?:education|english|in)|co\.,? ?ltd)\b|(?:^|[\s,])ltd\b)/i;

export function notASchool(names: string[]): boolean {
  return names.length > 0 && names.every((n) => NOT_A_SCHOOL.test(n));
}

/**
 * A school whose name says it is religious is left out (Leo, 2026-12-15, "delete all the religious schools").
 * shortcut: names only; a school that hides its faith in its ethos text is not caught, scan site text to upgrade.
 */
const RELIGIOUS =
  /\b(?:christian|catholic|lutheran|adventist|baptist|methodist|presbyterian|anglican|evangelical|pentecostal|jesuit|marist|salesian|lasallian|la salle|benedictine|dominican|franciscan|carmelite|ursuline|islamic|muslim|madrasah|madrasa|buddhist|hindu|jewish|hebrew|yeshiva|quran|bible|church|cathedral|parish|sacred heart|our lady|good shepherd|holy (?:cross|family|spirit|trinity|child|angels|rosary|name)|saint (?:jude|joseph|mary|paul|peter|francis|john|thomas)|grace international)\b/i;

export function religious(names: string[]): boolean {
  return names.length > 0 && names.every((n) => RELIGIOUS.test(n));
}

/** About 3,000 USD a month, the figure you set; only a published salary counts here, never a fee. */
const WELL_PAID_USD_MONTH = WELL_PAID_USD_YEAR / 12;

/** Published monthly pay in USD, or null when the school publishes a text only ("competitive") or nothing. */
export function publishedUsdMonth(s: Money): number | null {
  if (!s.salary_json || !/^(?:advert|advert-text|job-pack|school-site)$/.test(s.salary_basis ?? "")) return null;
  try {
    const usd = salaryToUsdAverage(JSON.parse(s.salary_json));
    return usd == null ? null : usd / 12;
  } catch { return null; }
}

/** A school that publishes pay below about 3,000 USD a month is left out; pay unknown stays in. */
export function knownLowPay(s: Money): boolean {
  const m = publishedUsdMonth(s);
  return m != null && m < WELL_PAID_USD_MONTH;
}

/**
 * How well the package pays, best first (Leo, 2026-12-11):
 * 0 published pay of 3,000 USD+ a month with real benefits; 1 published pay of 3,000 USD+; 2 top fees of 20,000 USD+ a year
 * (likely to pay well, unproven); 3 "competitive" with housing, flights or tax-free listed; 4 nothing known.
 */
export function payTier(s: Money & { package_score?: number | null }): 0 | 1 | 2 | 3 | 4 {
  const m = publishedUsdMonth(s);
  const benefits = (s.package_score ?? 0) >= 30;
  if (m != null && m >= WELL_PAID_USD_MONTH) return benefits ? 0 : 1;
  if (paysWell(s)) return 2;
  return benefits ? 3 : 4;
}

export function byOrder(a: [number, number, number], b: [number, number, number]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}
