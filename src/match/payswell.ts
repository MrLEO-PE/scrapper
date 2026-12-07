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
export function sendOrder(s: Money & { rankShare: number | null }): [number, number, number] {
  const fee = s.fee_high ? toUsd(s.fee_high, s.fee_currency) ?? 0 : 0;
  return [paysWell(s) ? 0 : 1, s.rankShare ?? 1, -fee];
}

export function byOrder(a: [number, number, number], b: [number, number, number]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}
