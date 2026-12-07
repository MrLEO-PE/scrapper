/**
 * Turns the schools table into the thing you actually send: one row per
 * recipient address, never one per school.
 *
 * Two problems this exists to solve, both found by looking at the real data
 * rather than assuming the schema already prevented them:
 *
 *  1. 66 addresses in the database are shared by two or more schools — a
 *     group careers inbox, a regional HR contact. Treating each school as its
 *     own row would write that one inbox several separate "letters", each
 *     claiming to be specifically about a different campus. That is not a
 *     personalisation bug, it is proof of a mail-merge blast to the one
 *     person positioned to notice.
 *
 *  2. 59% of the prose "school hooks" this codebase extracts turn out to be
 *     boilerplate shared across many schools — "has been going since 1996"
 *     appeared on 24 of them, which cannot all be true. A hook that reads as
 *     specific but is actually generic is worse than an honestly generic
 *     sentence, because it is the one a recipient is most likely to check.
 *     So a hook seen on more than one school is never trusted here; it falls
 *     back to the structured facts (accreditation, curriculum, roll) that are
 *     unimpressive but true.
 */

import type { SchoolRow } from "../store/db.ts";
import { draftEmail, groupSpeculativeEmail, speculativeEmail } from "./email.ts";
import { pickDuty } from "../match/advertpick.ts";
import { trustedPeHook, trustedSchoolHook } from "./hooktrust.ts";
import { principalFor } from "./factsource.ts";
import { ledgerState } from "../ledger.ts";
import { loadSentLog, monthsSinceSent, type SentRecord } from "../sentlog.ts";
import { loadSkipLog, type SkipRecord } from "../skiplog.ts";
import { RANK_BASIS_LABEL } from "../match/packagevalue.ts";
import { knownForm, type FormKind } from "../enrich/knownforms.ts";
import { classifyEmail } from "../enrich/email.ts";
import { queryJobs } from "../store/db.ts";

export type RecipientTier = "careers" | "named" | "general";
/** unique: a fact held for this school alone. none: the letter is written without a hook. group: a shared inbox. */
export type FactQuality = "unique" | "none" | "group";

export interface Recipient {
  email: string;
  tier: RecipientTier;
  schools: SchoolRow[];
  country: string | null;
  city: string | null;
  /** Best (lowest) country_rank across the schools this address covers. */
  rank: number | null;
  /** How many schools in this country are ranked, so a rank can be read as a share (3 of 40). */
  rankOf: number | null;
  /** The best-placed school's rank as a share of its country, 0–1 (smaller is better). */
  rankShare: number | null;
  /** What the rank was decided on, in words. */
  rankBasis: string | null;
  contactName: string | null;
  factQuality: FactQuality;
  /** What the letter's school-specific line rests on (see DraftEmail.hookKind); null for a shared inbox or no line. */
  hookKind: "advert" | "value" | "seeks" | "pe" | "school" | "general" | null;
  subject: string;
  body: string;
  /** The same letter with ** around the words that are bold, for the formatted copy. */
  marked: string;
  /** Non-empty only when no letter could be written at all. */
  missing: string[];
  /** Things to check before sending; never part of the body. */
  flags: string[];
  /** Positions already applied for at these schools, from the permanent record. */
  applications: { at: string; title: string; school: string }[];
  /** Roles at these schools you decided against. */
  skippedCount: number;
  /** Applied within the last 60 days — a speculative email now would cross it. */
  appliedRecently: boolean;
  lastSent: SentRecord | undefined;
  /** Marked not interested, from the permanent record. */
  skipped: SkipRecord | undefined;
  /** Every other address on file for these schools. Any of them reaches the school, and a letter can be forwarded from it. */
  others: { email: string; kind: string; score: number }[];
  /** What the letter builder needs to know about the school, gathered in one place. */
  brief: {
    website: string | null;
    careersPage: string | null;
    curriculum: string[];
    /** Open PE vacancies at these schools, from the job boards. */
    jobs: { title: string; url: string; deadline: string | null; school: string }[];
    /** Who to address, and how sure that is. Null for a shared inbox. */
    principal: string | null;
    schoolFact: string | null;
    peFact: string | null;
  };
  /** The school's application form to fill in alongside the letter, when one is known. */
  form: { kind: FormKind; url: string; school: string } | undefined;
  monthsSinceSent: number | null;
}

const NOT_MY_POST = /\b(?:relief|daily[\s-]rated|part[\s-]?time|hourly|substitute|supply|cover|intern|assistant|coach|football|soccer)\b/i;

/** The one address to write to for a school, in the order a careers address beats everything else. */
function resolveAddress(s: SchoolRow): { email: string; tier: RecipientTier } | null {
  if (s.career_email) return { email: s.career_email, tier: "careers" };
  // A careers or HR address the school publishes beats a named contact or the general inbox for an application.
  const hr = (s.known_addresses ?? []).map((a) => ({ a, k: classifyEmail(a, "", "html").kind })).find((x) => x.k === "careers" || x.k === "hr");
  if (hr) return { email: hr.a, tier: "careers" };
  if (s.contact_email) return { email: s.contact_email, tier: "named" };
  if (s.school_email) return { email: s.school_email, tier: "general" };
  return null;
}

