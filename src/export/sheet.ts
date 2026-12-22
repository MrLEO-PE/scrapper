/**
 * Writes the ticked columns out in Google-Sheets-friendly shapes.
 *
 * CSV is what you import into Sheets (File > Import, or `gsheet` below for the
 * live API route). TSV pastes directly into a sheet without an import step.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { log } from "../core/logger.ts";
import type { JobRow, SchoolRow } from "../store/db.ts";
import { findSkipped } from "../ledger.ts";
import { daysUntil, ledger, resolveFields, type FieldContext, type FieldDef } from "./fields.ts";
import { JOB_LAYOUT } from "./layout.ts";
import { GMAIL } from "./emailtab.ts";
import { MARKS_SYNC_SCRIPT } from "./markssync.ts";

export interface SheetRow {
  job?: JobRow;
  school?: SchoolRow;
}

/**
 * Escape a value for CSV. Also neutralises spreadsheet formula injection: a
 * cell starting with = + - or @ is prefixed with an apostrophe so Sheets shows
 * the text instead of evaluating it.
 */
function csvCell(value: string): string {
  let v = value ?? "";
  if (/^[=+\-@\t\r]/.test(v)) v = "'" + v;
  if (/[",\n\r]/.test(v)) return '"' + v.replace(/"/g, '""') + '"';
  return v;
}

function tsvCell(value: string): string {
  let v = (value ?? "").replace(/[\t\r\n]+/g, " ");
  if (/^[=+\-@]/.test(v)) v = "'" + v;
  return v;
}

export function buildTable(rows: SheetRow[], fieldKeys: string[], scope: "job" | "school"): {
  headers: string[];
  body: string[][];
  fields: FieldDef[];
} {
  const fields = resolveFields(fieldKeys, scope);
  const headers = fields.map((f) => f.label);

  /*
   * A failing getter must not take the whole export down — but it must not
   * pass for "no data" either. Swallowing it silently once produced a column
   * that read empty for all 521 schools because of a mistyped column name,
   * and an empty cell is exactly what a genuinely unknown value looks like.
   * So: keep going, then say what broke and how often.
   */
  const failures = new Map<string, { count: number; message: string }>();
  const body = rows.map((row) => {
    const ctx: FieldContext = { job: row.job, school: row.school };
    return fields.map((f) => {
      try {
        return f.get(ctx) ?? "";
      } catch (err) {
        const prev = failures.get(f.key);
        failures.set(f.key, {
          count: (prev?.count ?? 0) + 1,
          message: prev?.message ?? (err as Error).message,
        });
        return "";
      }
    });
  });

  for (const [key, { count, message }] of failures) {
    log.warn(`column "${key}" failed on ${count} of ${rows.length} rows and is blank there: ${message}`);
  }

  return { headers, body, fields };
}

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  // BOM so Excel and Sheets both read UTF-8 correctly.
  writeFileSync(path, "﻿" + content, "utf8");
}

export function writeCsv(path: string, rows: SheetRow[], fieldKeys: string[], scope: "job" | "school"): number {
  const { headers, body } = buildTable(rows, fieldKeys, scope);
  const lines = [headers.map(csvCell).join(","), ...body.map((r) => r.map(csvCell).join(","))];
  write(path, lines.join("\r\n"));
  log.ok(`CSV  → ${path}  (${body.length} rows × ${headers.length} cols)`);
  return body.length;
}

export function writeTsv(path: string, rows: SheetRow[], fieldKeys: string[], scope: "job" | "school"): number {
  const { headers, body } = buildTable(rows, fieldKeys, scope);
  const lines = [headers.map(tsvCell).join("\t"), ...body.map((r) => r.map(tsvCell).join("\t"))];
  write(path, lines.join("\n"));
  log.ok(`TSV  → ${path}  (paste straight into a sheet)`);
  return body.length;
}

export function writeJson(path: string, rows: SheetRow[], fieldKeys: string[], scope: "job" | "school"): number {
  const { headers, body, fields } = buildTable(rows, fieldKeys, scope);
  const objects = body.map((r) => Object.fromEntries(r.map((v, i) => [fields[i]!.key, v])));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ generatedAt: new Date().toISOString(), headers, rows: objects }, null, 2), "utf8");
  log.ok(`JSON → ${path}`);
  return objects.length;
}

export interface HtmlOptions {
  /** Links shown across the top, for a multi-page published site. */
  nav?: { label: string; href: string; current?: boolean; cta?: boolean }[];
  /** Extra line under the heading. */
  note?: string;
  /**
   * Which half of the applied split this page shows.
   *
   * "applied" lists only the roles you have marked, and every other page
   * hides them. The two pages are built from the same rows and sort
   * themselves in the browser, because which roles you have applied for is
   * known only there — the mark is kept in local storage, and a static page
   * has nowhere else to put it.
   */
  view?: "default" | "applied" | "skipped";
  /** Appended inside the shared <style> block, for a page with its own widgets. */
  extraCss?: string;
  /** Appended after the shared tick-persistence <script>, for a page with its own behaviour. */
  extraScript?: string;
}

