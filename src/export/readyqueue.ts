/**
 * The letters that need nothing from a person, laid out for whoever (or
 * whatever) does the Gmail clicking.
 *
 * A letter is ready only when it is complete AND true: an address, no flags,
 * a fact held for this school alone, nobody written to or ruled out already.
 * Anything else stays on the Email tab for a human. The file is written under
 * data/, which is gitignored — the repo is public and this holds real
 * recipients and the path to the CV.
 */

import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildRecipients, type Recipient } from "./recipients.ts";
import type { SchoolRow } from "../store/db.ts";
import { byOrder, knownLowPay, notASchool, religious, sendOrder } from "../match/payswell.ts";
import { AGENCY_ADDRESS, deadMailDomains, domainOf, loadBounced, usableAddress } from "./mailcheck.ts";
import { loadFaith } from "./../faithscan.ts";
import { heldByOutcome, loadOutcomes } from "../outcomes.ts";
import { loadPortals } from "../portalscan.ts";
import { classifyEmail } from "../enrich/email.ts";
import { schoolMemos } from "./schoolmemo.ts";

export const READY_QUEUE_PATH = join(process.cwd(), "data", "ready-queue.json");
export const SHEET_QUEUE_PATH = join(process.cwd(), "data", "sheet-queue.csv");

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The marked letter as Gmail-pasteable HTML: bold where bold, "my website" as a real link. */
export function letterHtml(marked: string): string {
  const inline = (s: string) =>
    esc(s)
      .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
      .replace(/my website: (https?:\/\/[^\s<]+)/, (_m, u: string) => `<a href="${u}">my website</a>.`)
      .replace(/my calendar: (https?:\/\/[^\s<]+)/, (_m, u: string) => `<a href="${u}">my calendar</a>.`);
  const out: string[] = [];
  let para: string[] = [];
  let bullets: string[] = [];
  const flushPara = () => { if (para.length) out.push(`<p>${para.join("<br>")}</p>`); para = []; };
  const flushBullets = () => { if (bullets.length) out.push(`<ul>${bullets.join("")}</ul>`); bullets = []; };
  for (const line of marked.split("\n")) {
    if (line.startsWith("• ")) { flushPara(); bullets.push(`<li>${inline(line.slice(2))}</li>`); continue; }
    flushBullets();
    if (line === "") flushPara(); else para.push(inline(line));
  }
  flushPara(); flushBullets();
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222">${out.join("")}</div>`;
}

/** A school written to in the last RESEND_DAYS gets no new letter; one written to before that may (Leo, 2026-12-07, confirmed 2026-12-16). */
export const RESEND_DAYS = 60;

export function writtenRecently(r: Pick<Recipient, "lastSent">, now = Date.now()): boolean {
  return !!r.lastSent && now - Date.parse(r.lastSent.date) < RESEND_DAYS * 86_400_000;
}

