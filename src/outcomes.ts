/**
 * What schools said when they answered (Leo, 2026-12-15): they take applications on their own portal or form,
 * they have no vacancy now, or they will not hire foreign teachers. The Gmail sender reads the answers
 * (tools/gmail-sender.gs, action "outcomes"); this file stores them by school key, never by address, and
 * keeps those schools out of the ready queue for a while.
 *
 *   node src/outcomes.ts record <reply.json>   map the sender's answers to schools and remember them
 */

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { log } from "./core/logger.ts";
import { closeDb, getSchools } from "./store/db.ts";

export const OUTCOMES_PATH = join(process.cwd(), "data", "outcomes.jsonl");

export type OutcomeKind = "portal" | "vacancy" | "foreign";
export type Outcome = { key: string; kind: OutcomeKind; link?: string; at: string };

/** How long a school stays out of the queue after each kind of answer. */
const HOLD_DAYS: Record<OutcomeKind, number> = { portal: 365, vacancy: 180, foreign: 365 };

/** The latest answer per school. */
export function loadOutcomes(path = OUTCOMES_PATH): Map<string, Outcome> {
  const out = new Map<string, Outcome>();
  if (!existsSync(path)) return out;
  for (const l of readFileSync(path, "utf8").split("\n")) {
    if (!l) continue;
    try {
      const o = JSON.parse(l) as Outcome;
      const old = out.get(o.key);
      if (!old || o.at >= old.at) out.set(o.key, o);
    } catch { /* torn line */ }
  }
  return out;
}

/** Whether this school's answer still keeps it out of the queue. */
export function heldByOutcome(o: Outcome | undefined, now = Date.now()): boolean {
  return !!o && now - Date.parse(o.at) < HOLD_DAYS[o.kind] * 86_400_000;
}

type Answer = { email: string; kind: string; link?: string; date: string };

function main() {
  const [, , cmd, file] = process.argv;
  if (cmd !== "record" || !file) return log.error("usage: node src/outcomes.ts record <reply.json>");
  let answers: Answer[] = [];
  try { answers = (JSON.parse(readFileSync(file, "utf8")) as { outcomes?: Answer[] }).outcomes ?? []; } catch { return log.info("no answers to record"); }
  const byEmail = new Map<string, string[]>();
  for (const s of getSchools().values()) {
    for (const a of [s.career_email, s.contact_email, s.school_email, ...(s.known_addresses ?? [])]) {
      if (a) byEmail.set(a.toLowerCase(), [...(byEmail.get(a.toLowerCase()) ?? []), s.school_key]);
    }
  }
  closeDb();
  const known = loadOutcomes();
  let added = 0;
  for (const a of answers) {
    if (!/^(?:portal|vacancy|foreign)$/.test(a.kind)) continue;
    for (const key of byEmail.get(a.email.toLowerCase()) ?? []) {
      const old = known.get(key);
      if (old && old.kind === a.kind && old.at >= a.date) continue;
      const o: Outcome = { key, kind: a.kind as OutcomeKind, ...(a.kind === "portal" && a.link ? { link: a.link } : {}), at: a.date };
      appendFileSync(OUTCOMES_PATH, JSON.stringify(o) + "\n");
      known.set(key, o);
      added++;
    }
  }
  // Counts only: the Actions log is public.
  log.ok(`${answers.length} answers read, ${added} new schools set aside (portal, no vacancy or no foreigners)`);
}

if (process.argv[1]?.endsWith("outcomes.ts")) main();