/**
 * The site's stylesheet, shared by every page it publishes.
 *
 * Extracted so a page that is not a table — the one listing what has to be
 * done by hand — sits in the same shell as the rest rather than a lookalike
 * that drifts from it at the next change.
 */
const PAGE_CSS = `  :root { color-scheme: light dark; --line:#d5dae1; --head:#f3f5f8; --muted:#6b7480; --bg:#fff; --fg:#14181d; --warn:#9a6700; }
  @media (prefers-color-scheme: dark) {
    /* A darker amber reads fine on white but goes muddy and low-contrast on
       a near-black page, which was most of why the underline felt weak. */
    :root { --line:#333a44; --head:#1b2027; --muted:#98a2b0; --bg:#0f1319; --fg:#e6eaf0; --warn:#e3b341; }
  }
  body { font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; margin: 0; padding: 24px; background: var(--bg); color: var(--fg); }
  h1 { font-size: 20px; margin: 0 0 4px; }
  p.meta { color: var(--muted); margin: 0 0 18px; }
  input { padding: 8px 10px; width: min(340px, 100%); margin-bottom: 14px; border: 1px solid var(--line); border-radius: 7px; background: var(--bg); color: var(--fg); }
  .wrap { overflow-x: auto; border: 1px solid var(--line); border-radius: 9px; }
  table { border-collapse: collapse; width: 100%; font-size: 13px; }
  th, td { border-bottom: 1px solid var(--line); padding: 7px 10px; text-align: left; vertical-align: top; max-width: 380px; }
  /* Column width follows what the column holds. A cap of 380px for every column
     squeezed a 1,500-character letter into a thin strip seventy lines tall,
     which made the one column you read most the hardest to read. Short
     columns stay compact; a column of sentences gets room; a column of
     letters gets a wide column that keeps its line breaks. */
  th.wide, td.wide { min-width: 260px; max-width: 440px; }
  th.xwide, td.xwide { min-width: 940px; max-width: 1180px; }
  td.xwide { white-space: pre-wrap; line-height: 1.5; }
  th { background: var(--head); position: sticky; top: 0; cursor: pointer; white-space: nowrap; }
  th:hover { text-decoration: underline; }
  tr.closed { opacity: .45; }
  tr.stale { --tint: color-mix(in srgb, orange 9%, transparent); background: var(--tint); }
  tr.lead { --tint: color-mix(in srgb, dodgerblue 10%, transparent); background: var(--tint); }
  tr.lead td:first-child { box-shadow: inset 3px 0 0 dodgerblue; }
  tr.lead.stale { --tint: color-mix(in srgb, orange 12%, transparent); background: var(--tint); }
  /* The count is in the cell, so it is coloured rather than badged — a badge
     beside a number that already says "3 days" only repeated it. */
  tr.urgent td.col-days-left { color: #d1242f; font-weight: 700; white-space: nowrap; }
  tr.closed td.col-days-left { font-weight: 400; }

  /* A role you have already applied for should be recognisable without
     reading it, and should stop competing for attention with the live ones. */
  tr.applied { --tint: color-mix(in srgb, #1f883d 13%, transparent); background: var(--tint); }
  tr.applied td:first-child { box-shadow: inset 3px 0 0 #1f883d; }
  tr.applied.lead { --tint: color-mix(in srgb, #1f883d 16%, transparent); background: var(--tint); }
  td.col-applied { white-space: nowrap; }
  button.mark { font: inherit; font-size: 12px; padding: 3px 9px; border: 1px solid var(--line); border-radius: 999px; background: var(--bg); color: var(--muted); cursor: pointer; }
  button.mark:hover { border-color: #1f883d; color: #1f883d; }
  button.mark.done { border-color: #1f883d; background: color-mix(in srgb, #1f883d 18%, transparent); color: inherit; font-weight: 600; }
  td.col-applied button.mark + button.mark { margin-left: 4px; }
  button.mark.skip:hover { border-color: var(--muted); color: var(--fg); }
  button.mark.skip.done { border-color: var(--muted); background: color-mix(in srgb, var(--muted) 20%, transparent); }
  tr.skipped { opacity: .55; }

  /*
   * A form to fill in is work to do before applying — an afternoon, not a
   * click — so the whole row is tinted rather than marked at one edge.
   *
   * Colour alone was too easy to miss, and amber sits close enough to red and
   * green on the red-green confusion line that it read as "nothing" to a
   * colourblind eye against the urgent/applied rows already using those hues.
   * Fixed three ways: a much darker, higher-contrast amber that stays
   * distinct from both the red and the green under deuteranopia/protanopia
   * simulation (--warn, themed separately for light/dark since one hex could
   * not read well on both a white and a near-black page); a thicker
   * underline; and a glyph (⬛) on the cell text itself, so the signal
   * survives even with colour removed entirely.
   */
  tr.hasform { --tint: color-mix(in srgb, var(--warn) 18%, transparent); background: var(--tint); }
  tr.hasform td { box-shadow: inset 0 -4px 0 var(--warn); }
  tr.hasform.lead { --tint: color-mix(in srgb, var(--warn) 24%, transparent); background: var(--tint); }
  tr.hasform.applied { --tint: color-mix(in srgb, var(--warn) 14%, transparent); background: var(--tint); }
  tr.hasform.applied td:first-child { box-shadow: inset 3px 0 0 #1f883d, inset 0 -4px 0 var(--warn); }

  /* TES "Apply" (not Quick Apply) hands you off to the school's site, which
     is the same kind of extra step a form is — same colour, same glyph. */
  tr.extapply td { box-shadow: inset 0 -4px 0 var(--warn); }
  tr.extapply.hasform td { box-shadow: inset 0 -6px 0 var(--warn); }
  /* Marking a row applied must not erase the "extra step" warning — the
     underline (and, for the first cell, the applied tick's own border) stay
     visible either way, same as hasform already does below. */
  tr.extapply.applied { --tint: color-mix(in srgb, var(--warn) 14%, transparent); background: var(--tint); }
  tr.extapply.applied td:first-child { box-shadow: inset 3px 0 0 #1f883d, inset 0 -4px 0 var(--warn); }
  .extra-step { color: var(--warn); font-weight: 700; text-decoration: underline; text-decoration-thickness: 2px; text-underline-offset: 2px; white-space: nowrap; }

  p.empty { color: var(--muted); padding: 18px 2px; margin: 0; }
  tr.fresh td:first-child::before { content: "new"; margin-right: 6px; font-size: 10px; font-weight: 700; padding: 1px 5px; border-radius: 4px; background: #1f883d; color: #fff; vertical-align: middle; }
  label.only { margin-left: 14px; font-size: 13px; color: var(--muted); cursor: pointer; user-select: none; }
  /* The page-wide input rule is meant for the filter box; left alone it made
     this checkbox 340px wide and pushed its label to the far side of the row. */
  label.only input { width: auto; margin: 0 6px 0 0; padding: 0; vertical-align: middle; }
  a { color: inherit; }
  nav { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 16px; }
  nav a { padding: 6px 13px; border: 1px solid var(--line); border-radius: 999px; text-decoration: none; font-size: 13px; }
  nav a.current { background: var(--fg); color: var(--bg); border-color: var(--fg); }
  nav a:hover { border-color: var(--fg); }
  nav a.cta { margin-left: auto; background: #1f883d; color: #fff; border-color: #1f883d; font-weight: 600; }
  nav a.cta:hover { background: #1a7f37; }
  @media (max-width: 640px) { body { padding: 16px; } th, td { max-width: 220px; } th.wide, td.wide { min-width: 200px; } th.xwide, td.xwide { min-width: 280px; max-width: 320px; } }
`;