/** Why a recipient is not ready, or null when it is. */
export function notReadyReason(r: Recipient): string | null {
  if (r.missing.length) return `no letter: ${r.missing.join("; ")}`;
  // An unconfirmed head's name is never used, and never holds a letter: it greets the Principal and HR Team (Leo, 2026-12-07).
  const doubts = r.flags.filter((f) => !/^(?:possible principal|"[^"]+" was confirmed as principal)/.test(f));
  if (doubts.length) return `needs a check: ${doubts[0]}`;
  // How I teach PE stands in when the school gives no reason of its own
  // (Leo, 2026-12-07). It says nothing about the school, so it holds no doubtful fact; flags still hold it.
  if (r.hookKind !== "general") {
    if (r.factQuality !== "unique") return "no fact held for this school alone";
    // An age, an accreditation or a facility is not a reason to want to work somewhere. A value the school
    // states is, and so is what it asks of this post in its own words: a duty quoted from its open PE advert,
    // or the league or sports programme it runs, read off its own site.
    const aboutThePost = r.hookKind === "advert" || r.hookKind === "seeks" || (r.hookKind === "pe" && /^(?:competing in|your sports programme)\b/.test(r.brief.peFact ?? ""));
    if (!aboutThePost && !r.brief.schoolFact?.startsWith("states its")) return "no value line from the school yet";
  }
  if (writtenRecently(r)) return "already written to in the last two months";
  if (r.skipped) return "marked not interested";
  // An application holds the school for 60 days, the same as a letter (Leo, 2026-12-07); an answer holds it in the sender.
  if (r.appliedRecently) return "already applied (recruitment process under way)";
  return null;
}

/** Every other address these schools publish, lower case: one school is one school, whichever inbox. */
export function alsoFor(r: Recipient): string[] {
  const all = r.schools.flatMap((x) => [x.career_email, x.contact_email, x.school_email, ...(x.known_addresses ?? [])]);
  return [...new Set(all.filter((a): a is string => !!a).map((a) => a.toLowerCase()))].filter((a) => a !== r.email.toLowerCase());
}

/** The gap you fill in a letter the scraper could not make specific; the sender refuses to send it unfilled. */
export const YOUR_LINE = "[YOUR LINE: one sentence on why this school — something it stands for or does that you can name.]";

/** Why a letter waits for your line, or null when it is ready, already sent, or blocked for another reason. */
export function toWriteReason(r: Recipient): string | null {
  if (r.missing.length || writtenRecently(r) || r.skipped || r.appliedRecently) return null;
  const why = notReadyReason(r);
  if (!why || !/^(?:no fact held|no value line|needs a check)/.test(why)) return null;
  return why.startsWith("needs a check") ? "head's name not confirmed, so the letter greets the team" : "no line about this school yet";
}

/** The letter with the gap for your line after its opening paragraph. */
export function withYourLine(body: string): string {
  const paras = body.split("\n\n");
  const at = paras.findIndex((p) => /^I am applying/.test(p));
  paras.splice(at < 0 ? 1 : at + 1, 0, YOUR_LINE);
  return paras.join("\n\n");
}

/**
 * The letters a person has to look at first, for the weekly GitHub issue. The
 * repo is public, so the issue says the school, why and where to check, never
 * the address or the letter.
 */
export function needsCheckMarkdown(schools: SchoolRow[], max = 150): string | null {
  const rows = buildRecipients(schools)
    .filter((r) => !writtenRecently(r) && !r.skipped && notReadyReason(r)?.startsWith("needs a check:"))
    .map((r) => {
      const link = r.brief.careersPage ?? r.brief.website;
      const cell = (s: string) => s.replace(/\|/g, "/").replace(/\s+/g, " ");
      return `| ${cell(r.schools.map((s) => s.name).join(" / "))} | ${cell(r.country ?? "")} | ${cell(r.flags[0]!)} | ${link ? `[open](${link})` : ""} |`;
    });
  if (!rows.length) return null;
  return [
    `${rows.length} letters wait for a check by you. Clear one, and the next scrape can put it in the ready queue.`,
    "",
    "| School | Country | What to check | Page |",
    "|---|---|---|---|",
    ...rows.slice(0, max),
    ...(rows.length > max ? ["", `…and ${rows.length - max} more.`] : []),
  ].join("\n");
}

/**
 * Schools that take applications on their own portal or form, not by email (they said so in an answer, or on their
 * careers page): the letter is not sent, and you apply there yourself. For the weekly issue; no address in it.
 */
export function portalMarkdown(schools: SchoolRow[], max = 150): string | null {
  const outcomes = loadOutcomes();
  const portals = loadPortals();
  const cell = (s: string) => s.replace(/\|/g, "/").replace(/\s+/g, " ");
  const rows = schools.flatMap((s) => {
    const o = outcomes.get(s.school_key);
    const link = o?.kind === "portal" && heldByOutcome(o) ? o.link ?? s.careers_url ?? s.website : portals.get(s.school_key)?.url;
    return link || (o?.kind === "portal" && heldByOutcome(o)) ? [`| ${cell(s.name)} | ${cell(s.country ?? "")} | ${link ? `[open](${link})` : ""} |`] : [];
  });
  if (!rows.length) return null;
  return [
    `${rows.length} schools take applications on their own portal or form, not by email. They get no letter: apply there yourself.`,
    "",
    "| School | Country | Where to apply |",
    "|---|---|---|",
    ...rows.slice(0, max),
    ...(rows.length > max ? ["", `…and ${rows.length - max} more.`] : []),
  ].join("\n");
}

export async function writeReadyQueue(
  schools: SchoolRow[],
  cvPath: string | undefined,
  limit: number,
): Promise<{ ready: number; readyTotal: number; notReady: number; cvOk: boolean; path: string; deadMail: number }> {
  const all = buildRecipients(schools);
  // A letter to a domain that cannot take mail would bounce, and bounces hurt the Gmail account.
  const dead = await deadMailDomains(all.flatMap((r) => [r.email, ...alsoFor(r)]));
  // An address that bounced, or on a domain that takes no mail, is passed over for the school's next one;
  // a school with none left gets no letter, and the web search looks for a new address.
  const bounced = loadBounced();
  const faith = loadFaith();
  // A school that answered "apply on our portal", "no vacancy" or "no foreign teachers", or says on its careers page that it takes no email applications, gets no letter.
  const outcomes = loadOutcomes();
  const portals = loadPortals();
  const setAside = (key: string) => heldByOutcome(outcomes.get(key)) || portals.has(key);
  const unusable = (a: string) => bounced.has(a) || dead.has(domainOf(a)) || AGENCY_ADDRESS.test(a);
  const recipients = all.flatMap((r) => {
    // International schools only, and none that publishes pay under about 3,000 USD a month; pay unknown stays (Leo, 2026-12-11).
    if (notASchool(r.schools.map((s) => s.name)) || religious(r.schools.map((s) => s.name)) || r.schools.every((s) => faith.has(s.school_key)) || r.schools.every((s) => setAside(s.school_key)) || r.schools.every((s) => knownLowPay(s))) return [];
    const to = usableAddress(r.email, alsoFor(r), unusable);
    return to ? [{ ...r, email: to }] : [];
  });
  // Best-paying package first, then top school: the Gmail sender writes in this order within each destination you pick.
  const rank = (r: Recipient) => sendOrder({ ...r.schools[0]!, rankShare: r.rankShare });
  // Within a pay tier, a letter to an HR, careers or head's address goes before one to info@ or admissions@, where parents write (Leo, 2026-12-07).
  const generalInbox = (r: Recipient) => (/^(?:careers|hr|principal)$/.test(classifyEmail(r.email, "", "").kind) ? 0 : 1);
  recipients.sort((a, b) => rank(a)[0] - rank(b)[0] || generalInbox(a) - generalInbox(b) || byOrder(rank(a), rank(b)));
  const readyAll = recipients.filter((r) => !notReadyReason(r));
  const ready = readyAll.slice(0, limit);
  const cvOk = !!cvPath && existsSync(cvPath);
  // What the scraper learned about each school over time, for its card in the Sender tab.
  const memos = schoolMemos(recipients.flatMap((r) => r.schools.map((s) => s.school_key)));
  const memo = (r: Recipient) => r.schools.map((s) => memos.get(s.school_key)).find(Boolean) ?? "";

  const queue = {
    generated: new Date().toISOString(),
    cv: cvPath ?? null,
    cvFound: cvOk,
    howTo: [
      "For each item, in order: open Gmail compose.",
      "To = to, Subject = subject. Click into the body and paste bodyHtml as formatted text (not plain text) so 'my website' stays a link.",
      "Attach the file at cv. Check the attachment chip appears.",
      "Stop before Send unless you were told to press it. After a real send, run: npm run mark-sent -- <to>",
    ],
    letters: ready.map((r) => ({
      to: r.email,
      // The school's other addresses: the sender skips the letter if any of them was written to before.
      also: alsoFor(r),
      subject: r.subject,
      school: r.schools.map((s) => s.name).join(" / "),
      // For the Gmail sender's TARGET_COUNTRIES / TARGET_CITIES.
      country: r.country,
      city: r.city,
      bodyHtml: letterHtml(r.marked),
      bodyText: r.body,
      // A school with an open PE advert is hiring now: the sender writes to it before the country order.
      advert: r.hookKind === "advert" && /\b(?:PE|P\.E\.|physical education|sports?|health)\b/i.test(r.subject) && !/casual|swim|instructor|lifeguard|relief|supply|assistant|aide|volunteer|part-time|coach/i.test(r.subject),
      memo: memo(r),
      afterSend: `npm run mark-sent -- ${r.email}`,
    })),
    // Not ready only for want of a line about the school: you write that line in the Sender tab.
    // The sender sends one only once you saved your own version with the gap filled (ownLetters_).
    toWrite: recipients.filter((r) => toWriteReason(r)).map((r) => ({
      to: r.email,
      also: alsoFor(r),
      subject: r.subject,
      school: r.schools.map((s) => s.name).join(" / "),
      country: r.country,
      city: r.city,
      why: toWriteReason(r),
      memo: memo(r),
      bodyText: withYourLine(r.body),
    })),
  };
  writeFileSync(READY_QUEUE_PATH, JSON.stringify(queue, null, 2));
  // For the Apps Script mailer: tab "Schools", columns by position A School, B Email, C Letter, D Sent (left empty).
  const cell = (s: string) => `"${s.replace(/"/g, '""')}"`;
  // Every school: a letter only when nothing is missing or flagged, so the mailer never sends a broken one;
  // Sent is pre-filled for anyone already written to or ruled out, so the script skips them.
  // One row per school (a group address repeats on each of its schools); E says plainly whether it was sent.
  // shortcut: the sent log keeps the date only, so E has no time for past sends; the script's own D stamp has it.
  // The letter sits on a group's first school only, so the mailer writes to a shared address once.
  const rows: string[][] = recipients.flatMap((r) => r.schools.map((s, i) => [
    s.name, r.email,
    i > 0 || r.missing.length || r.flags.length ? "" : r.body,
    r.lastSent ? r.lastSent.date : r.skipped ? "not interested" : "",
    r.lastSent ? `yes, ${r.lastSent.date}` : "no",
  ]));
  const covered = new Set(recipients.flatMap((r) => r.schools.map((s) => s.school_key)));
  for (const s of schools) if (!covered.has(s.school_key)) rows.push([s.name, "", "", "", "no"]);
  writeFileSync(SHEET_QUEUE_PATH, ["School,Email,Letter,Sent,Already sent", ...rows.map((r) => r.map(cell).join(","))].join("\n"));
  return { ready: ready.length, readyTotal: readyAll.length, notReady: recipients.length - readyAll.length, cvOk, path: READY_QUEUE_PATH, deadMail: all.length - recipients.length };
}
