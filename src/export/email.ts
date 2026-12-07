/**
 * The prepared letters, built to the model in Leo_Sevin_Cover_Letter_Model_and_Method.pdf.
 *
 * Shape, in order: subject, greeting, opening (role + who I am), the hook
 * (one real fact about the school, then a bridge), the payoff (bullets), the
 * closing (availability, website, thanks, an invitation to a short call).
 *
 * The rules that govern every line:
 *   1. Never invent a fact about a school. A fact held for two or more schools
 *      is not evidence about any one of them, so it is not used.
 *   3. Cannot verify it? Leave it out. A shorter letter beats a doubtful fact:
 *      no name found means "Dear Principal and the HR Team"; no fact found
 *      means no hook paragraph, and the letter says so in its flags.
 *   4. Claim only what is true of me — everything about me comes from
 *      config/profile.json and nothing in this file.
 *   5. Flag every gap and clash instead of hiding it: a start date earlier
 *      than my availability, requirements I do not hold, a missing hook.
 *
 * Flags are returned beside the letter, never written into it, so the body can
 * be copied straight into a mail.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { log } from "../core/logger.ts";
import type { Qualification } from "../core/types.ts";
import { assessFit } from "../match/fit.ts";
import { pickDuty, type StrengthKey } from "../match/advertpick.ts";
import type { PrincipalSource } from "./factsource.ts";

export interface Bullet {
  key: string;
  /** Only used when the school's curriculum or advert matches this pattern. */
  when?: string;
  /** Left out when the school's curriculum or advert matches this pattern (so exactly three bullets remain). */
  unless?: string;
  /** Words between ** ** are bold in the formatted version and plain in the plain one. */
  text: string;
}

/** What a school's own fact is about, so the line that follows it can answer in kind. */
export type HookTheme = "innovation" | "responsibility" | "holistic" | "understanding" | "community";

export interface Profile {
  name: string;
  website: string;
  websiteLabel: string;
  signOff: string;
  /** The line under the name. */
  title?: string;
  /** How my name reads in a subject line. */
  subjectName?: string;
  /** Heading above the bullets. */
  bringHeading?: string;
  /** What follows a fact about the school, by what the fact is about. */
  bridges?: Partial<Record<HookTheme, string>>;
  /** Who I am, in two short sentences. */
  intro: string;
  /** Closes the hook: what I already do, then what I would add. */
  bridge: string;
  /** What I answer a quoted advert line with, by which strength fits it. */
  adBridges: Record<StrengthKey, string>;
  /** Used instead of the bridge when no fact about the school was found. */
  bulletsWhenNoHook: string;
  /** About me, never about the school: said when no fact about the school was found. */
  noFactLine?: string;
  /** How I teach PE: the line when the school gives no reason of its own. Never hints at other schools. */
  generalLine?: string;
  /** After a school's own value when none of the themes fit it: a link that claims nothing specific. */
  valueBridge?: string;
  bullets: Bullet[];
  availability: string;
  /** YYYY-MM — the earliest month I can start. */
  availableFrom: string;
  websiteLine: string;
  closing: string;
  /** Said when the advert asks for a curriculum I have not taught: how widely I have planned PE. */
  adaptLine?: string;
  /** My booking page; {calendar} in the closing becomes "my calendar", linked. */
  calendar?: string;
  applyOpening: string;
  speculativeOpening: string;
  groupOpening: string;
  qualifications?: Qualification[];
}

export interface DraftEmail {
  /** The finished message, ready to paste. */
  body: string;
  /** The same message with ** around the words that are bold, for the formatted copy. */
  marked: string;
  subject: string;
  /** Only ever non-empty when no letter could be written at all. */
  missing: string[];
  /** Things to check before sending. Never part of the body. */
  flags: string[];
  /** What the school-specific line rests on: a duty quoted from its advert, a value it states, a PE fact, another fact, or none. */
  hookKind?: "advert" | "value" | "seeks" | "pe" | "school" | "general" | null;
}

let cached: Profile | null = null;

export function loadProfile(): Profile | null {
  if (cached) return cached;
  const path = join(process.cwd(), "config", "profile.json");
  if (!existsSync(path)) return null;
  try {
    cached = JSON.parse(readFileSync(path, "utf8")) as Profile;
    return cached;
  } catch (err) {
    log.warn(`could not read ${path}: ${(err as Error).message}`);
    return null;
  }
}