/**
 * Styles for the grouped job table (see layout.ts): stacked cells, long text
 * cut to a few lines, and the Role column pinned while the rest scrolls.
 */
const GROUPED_CSS = `
  table.grouped th { white-space: normal; vertical-align: top; z-index: 3; }
  table.grouped th .t { font-weight: 600; white-space: nowrap; }
  table.grouped th .sub { display: block; margin-top: 2px; font-size: 11px; font-weight: 400; color: var(--muted); line-height: 1.3; }
  table.grouped th.stack, table.grouped td.stack { min-width: 150px; max-width: 250px; }
  table.grouped th.role, table.grouped td.role { min-width: 230px; max-width: 300px; }
  /* Long text is cut to a few lines below, so its column no longer needs a page's width. */
  table.grouped th.xwide, table.grouped td.xwide { min-width: 520px; max-width: 620px; }

  .f { margin: 0 0 3px; overflow-wrap: anywhere; }
  .f:last-child { margin-bottom: 0; }
  .f[data-label]::before { content: attr(data-label); margin-right: 5px; font-size: 11px; color: var(--muted); }
  .f.lnk { display: inline-block; margin-right: 10px; }
  .f-job-title { font-weight: 600; }
  .f-city, .f-fit-score { color: var(--muted); }
  .f-seniority { display: inline-block; font-size: 11px; padding: 1px 7px; border: 1px solid var(--line); border-radius: 999px; color: var(--muted); }
  tr.lead .f-seniority { border-color: dodgerblue; color: dodgerblue; font-weight: 600; }
  tr.urgent .f-days-left { color: #d1242f; font-weight: 700; }
  tr.closed .f-days-left { font-weight: 400; }
  .flag + .flag { margin-top: 4px; }
  .flag::before { content: "• "; color: var(--muted); }

  .clip { max-height: 9em; overflow: hidden; -webkit-mask-image: linear-gradient(#000 65%, transparent); mask-image: linear-gradient(#000 65%, transparent); }
  .clip.open { max-height: none; -webkit-mask-image: none; mask-image: none; }
  button.more { font: inherit; font-size: 11px; margin-top: 3px; padding: 0; border: 0; background: none; color: var(--muted); cursor: pointer; text-decoration: underline; }

  /* The tint is the row's own, so a pinned cell still shows lead / applied / form colouring. */
  table.grouped td.sticky, table.grouped th.sticky { position: sticky; left: 0; border-right: 1px solid var(--line); }
  table.grouped td.sticky { z-index: 2; background-color: var(--bg); background-image: linear-gradient(var(--tint, transparent), var(--tint, transparent)); }
  table.grouped th.sticky { z-index: 5; }
  @media (max-width: 640px) {
    table.grouped td.sticky, table.grouped th.sticky { position: static; }
    table.grouped th.stack, table.grouped td.stack { min-width: 140px; max-width: 200px; }
    table.grouped th.xwide, table.grouped td.xwide { min-width: 280px; max-width: 320px; }
  }
`;