function commonValue<T>(values: (T | null)[]): T | null {
  const unique = new Set(values.filter((v): v is T => v != null));
  return unique.size === 1 ? [...unique][0]! : null;
}

export function buildRecipients(allSchools: SchoolRow[], sentLogPath?: string, skipLogPath?: string): Recipient[] {
  const sentLog = loadSentLog(sentLogPath);
  const skipLog = loadSkipLog(skipLogPath);
  const decided = ledgerState();
  const RECENT_DAYS = 60;

  const groups = new Map<string, { tier: RecipientTier; schools: SchoolRow[] }>();
  for (const s of allSchools) {
    const resolved = resolveAddress(s);
    if (!resolved) continue;
    const key = resolved.email.toLowerCase();
    const g = groups.get(key);
    if (g) {
      g.schools.push(s);
      // A careers address beats a name beats a general one, no matter which
      // school happened to be read first.
      const rank: Record<RecipientTier, number> = { careers: 0, named: 1, general: 2 };
      if (rank[resolved.tier] < rank[g.tier]) g.tier = resolved.tier;
    } else {
      groups.set(key, { tier: resolved.tier, schools: [s] });
    }
  }

  // How many schools each country has ranked, to turn a rank into a share.
  const rankedIn = new Map<string, number>();
  for (const s of allSchools) if (s.country && s.country_rank != null) rankedIn.set(s.country, (rankedIn.get(s.country) ?? 0) + 1);

  // Forms attached to a school's own adverts, for schools whose careers page links none.
  const advertForms = new Map<string, { kind: FormKind; url: string }>();
  for (const j of queryJobs({ peOnly: false, status: "any" })) {
    if (j.school_key && j.app_form_url && (j.app_form === "word" || j.app_form === "pdf" || j.app_form === "online") && !advertForms.has(j.school_key))
      advertForms.set(j.school_key, { kind: j.app_form, url: j.app_form_url });
  }

  // Open PE vacancies by school, for the brief that goes to the letter builder.
  const openJobs = new Map<string, { title: string; url: string; deadline: string | null; description: string }[]>();
  for (const j of queryJobs({ peOnly: true, status: "open" })) {
    if (!j.school_key) continue;
    openJobs.set(j.school_key, [...(openJobs.get(j.school_key) ?? []), { title: j.title, url: j.url, deadline: j.deadline_at, description: j.description ?? "" }]);
  }

  // Recent PE adverts now closed (18 months), newest first: what the school asked of a PE teacher, in its words.
  const pastAdverts = new Map<string, { title: string; description: string; at: number }[]>();
  for (const j of queryJobs({ peOnly: true, status: "any" })) {
    const at = Date.parse(j.posted_at ?? j.first_seen_at ?? "");
    if (!j.school_key || j.status === "open" || !j.description || !(Date.now() - at < 540 * 86_400_000)) continue;
    pastAdverts.set(j.school_key, [...(pastAdverts.get(j.school_key) ?? []), { title: j.title, description: j.description, at }]);
  }
  for (const list of pastAdverts.values()) list.sort((a, b) => b.at - a.at);

  const recipients: Recipient[] = [];
  for (const [email, { tier, schools }] of groups) {
    const rank = schools.reduce<number | null>(
      (best, s) => (s.country_rank != null && (best == null || s.country_rank < best) ? s.country_rank : best),
      null,
    );
    // The best-placed of the schools this address covers, and what put it there.
    const placed = schools.filter((s) => s.country_rank != null).sort((a, b) => a.country_rank! - b.country_rank!)[0];
    const rankOf = placed?.country ? (rankedIn.get(placed.country) ?? null) : null;
    const rankShare = placed && rankOf ? placed.country_rank! / rankOf : null;
    const rankBasis = placed?.rank_basis ? (RANK_BASIS_LABEL[placed.rank_basis as keyof typeof RANK_BASIS_LABEL] ?? null) : null;
    // Written to before at any address these schools publish counts: a second address is still the same school.
    // The most recent send wins, so the two-month rule counts from the last letter, whichever inbox it went to.
    const rec = [email, ...schools.flatMap((s) => [s.career_email, s.contact_email, s.school_email, ...(s.known_addresses ?? [])])]
      .map((a) => (a ? sentLog.get(a.toLowerCase()) : undefined))
      .filter((x): x is SentRecord => !!x)
      .sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
    const keys = new Set(schools.map((s) => s.school_key));
    const applications = [...decided.applied.values()]
      .filter((e) => e.school_key && keys.has(e.school_key))
      .map((e) => ({ at: e.at, title: e.title, school: e.school ?? "" }));
    const skippedCount = [...decided.skipped.values()].filter((e) => e.school_key && keys.has(e.school_key)).length;
    const appliedRecently = applications.some((a) => Date.now() - Date.parse(a.at) < RECENT_DAYS * 86_400_000);
    const history = { applications, skippedCount, appliedRecently };
    const base = {
      ...history,
      email,
      tier,
      schools,
      country: commonValue(schools.map((s) => s.country)) ?? (schools.length > 1 ? "Multiple" : null),
      city: commonValue(schools.map((s) => s.city)),
      rank,
      rankOf,
      rankShare,
      rankBasis,
      lastSent: rec,
      skipped: skipLog.get(email),
      brief: {
        website: schools.find((s) => s.website)?.website ?? null,
        careersPage: schools.find((s) => s.careers_url)?.careers_url ?? null,
        curriculum: [...new Set(schools.flatMap((s) => { try { return s.curriculum_json ? (JSON.parse(s.curriculum_json) as string[]) : []; } catch { return []; } }))],
        jobs: schools.flatMap((s) => (openJobs.get(s.school_key) ?? []).map((j) => ({ ...j, school: s.name }))),
        principal: (() => {
          if (schools.length !== 1) return null;
          const pf = principalFor(schools[0]!);
          if (!pf.principal) return null;
          return pf.principalSource?.kind === "verified"
            ? `${pf.principal} (confirmed on the school's own page)`
            : `${pf.principal} — NOT confirmed (read from ${pf.principalSource?.where ?? "a job advert"}); check the school's own page before greeting by name`;
        })(),
        schoolFact: schools.length === 1 ? trustedSchoolHook(schools[0]!.school_hook) : null,
        peFact: schools.length === 1 ? trustedPeHook(schools[0]!.pe_hook) : null,
      },
      others: [...new Set(schools.flatMap((s) => s.known_addresses ?? []))]
        .filter((a) => a !== email)
        .map((a) => {
          const c = classifyEmail(a, "", "html");
          return { email: a, kind: c.kind, score: c.score };
        })
        .sort((a, b) => b.score - a.score || a.email.localeCompare(b.email)),
      form: (() => {
        for (const s of schools) {
          const f = knownForm(s.school_key) ?? advertForms.get(s.school_key);
          if (f) return { kind: f.kind, url: f.url, school: s.name };
        }
        return undefined;
      })(),
      monthsSinceSent: monthsSinceSent(rec),
    };

    if (schools.length > 1) {
      const draft = groupSpeculativeEmail({
        schools: schools.map((s) => s.name),
        country: commonValue(schools.map((s) => s.country)),
        city: commonValue(schools.map((s) => s.city)),
      });
      recipients.push({
        ...base,
        contactName: null,
        factQuality: "group",
        hookKind: draft.hookKind ?? null,
        subject: draft.subject,
        body: draft.body,
        marked: draft.marked,
        missing: draft.missing,
        flags: draft.flags,
      });
      continue;
    }

    const s = schools[0]!;
    const schoolHook = trustedSchoolHook(s.school_hook);
    const peHook = trustedPeHook(s.pe_hook);
    const facts = {
      school: s.name,
      // Only the principal is greeted by name. A Director of Sport or an HR
      // contact is somebody to write TO, not somebody to call "Principal".
      ...principalFor(s),
      schoolHook,
      peHook,
      curriculum: s.curriculum_json ? (JSON.parse(s.curriculum_json) as string[]) : null,
    };
    // An open PE advert with a duty I can answer makes this an application to that post, quoting the duty.
    // Not a relief, part-time, hourly or coach-only post, nor a football specialist (profile: never claim football).
    const job = (openJobs.get(s.school_key) ?? []).find((j) => !NOT_MY_POST.test(j.title) && pickDuty(j.description));
    // A bilingual title ("PE Teacher 体育老师") keeps its English half in an English letter.
    const role = job?.title.replace(/[㐀-鿿]+/g, " ").replace(/\s+/g, " ").trim();
    // No open post: a duty from the school's recent PE advert, quoted in a speculative letter.
    const past = (pastAdverts.get(s.school_key) ?? []).find((j) => !NOT_MY_POST.test(j.title) && pickDuty(j.description));
    const draft = job && role ? draftEmail({ ...facts, role, advertText: job.description }) : speculativeEmail({ ...facts, pastAdvertText: past?.description ?? null });

    recipients.push({
      ...base,
      // Only a name a person has confirmed. A candidate read off a page is
      // not shown as though it were the contact.
      contactName: principalFor(s).principalSource?.kind === "verified" ? principalFor(s).principal : null,
      factQuality: schoolHook || peHook || draft.hookKind === "advert" ? "unique" : "none",
      hookKind: draft.hookKind ?? null,
      subject: draft.subject,
      body: draft.body,
      marked: draft.marked,
      missing: draft.missing,
      flags: draft.flags,
    });
  }

  return recipients;
}