export function resetProfile(): void {
  cached = null;
}

const fill = (template: string, values: Record<string, string>): string =>
  template.replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? `{${k}}`);

/**
 * Acronyms that must stay shouting when a title is tidied. Anything else that
 * is short and has no vowels — SNA, HCMC, KDU — is almost certainly a school
 * or city code, so it keeps its capitals too.
 */
const KEEP_CAPS = new Set([
  "IB", "PE", "PYP", "MYP", "DP", "AP", "IGCSE", "GCSE", "EAL", "ESL", "ICT",
  "STEM", "SEN", "HOD", "EYFS", "KS1", "KS2", "KS3", "KS4", "KS5", "US", "UK",
  "USA", "UAE", "HR", "PHE", "HPE", "CCA", "ECA", "SNA", "MYP/DP",
]);

/** Connectors that stay lowercase inside a title: "Head of PE", not "Head Of PE". */
const LOWER_IN_TITLE = new Set(["of", "and", "the", "for", "in", "at", "to", "a", "an", "or"]);

/**
 * Boards often shout a job title. Only fully-shouted titles are touched;
 * anything already mixed-case is left exactly as the school wrote it, because
 * the role must match the advert word for word.
 */
export function tidyRole(role: string): string {
  const letters = role.replace(/[^A-Za-z]/g, "");
  if (!letters || letters !== letters.toUpperCase()) return role.trim();

  let seenWord = false;
  return role
    .trim()
    .split(/(\s+|[-–/])/)
    .map((word) => {
      if (!/[A-Za-z]/.test(word)) return word;
      const bare = word.replace(/[^A-Za-z0-9]/g, "");
      const first = !seenWord;
      seenWord = true;

      if (KEEP_CAPS.has(bare)) return word;
      if (bare.length <= 5 && !/[AEIOU]/.test(bare)) return word;
      if (!first && LOWER_IN_TITLE.has(bare.toLowerCase())) return word.toLowerCase();
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join("");
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/**
 * Does the advert want someone sooner than I am free?
 *
 * Reads only an explicit month and year near a word about starting, or an
 * "ASAP". Returns the phrase found, so the flag can quote it.
 */
export function startClash(advert: string, availableFrom: string): string | null {
  const text = advert.replace(/\s+/g, " ");
  if (/\b(?:asap|immediate(?:ly)?\s+(?:start|available|vacancy)|start\s+immediately)\b/i.test(text)) {
    return "advert asks for an immediate start";
  }
  const re = new RegExp(
    `\\b(?:start(?:ing|s)?|commenc\\w*|begin\\w*|join\\w*|from|effective|available)\\b[^.]{0,30}?\\b(${MONTHS.join("|")})\\s+(20\\d{2})\\b`,
    "gi",
  );
  const [fy, fm] = availableFrom.split("-").map(Number);
  for (const m of text.matchAll(re)) {
    const year = Number(m[2]);
    const month = MONTHS.indexOf(m[1]!.toLowerCase()) + 1;
    if (year * 12 + month < fy! * 12 + fm!) return `advert wants a start in ${m[1]} ${m[2]}`;
  }
  return null;
}

/** "Mr Myles Jackson" -> "Myles Jackson". The salutation is "Principal", not "Mr". */
const bareName = (n: string): string => n.replace(/^(?:Mr|Mrs|Ms|Miss|Dr|Prof|Professor)\.?\s+/i, "").trim();

export interface LetterInputs {
  /** Application: the exact role. Speculative: omit. */
  role?: string;
  /** One school, or several for a shared inbox. */
  schools: string[];
  /** Verified, and about this school alone — never a hook shared with another. */
  principal?: string | null;
  /** Where the name was read. Without it the name is used but flagged. */
  principalSource?: PrincipalSource;
  /** Someone confirmed this name once; the confirmation has expired. */
  expiredName?: string;
  schoolHook?: string | null;
  peHook?: string | null;
  curriculum?: string[] | null;
  /** The advert, for requirement gaps and start dates. */
  advertText?: string | null;
  /** A speculative letter: the school's recent PE advert, now closed, only to quote one duty from it. */
  pastAdvertText?: string | null;
}

function listed(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** What a school's fact is about. First match wins; nothing matches, no theme, and the general bridge is used. */
const THEMES: { theme: HookTheme; re: RegExp }[] = [
  { theme: "innovation", re: /innovat|technolog|digital|\bSTEM\b|\blab(?:s|oratories)?\b|robot|coding|\bAI\b|research|forward[- ]think/i },
  { theme: "responsibility", re: /responsib|independen|agency|leadership|\bleaders?\b|service|self[- ]?(?:manage|direct|review|assess)|autonom|student[- ]led|take (?:the )?lead|empower/i },
  { theme: "holistic", re: /holistic|whole[- ]?(?:child|person)|well-?being|all-round|balanced|character|potential|best in every|every (?:child|student|learner)|\bgrowth\b/i },
  { theme: "understanding", re: /inquir|conceptual|critical thinking|deep(?:er)? (?:understanding|learning)|understand|curios|love of learning|lifelong learn|passion for learning|joy of learning|wonder/i },
  { theme: "community", re: /\bcommunit(?:y|ies)\b|\btogether\b|belong|respect|kindness|compassion|caring|collaborat|inclusive|family/i },
];

export function themeOf(text: string): HookTheme | null {
  return THEMES.find((x) => x.re.test(text))?.theme ?? null;
}

const plainOf = (marked: string): string => marked.replace(/\*\*/g, "");

/**
 * The one builder behind every letter, so the three kinds cannot drift apart.
 *
 * Written to Leo_Sevin_Cover_Letter_Instructions: open with the position, then who I am; a
 * short hook that is one verified fact about the school, bridged to what I already do;
 * three bold-led bullets; availability and the website; a short close; the full sign-off.
 */
export function buildLetter(i: LetterInputs): DraftEmail {
  const profile = loadProfile();
  if (!profile) return { body: "", marked: "", subject: "", missing: ["config/profile.json is missing"], flags: [] };

  const flags: string[] = [];
  const group = i.schools.length > 1;
  const schoolText = listed(i.schools);
  const role = i.role ? tidyRole(i.role) : "";

  // A stored fact that stops on a joining word ("…having taught Physical Education as") was cut off
  // when it was read. Said back to a principal it is a broken sentence, so it is left out.
  const dangling = /\b(?:as|a|an|the|of|and|or|to|in|for|with|at|by|on|from|that|which|is|are|such)\s*$/i;
  const whole = (h?: string | null): string | null => (h && !dangling.test(h.trim()) ? h : null);
  // A league for debating or leadership is not a PE fact, however "competing in" it reads.
  const notPe = !!i.peHook && /\b(?:academic|leadership|youth lead|debate|model united|maths?|science|robotic|quiz|spelling)\b/i.test(i.peHook);
  const peHook = notPe ? null : whole(i.peHook);
  const schoolHook = whole(i.schoolHook);
  if ((i.peHook && !notPe && !peHook) || (i.schoolHook && !schoolHook)) flags.push("a stored fact about this school was cut off mid-sentence, so it was left out — add one from their own site");

  const subject = `${profile.subjectName ?? profile.name} — Application: ${role || "PE Teacher"}${group ? "" : ` — ${schoolText}`}`;

  // Greeting. A name only when we hold one that a person confirmed; never a placeholder.
  let greeting = "Dear Principal and the HR Team,";
  if (!group && i.principal) {
    const src = i.principalSource;
    const name = bareName(i.principal);
    if (src?.kind === "verified") {
      greeting = `Dear Principal ${name} and the HR Team,`;
    } else {
      /*
       * Never used. Reading a name off a page by pattern cannot be made certain — menu words,
       * the next line of text, a deputy — and a wrong name in an application is worse than none,
       * so the greeting stays "Dear Principal" until a person confirms it. The candidate is
       * offered in the flags with where it was read, so confirming takes a moment.
       */
      const where = src?.kind === "school-page" && src.where ? `read from ${src.where}` : src?.kind === "advert" ? "found only in a job advert" : "of unrecorded source";
      flags.push(`possible principal "${name}" (${where}) is NOT used — not confirmed. Check it on the school's own page; if right, run: npm run verify-name`);
    }
  } else if (!group && i.expiredName) {
    flags.push(`"${i.expiredName}" was confirmed as principal here before, but that was over nine months ago — confirm it again to use the name`);
  } else if (group) {
    greeting = "Dear HR Team,";
  }

  const opening = role
    ? fill(profile.applyOpening, { role, school: schoolText })
    : fill(group ? profile.groupOpening : profile.speculativeOpening, { school: schoolText });

  const advert = i.advertText ?? "";

  /*
   * The hook: one real fact, then what I already do and would add.
   *
   * For an application the best fact is a duty from the advert itself, quoted exactly. Failing
   * that, a fact read off the school's own pages, answered by the bridge that fits what the
   * fact is about (innovation, student responsibility, holistic assessment, deep understanding).
   * Failing that, no hook, and the flags say so. A group inbox has no single school to say a
   * fact about, so it gets none.
   */
  // A closed advert still says, in the school's words, what it wants from a PE teacher; it is quoted, never applied to.
  const pastDuty = !group && !role && i.pastAdvertText ? pickDuty(i.pastAdvertText) : null;
  // Answering a duty that names a course I do not teach ("A-Level/BTEC") would claim it; no flag would catch that here.
  const duty = group ? null : role ? pickDuty(advert) : pastDuty && !assessFit(pastDuty.sentence, profile.qualifications ?? []).gaps.length ? pastDuty : null;
  const bridgeFor = (fact: string): string => {
    const theme = themeOf(fact);
    return (theme && profile.bridges?.[theme]) || profile.bridge;
  };
  // A value the school states itself leads, ahead of a facility or an age: it is the reason to want this school.
  const value = schoolHook ? /^states its (mission|values|vision) as (.+)$/.exec(schoolHook) : null;
  const valueLine = !group && value ? `I was drawn to your ${value[1]}: ${value[2]}.` : null;
  // What the school's careers page says it looks for in teachers, quoted.
  const seeks = !group && schoolHook ? /^says on its careers page (.+)$/.exec(schoolHook) : null;
  // A league or sports programme says what the school does in PE; a facility or an age is no reason to want it.
  const strongPe = !!peHook && /^(?:competing in|your sports programme)\b/.test(peHook);
  // No reason of the school's own: how I teach PE. It is about me,
  // so nothing in it can be wrong about the school.
  const general = profile.generalLine && (group || (!duty && !valueLine && !seeks && !strongPe))
    ? fill(profile.generalLine, { school: group ? "your schools" : schoolText })
    : null;
  const hook = general
    ? general
    : group
    ? null
    : duty
      ? `One line in your ${role ? "" : "recent PE "}advert stood out: "${duty.sentence}." ${profile.adBridges[duty.key]}`
      : valueLine
        ? `${valueLine} ${themeOf(schoolHook!) ? bridgeFor(schoolHook!) : profile.valueBridge ?? profile.bridge}`
      : seeks
        ? `Your careers page says: ${seeks[1]}. ${bridgeFor(schoolHook!)}`
      : peHook
        ? `I noticed ${peHook.replace(/^competing in /, "your teams compete in ")}. ${(/^(?:competing in|your sports programme)\b/.test(peHook) && profile.adBridges.events) || bridgeFor(peHook)}`
        : schoolHook
          ? `${i.schools[0]} ${schoolHook}. ${bridgeFor(schoolHook)}`
          : null;
  // No fact: a line about me, not a claim about them, so nothing here can be wrong about the school.
  const shownHook = hook ?? (!group ? profile.noFactLine ?? null : null);
  if (!hook && !group && !profile.noFactLine) flags.push("no specific fact found for this school — add one from their own site before sending");

  const evidence = `${(i.curriculum ?? []).join(" ")} ${advert} ${peHook ?? ""}`;
  const bullets = profile.bullets
    .filter((b) => !b.when || new RegExp(b.when, "i").test(evidence))
    .filter((b) => !b.unless || !new RegExp(b.unless, "i").test(evidence))
    // The strength that answers the advert's line goes first.
    .sort((a, b) => Number(b.key === duty?.key) - Number(a.key === duty?.key))
    .map((b) => `• ${b.text}`);

  // A curriculum I have not taught (IB, A Level, BTEC, British) no longer holds the letter: it says I adapt
  // (Leo, 2026-12-07), and never claims that curriculum. Any other gap still holds it.
  let adapt: string | null = null;
  if (advert) {
    const clash = startClash(advert, profile.availableFrom);
    if (clash) flags.push(`${clash}, but I am free from ${profile.availableFrom}`);
    const fit = assessFit(advert, profile.qualifications ?? []);
    for (const gap of fit.gaps) {
      if (profile.adaptLine && /^(?:IB\b|A Level|BTEC|British curriculum)/.test(gap)) adapt = profile.adaptLine;
      else flags.push(`advert asks for ${gap}, which is not in my profile`);
    }
  }

  const marked = [
    greeting,
    "",
    `${opening} ${profile.intro}`,
    "",
    ...(shownHook ? [shownHook, ""] : []),
    ...(adapt ? [adapt, ""] : []),
    `**${profile.bringHeading ?? "WHAT I WOULD BRING"}**`,
    ...bullets,
    "",
    `${profile.availability} ${fill(profile.websiteLine, { website: `${profile.websiteLabel}: ${profile.website}` })}`,
    "",
    fill(profile.closing, { calendar: `my calendar: ${profile.calendar ?? ""}` }),
    "",
    `${profile.signOff},`,
    profile.name,
    ...(profile.title ? [profile.title] : []),
  ].join("\n");

  const hookKind = general ? "general" : group ? null : duty ? "advert" : valueLine ? "value" : seeks ? "seeks" : peHook ? "pe" : schoolHook ? "school" : null;
  return { body: plainOf(marked), marked, subject, missing: [], flags, hookKind };
}
// ---- the three kinds of letter -------------------------------------------

export interface EmailInputs {
  role: string;
  school: string;
  principal?: string | null;
  principalSource?: PrincipalSource;
  expiredName?: string;
  schoolHook?: string | null;
  peHook?: string | null;
  advertText?: string | null;
  curriculum?: string[] | null;
}

/** A letter answering a specific advert. */
export function draftEmail(i: EmailInputs): DraftEmail {
  return buildLetter({
    role: i.role,
    schools: [i.school],
    principal: i.principal,
    principalSource: i.principalSource,
    expiredName: i.expiredName,
    schoolHook: i.schoolHook,
    peHook: i.peHook,
    advertText: i.advertText,
    curriculum: i.curriculum,
  });
}

export interface SpeculativeInputs {
  school: string;
  principal?: string | null;
  principalSource?: PrincipalSource;
  expiredName?: string;
  schoolHook?: string | null;
  peHook?: string | null;
  accreditation?: string | null;
  curriculum?: string[] | null;
  studentCount?: number | null;
  /** The school's recent PE advert, now closed: one duty is quoted from it. */
  pastAdvertText?: string | null;
}

/** A letter to a school that is not advertising. */
export function speculativeEmail(i: SpeculativeInputs): DraftEmail {
  return buildLetter({
    schools: [i.school],
    principal: i.principal,
    principalSource: i.principalSource,
    expiredName: i.expiredName,
    schoolHook: i.schoolHook,
    peHook: i.peHook,
    curriculum: i.curriculum,
    pastAdvertText: i.pastAdvertText,
  });
}

export interface GroupInputs {
  schools: string[];
  country?: string | null;
  city?: string | null;
}

/**
 * One letter to a shared inbox covering several schools. It says nothing
 * specific about any of them — that would be a fact about one school sent to
 * an address that reads for all of them.
 */
export function groupSpeculativeEmail(i: GroupInputs): DraftEmail {
  if (i.schools.length < 2) return { body: "", marked: "", subject: "", missing: ["not a group address"], flags: [] };
  return buildLetter({ schools: i.schools });
}

/** ["CIS","WASC","IB"] -> "CIS, WASC and IB". */
function andList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

export interface FactInputs {
  school: string;
  schoolHook?: string | null;
  accreditation?: string | null;
  curriculum?: string[] | null;
  studentCount?: number | null;
}

/**
 * Whether anything verified is held about a school, for "is this ready to
 * write". Not used in the letter itself: accreditation and curriculum are
 * shared by many schools, so they make a weak hook and are never said back.
 */
export function schoolFact(i: FactInputs): string | null {
  if (i.schoolHook) return `${i.school} ${i.schoolHook}`;
  const parts: string[] = [];
  if (i.accreditation) parts.push(`accredited by ${andList(i.accreditation.split(/\s*,\s*/).filter(Boolean))}`);
  const cur = i.curriculum?.filter(Boolean).slice(0, 3) ?? [];
  if (cur.length) parts.push(`runs ${andList(cur)}`);
  return parts.length ? `${i.school} is ${parts.join(" and ")}` : null;
}

/**
 * The cell for the Prepared Email column: the letter. Flags have their own
 * column, so the cell can be copied whole.
 */
export function emailCell(draft: DraftEmail, website?: string | null): string {
  if (draft.body) return draft.body;
  if (!draft.missing.length) return "";
  const where = website ? `: ${website}` : "";
  return `NEEDS: ${draft.missing.join(", ")}${where}`;
}