/** The nav strip across the top of every page. */
function navStrip(nav: HtmlOptions["nav"], esc: (s: string) => string): string {
  if (!nav?.length) return "";
  return `<nav>${nav
    .map((n) => `<a href="${esc(n.href)}"${n.cta ? ' class="cta" target="_blank" rel="noopener"' : n.current ? ' class="current"' : ""}>${esc(n.label)}</a>`)
    .join("")}</nav>`;
}

/**
 * A page of prose and lists rather than a table.
 *
 * Shares the stylesheet, the nav and the tick-persistence of the table pages,
 * so it reads as part of the site and not a document that wandered in.
 */
export function writePage(
  path: string,
  title: string,
  body: string,
  opts: HtmlOptions = {},
): void {
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
${PAGE_CSS}
  h2.nr-h { font-size: 17px; margin: 34px 0 6px; }
  p.nr-lead { color: var(--muted); max-width: 72ch; margin: 0 0 14px; }
  h3.nr-c { font-size: 14px; margin: 22px 0 6px; text-transform: uppercase; letter-spacing: .05em; color: var(--muted); }
  .nr-n { font-weight: 400; opacity: .7; }
  ul.nr-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  li.nr-item {
    display: grid; grid-template-columns: auto 1fr auto; gap: 4px 11px; align-items: start;
    border: 1px solid var(--line); border-radius: 7px; padding: 10px 12px;
  }
  li.nr-item.scraped { border-left: 3px solid #1f883d; }
  li.nr-item.ticked { opacity: .5; }
  li.nr-item.ticked .nr-name { text-decoration: line-through; }
  .nr-name { margin: 0; font-weight: 600; overflow-wrap: anywhere; }
  .nr-meta { margin: 2px 0 0; font-size: 12.5px; color: var(--muted); overflow-wrap: anywhere; }
  .nr-note { margin: 5px 0 0; font-size: 12.5px; color: var(--muted); max-width: 72ch; }
  /* The name is the link: one click from reading the row to the portal. */
  a.nr-go { color: inherit; text-decoration: none; border-bottom: 1.5px solid var(--line); }
  a.nr-go:hover { border-bottom-color: currentColor; }
  a.nr-go:focus-visible { outline: 2px solid #1f883d; outline-offset: 2px; border-radius: 2px; }
  .nr-arrow { font-size: 10px; opacity: .45; margin-left: 3px; vertical-align: 1px; }
  a.nr-go:hover .nr-arrow { opacity: 1; }
  .nr-rank { font-size: 11px; color: var(--muted); border: 1px solid var(--line); border-radius: 4px; padding: 1px 5px; margin-right: 4px; }
  .nr-tag { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: .05em; background: color-mix(in srgb, #1f883d 18%, transparent); color: #1f883d; padding: 2px 6px; border-radius: 4px; }
  .nr-links { display: flex; flex-wrap: wrap; gap: 5px; justify-content: flex-end; }
  .nr-btn { font-size: 12px; padding: 3px 9px; border: 1px solid var(--line); border-radius: 999px; text-decoration: none; color: inherit; white-space: nowrap; }
  a.nr-btn:hover { border-color: var(--fg); }
  a.nr-btn.primary { background: var(--fg); color: var(--bg); border-color: var(--fg); font-weight: 600; }
  .nr-btn.kind, .nr-btn.warn { color: var(--muted); }
  .nr-btn.warn { border-style: dashed; }
  .tick { cursor: pointer; padding-top: 2px; }
  .tick input { position: absolute; opacity: 0; width: 0; height: 0; }
  .tick .box { width: 16px; height: 16px; border: 1.5px solid var(--muted); border-radius: 4px; display: block; }
  .tick input:checked + .box { background: #1f883d; border-color: #1f883d; }
  .tick input:checked + .box::after { content: "✓"; color: #fff; font-size: 11px; line-height: 14px; display: block; text-align: center; }
  .tick input:focus-visible + .box { outline: 2px solid #1f883d; outline-offset: 2px; }
  @media (max-width: 620px) {
    li.nr-item { grid-template-columns: auto 1fr; }
    .nr-links { grid-column: 1 / -1; justify-content: flex-start; margin-top: 6px; }
  }
${opts.extraCss ?? ""}
</style></head><body>
${navStrip(opts.nav, esc)}
<h1>${esc(title)}</h1>
${body}
<script>
  var KEY = "norobot-ticked";
  function read() { try { return JSON.parse(localStorage.getItem(KEY) || "{}"); } catch (e) { return {}; } }
  var ticked = read();
  Array.prototype.forEach.call(document.querySelectorAll("input[data-mark]"), function (box) {
    var id = box.dataset.mark;
    var item = box.closest("li");
    box.checked = !!ticked[id];
    item.classList.toggle("ticked", box.checked);
    box.addEventListener("change", function () {
      if (box.checked) ticked[id] = 1; else delete ticked[id];
      try { localStorage.setItem(KEY, JSON.stringify(ticked)); } catch (e) { /* private window */ }
      item.classList.toggle("ticked", box.checked);
    });
  });
</script>
${opts.extraScript ? `<script>${opts.extraScript}</script>` : ""}
<script>${MARKS_SYNC_SCRIPT}</script>
</body></html>`;

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, html, "utf8");
  log.ok(`HTML → ${path}`);
}

/** Standalone HTML report — sortable, with the links clickable. */
export function writeHtml(
  path: string,
  rows: SheetRow[],
  fieldKeys: string[],
  scope: "job" | "school",
  title: string,
  opts: HtmlOptions = {},
): number {
  const { headers, body, fields } = buildTable(rows, fieldKeys, scope);
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  /*
   * How wide each column should be, from what is actually in it.
   *
   * The 90th percentile of the cell lengths rather than the longest: one long
   * advert in an otherwise short column should not widen it for everyone. A
   * column of letters or adverts is "xwide", a column of sentences "wide", and
   * everything else keeps the compact default.
   */
  const widthClass = fields.map((_, j) => {
    // A link shows as one word ("open", "careers"), whatever its address is long.
    const lens = body.map((r) => (/^https?:\/\//.test(r[j] ?? "") ? 0 : (r[j] ?? "").length)).sort((a, b) => a - b);
    const p90 = lens.length ? lens[Math.min(lens.length - 1, Math.floor(lens.length * 0.9))]! : 0;
    // Letters and adverts run to a thousand characters or more; a column of
    // flags or notes runs to a few hundred and does not need that room.
    return p90 > 600 ? "xwide" : p90 > 70 ? "wide" : "";
  });

  const cell = (value: string, field: FieldDef): string => {
    if (!value) return "";
    if (/^https?:\/\//.test(value)) {
      const label =
        field.key === "job_url" ? "open"
        : field.key === "careers_page" ? "careers"
        : field.key === "form_link" ? "form"
        : field.key === "apply_url" ? "apply"
        : field.key === "website" ? "website"
        : "link";
      return `<a href="${esc(value)}" target="_blank" rel="noopener">${label}</a>`;
    }
    if (field.key === "career_email" || field.key === "school_email") {
      return `<a href="${esc(GMAIL + encodeURIComponent(value))}" target="_blank" rel="noopener">${esc(value)}</a>`;
    }
    /*
     * Same colour as the form underline, so the two "extra step" signals read
     * as related the moment you see them, not just on the row edge — plus a
     * glyph on the text itself, so the signal does not depend on telling that
     * colour apart from the urgent/applied ones in the first place.
     */
    if (field.key === "apply_type" && value === "Apply") {
      return `<span class="extra-step">⬛ ${esc(value)}</span>`;
    }
    if (field.key === "application_form" && value.startsWith("Yes")) {
      return `<span class="extra-step">⬛ ${esc(value)}</span>`;
    }
    return esc(value);
  };

  /*
   * What the page shows. The job tables group related fields into one stacked
   * cell (see layout.ts); every other table keeps one column per field. Both
   * read the same flat `body`, so the row colouring, the filter, the CSV and
   * the applied marks all see exactly the data they always did.
   */
  interface DisplayCol {
    title: string;
    items: { i: number; label: string }[];
    sortIndex: number;
    sticky: boolean;
    cls: string;
  }
  const fieldIndex = new Map(fields.map((f, i) => [f.key, i] as const));
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const displayCols: DisplayCol[] = [];
  const grouped = scope === "job";
  if (grouped) {
    const used = new Set<number>();
    for (const col of JOB_LAYOUT) {
      const items = col.items
        .filter((it) => fieldIndex.has(it.key))
        .map((it) => ({ i: fieldIndex.get(it.key)!, label: it.label }));
      if (!items.length) continue;
      items.forEach((it) => used.add(it.i));
      displayCols.push({
        title: col.title,
        items,
        sortIndex: fieldIndex.get(col.sort ?? col.items[0]!.key) ?? items[0]!.i,
        sticky: !!col.sticky,
        cls: items.length > 1 ? (col.sticky ? "role" : "stack") : "",
      });
    }
    // A field ticked in fields.json but not placed in the layout still shows.
    fields.forEach((f, i) => {
      if (!used.has(i)) displayCols.push({ title: f.label, items: [{ i, label: "" }], sortIndex: i, sticky: false, cls: "" });
    });
  } else {
    fields.forEach((f, i) => displayCols.push({ title: f.label, items: [{ i, label: "" }], sortIndex: i, sticky: false, cls: "" }));
  }
  // A single-field column is as wide as what it holds; a stack has its own width.
  displayCols.forEach((c) => {
    if (c.cls === "" && c.items.length === 1) c.cls = widthClass[c.items[0]!.i] ?? "";
  });

  /** Long text is cut to a few lines with a "more" toggle, so a row stays one screen tall. */
  const CLIP_AT = 320;
  const clip = (html: string, long: boolean): string =>
    long ? `<div class="clipwrap"><div class="clip">${html}</div><button type="button" class="more">▾ more</button></div>` : html;

  /** A value as HTML, cut short when it is long. The flags are one per line, not one run-on string. */
  const render = (value: string, field: FieldDef): string => {
    if (field.key === "letter_flags" && value) {
      const flags = value.split(/ · /).filter(Boolean);
      return clip(flags.map((f) => `<div class="flag">${esc(f)}</div>`).join(""), flags.length > 3 || value.length > CLIP_AT);
    }
    return clip(cell(value, field), grouped && value.length > CLIP_AT);
  };

  /** One field's value as it appears inside a stacked cell. */
  const part = (value: string, field: FieldDef, label: string): string => {
    // The applied cell is filled in by the page's script, so it is kept even when empty.
    if (!value && field.key !== "applied") return "";
    const link = /^https?:\/\//.test(value) || /email$/.test(field.key) ? " lnk" : "";
    return `<div class="f f-${slug(field.key)}${link}" data-f="${esc(field.key)}"${label ? ` data-label="${esc(label)}"` : ""} title="${esc(field.label)}">${render(value, field)}</div>`;
  };

  /** The cell for one display column on one row. */
  const displayCell = (r: string[], col: DisplayCol): string => {
    const sticky = col.sticky ? " sticky" : "";
    if (col.items.length === 1) {
      const f = fields[col.items[0]!.i]!;
      const cls = [`col-${esc(f.key.replace(/_/g, "-"))}`, col.cls, sticky.trim()].filter(Boolean).join(" ");
      return `<td class="${cls}">${render(r[col.items[0]!.i] ?? "", f)}</td>`;
    }
    const sortValue = r[col.sortIndex] ?? "";
    return `<td class="col-${slug(col.title)} ${col.cls}${sticky}" data-sort="${esc(sortValue)}">${col.items
      .map(({ i, label }) => part(r[i] ?? "", fields[i]!, label))
      .join("")}</td>`;
  };

  const statusIndex = fields.findIndex((f) => f.key === "status");
  const seniorityIndex = fields.findIndex((f) => f.key === "seniority");
  const formIndex = fields.findIndex((f) => f.key === "application_form");
  /** Leadership roles are the point of the search, so they are marked. */
  const LEADERSHIP = new Set(["Director of Sport", "Head of Department", "2nd in Department"]);

  // Urgency is read from the row data rather than the rendered cells, so it
  // stays correct no matter which columns are ticked.
  const isFresh = (row: SheetRow): boolean => {
    const seen = row.job?.first_seen_at ? Date.parse(row.job.first_seen_at) : NaN;
    return !Number.isNaN(seen) && Date.now() - seen < 2 * 86_400_000;
  };

  /**
   * On a newly built database every row is "new", and a badge on every row
   * conveys nothing. Show it only while it still discriminates.
   */
  const freshCount = rows.filter(isFresh).length;
  const markFresh = rows.length > 0 && freshCount / rows.length < 0.4;

  const rowAttrs = (r: string[], row: SheetRow) => {
    const classes: string[] = [];
    if (statusIndex >= 0) {
      const s = r[statusIndex];
      if (s === "Closed") classes.push("closed");
      else if (s === "Possibly filled") classes.push("stale");
    }
    if (seniorityIndex >= 0 && LEADERSHIP.has(r[seniorityIndex] ?? "")) classes.push("lead");

    const left = daysUntil(row.job?.deadline_at);
    const urgent = left !== null && left >= 0 && left <= 7;
    if (urgent) classes.push("urgent");

    if (markFresh && isFresh(row)) classes.push("fresh");

    // A form to fill in is work to do before you can apply, so it is marked
    // on the row rather than left in a column you have to scroll to.
    if (formIndex >= 0 && r[formIndex]?.startsWith("Yes")) classes.push("hasform");

    /*
     * TES's "Apply" (as opposed to "Quick Apply") hands you off to the
     * school's own site or contact instead of applying through TES directly —
     * extra steps the same way a form is, so it gets the same underline
     * colour as hasform. Read from the raw column rather than a rendered
     * cell, so the mark shows up whether or not Apply Type is one of the
     * ticked columns.
     */
    if (row.job?.quick_apply === 0) classes.push("extapply");

    /*
     * The job id travels with the row so the page can remember, in this
     * browser, which roles you have marked as applied for. It is the advert's
     * own id, so the mark survives a rebuild: the row is rewritten every run,
     * but it keeps the same identity.
     */
    const skippedRec = row.job ? findSkipped(ledger(), row.job) : undefined;
    const id = (row.job?.id ? ` data-job="${esc(row.job.id)}"` : "") + (skippedRec ? ` data-skipped-db="${esc(skippedRec.at)}"` : "");
    if (!classes.length) return id;
    return ` class="${classes.join(" ")}"${id}`;
  };

  const leadershipCount = body.filter((r) =>
    seniorityIndex >= 0 ? LEADERSHIP.has(r[seniorityIndex] ?? "") : false,
  ).length;

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
${PAGE_CSS}${GROUPED_CSS}</style></head><body>
${
  opts.nav?.length
    ? `<nav>${opts.nav
        .map((n) => `<a href="${esc(n.href)}"${n.cta ? ' class="cta" target="_blank" rel="noopener"' : n.current ? ' class="current"' : ""}>${esc(n.label)}</a>`)
        .join("")}</nav>`
    : ""
}
<h1>${esc(title)}</h1>
<p class="meta">${body.length} rows${leadershipCount ? ` · ${leadershipCount} leadership` : ""} · updated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC · click a header to sort${opts.note ? ` · ${esc(opts.note)}` : ""}</p>
<input id="q" placeholder="Filter rows…" autocomplete="off">
<button type="button" class="mark" id="exportMarks" title="Download your applied / not-interested marks, then run: npm run import-marks -- marks.json">export marks</button>
${leadershipCount ? '<label class="only"><input type="checkbox" id="leadOnly"> leadership roles only</label>' : ""}
<div class="wrap"><table${grouped ? ' class="grouped"' : ""}>
<thead><tr>${displayCols
  .map((c) => {
    const cls = [c.cls, c.sticky ? "sticky" : ""].filter(Boolean).join(" ");
    // A stacked column's heading lists the fields inside it, under their original names.
    const sub = c.items.length > 1 ? `<span class="sub">${c.items.map((it) => esc(it.label || fields[it.i]!.label)).join(" · ")}</span>` : "";
    const sortsBy = c.items.length > 1 ? ` title="Sorts by ${esc(fields[c.sortIndex]!.label)}"` : "";
    return `<th${cls ? ` class="${cls}"` : ""}${sortsBy}><span class="t">${esc(c.title)}</span>${sub}</th>`;
  })
  .join("")}</tr></thead>
<tbody>
${body.map((r, i) => `<tr${rowAttrs(r, rows[i]!)}>${displayCols.map((c) => displayCell(r, c)).join("")}</tr>`).join("\n")}
</tbody></table></div>
<p class="empty" id="empty" style="display:none">${esc(opts.view === "applied" ? "Nothing here yet. Mark a role as applied on the Open roles page and it moves to this tab."
      : opts.view === "skipped" ? "Nothing here yet. Mark a role as not interested on the Open roles page and it moves to this tab, where you can undo it."
      : "No rows match.")}</p>
<script>
const VIEW = "${opts.view ?? "default"}";
const rows = [...document.querySelectorAll("tbody tr")];
const q = document.getElementById("q");
const leadOnly = document.getElementById("leadOnly");

/*
 * Marking a role as applied for.
 *
 * This page is a static file on GitHub Pages — there is nothing to post to —
 * so the date is kept in this browser. That has a real limit worth knowing:
 * it does not reach the database, another device or another browser, and
 * clearing site data clears it. "npm run track" is the permanent record, and
 * anything already marked there arrives with the tick already in the cell.
 */
const STORE = "applied-dates";
const readMarks = () => { try { return JSON.parse(localStorage.getItem(STORE) || "{}"); } catch { return {}; } };
const writeMarks = (m) => { try { localStorage.setItem(STORE, JSON.stringify(m)); } catch { /* private window */ } };
const niceDate = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

const marks = readMarks();

// "Not interested" is kept the same way, in its own store, so it can be
// undone from its tab. Applying and skipping a role are mutually exclusive.
const SKIP_STORE = "skipped-dates";
const readSkips = () => { try { return JSON.parse(localStorage.getItem(SKIP_STORE) || "{}"); } catch { return {}; } };
const writeSkips = (m) => { try { localStorage.setItem(SKIP_STORE, JSON.stringify(m)); } catch { /* private window */ } };
const skips = readSkips();
const isSkipped = (row) => !isApplied(row) && (!!row.dataset.skippedDb || !!skips[row.dataset.job]);

/**
 * A role counts as applied for if the database already says so — set by
 * "npm run track", and rendered into the cell before the page was sent — or
 * if it has been marked in this browser.
 */
function isApplied(row) {
  return row.dataset.appliedDb === "1" || !!marks[row.dataset.job];
}

function setupApplied() {
  for (const row of rows) {
    const id = row.dataset.job;
    // Stacked into the "Me" column on the job tables, a column of its own elsewhere.
    const td = row.querySelector('[data-f="applied"]') || row.querySelector("td.col-applied");
    if (!id || !td) continue;

    // A tick already in the cell is the database's, and the stronger record:
    // it was typed deliberately and survives a cleared browser. Left alone.
    if (td.textContent.trim()) { row.dataset.appliedDb = "1"; continue; }

    // A skip already in the permanent record is shown, and undone from the
    // command line, the same as a recorded application.
    if (row.dataset.skippedDb) {
      td.textContent = "🚫 " + niceDate(row.dataset.skippedDb);
      td.title = "Not interested — in the permanent record (npm run track)";
      row.classList.add("skipped");
      continue;
    }

    const button = document.createElement("button");
    button.className = "mark";
    const skip = document.createElement("button");
    skip.className = "mark skip";
    const paint = () => {
      const on = marks[id];
      const off = skips[id];
      button.textContent = on ? "✅ " + niceDate(on) : "mark applied";
      button.classList.toggle("done", !!on);
      button.title = on ? "Applied on " + niceDate(on) + " — click to undo" : "Record that you applied today";
      skip.textContent = off ? "🚫 " + niceDate(off) : "not interested";
      skip.classList.toggle("done", !!off);
      skip.title = off ? "Marked not interested on " + niceDate(off) + " — click to undo" : "Hide this role from Open roles";
      row.classList.toggle("applied", !!on);
      row.classList.toggle("skipped", !!off && !on);
    };
    button.addEventListener("click", () => {
      if (marks[id]) delete marks[id];
      else { marks[id] = new Date().toISOString(); delete skips[id]; writeSkips(skips); }
      writeMarks(marks);
      paint();
      // The row now belongs to the other page, so take it off this one.
      applyFilters();
    });
    skip.addEventListener("click", () => {
      if (skips[id]) delete skips[id];
      else { skips[id] = new Date().toISOString(); delete marks[id]; writeMarks(marks); }
      writeSkips(skips);
      paint();
      applyFilters();
    });
    td.textContent = "";
    td.append(button, skip);
    paint();
  }
}
setupApplied();
// The split is decided in the browser, so the first pass happens here
// rather than in the markup that was written before the marks existed.
applyFilters();

function applyFilters() {
  const needle = q.value.toLowerCase();
  const onlyLead = leadOnly && leadOnly.checked;
  let shown = 0;
  for (const r of rows) {
    const matchesText = r.textContent.toLowerCase().includes(needle);
    const matchesLead = !onlyLead || r.classList.contains("lead");
    // The applied split. Both pages are built from the same rows and decide
    // here which half they are showing, because the mark lives in this
    // browser and the page was written before it existed.
    const applied = isApplied(r);
    const skipped = isSkipped(r);
    const matchesView = VIEW === "applied" ? applied : VIEW === "skipped" ? skipped : !applied && !skipped;
    const show = matchesText && matchesLead && matchesView;
    r.style.display = show ? "" : "none";
    if (show) shown++;
  }
  const empty = document.getElementById("empty");
  if (empty) empty.style.display = shown ? "none" : "";
}
q.addEventListener("input", applyFilters);

// The marks live in this browser. Exporting them is how they become part of
// the permanent record: save the file, then run "npm run import-marks".
const exportBtn = document.getElementById("exportMarks");
if (exportBtn) exportBtn.addEventListener("click", () => {
  // The Email tab keeps its marks in this same browser; one export carries both.
  let emailMarks = {};
  try { emailMarks = JSON.parse(localStorage.getItem("email-marks") || "{}"); } catch { /* none */ }
  const emailApplied = {}, emailSkipped = {};
  for (const [address, m] of Object.entries(emailMarks)) (m.s === "applied" ? emailApplied : emailSkipped)[address] = m.at;
  const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), applied: marks, skipped: skips, emailApplied, emailSkipped }, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "marks.json";
  a.click();
  URL.revokeObjectURL(a.href);
});
if (leadOnly) leadOnly.addEventListener("change", applyFilters);

// Long text is cut to a few lines; "more" opens it in place.
document.addEventListener("click", (e) => {
  const btn = e.target.closest("button.more");
  if (!btn) return;
  const open = btn.previousElementSibling.classList.toggle("open");
  btn.textContent = open ? "▴ less" : "▾ more";
});
document.querySelectorAll("th").forEach((th, i) => {
  let asc = true;
  th.addEventListener("click", () => {
    const tbody = document.querySelector("tbody");
    // "today" and "tomorrow" are counts written as words, and sorting them
    // alphabetically would file the two most urgent rows under T.
    const WORDS = { closed: -1, today: 0, tomorrow: 1 };
    const num = (s) => (s.toLowerCase() in WORDS ? WORDS[s.toLowerCase()] : parseFloat(s));
    const sorted = [...tbody.querySelectorAll("tr")].sort((a, b) => {
      // A stacked cell names the value it sorts by; a plain cell sorts by its text.
      const key = (tr) => { const c = tr.children[i]; return (c.dataset.sort ?? c.textContent).trim(); };
      const x = key(a), y = key(b);
      // A blank sorts last either way: no deadline is not "very urgent".
      if (!x !== !y) return !x ? 1 : -1;
      const nx = num(x), ny = num(y);
      if (!isNaN(nx) && !isNaN(ny)) return asc ? nx - ny : ny - nx;
      return asc ? x.localeCompare(y) : y.localeCompare(x);
    });
    asc = !asc;
    sorted.forEach(r => tbody.appendChild(r));
  });
});
</script>
<script>${MARKS_SYNC_SCRIPT}</script>
</body></html>`;

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, html, "utf8");
  log.ok(`HTML → ${path}  (open in a browser to review)`);
  return body.length;
}
