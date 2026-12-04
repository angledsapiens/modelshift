#!/usr/bin/env node
/**
 * Calendar freshness check. For every official source page in data/retirements.json, fetch the page,
 * reduce it to a fingerprint (the model-like ids and dates in its visible text) and compare it with the
 * fingerprint stored in data/source-fingerprints.json. Prints a markdown report of what appeared or
 * disappeared, so a maintainer can update the calendar by hand from the official page.
 *
 *   node scripts/check-sources.mjs            report changes (exit 0; writes the report to stdout)
 *   node scripts/check-sources.mjs --update   store the current fingerprints (after updating the calendar)
 *   node scripts/check-sources.mjs --out f.md also write the report to a file
 *
 * Exit code 0 whether or not pages changed; the first report line says "changed" or "unchanged" so
 * CI can decide whether to open an issue. Pages that fail to load are reported, not treated as changes.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const calPath = fileURLToPath(new URL("data/retirements.json", root));
const fpPath = fileURLToPath(new URL("data/source-fingerprints.json", root));

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

export function visibleText(html) {
  // <noscript> is kept: some docs sites (Google AI Studio) serve the page's text there to non-JavaScript readers.
  return html
    .replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/\s+/g, " ");
}

/** Model-like ids and dates: what a retirement table is made of. Navigation text and prose drop out. */
export function fingerprint(text) {
  const out = new Set();
  for (const m of text.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)) out.add(m[0]);
  for (const m of text.matchAll(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? (\d{1,2}),? (\d{4})\b/g))
    out.add(`${m[3]}-${String(MONTHS[m[1].toLowerCase()]).padStart(2, "0")}-${m[2].padStart(2, "0")}`);
  // ids: lower-case words with a hyphen or dot and a digit, e.g. gpt-4o-mini, claude-opus-4-5, mistral.voxtral-mini-3b-2507
  for (const m of text.matchAll(/(?<![\w./-])([a-z][a-z0-9]*(?:[.-][a-z0-9]+)+(?::\d+)?)(?![\w/-])/g)) {
    const id = m[1];
    if (/\d/.test(id) && /[a-z]{2}/.test(id) && id.length <= 80 && !/^(v\d|h\d|x\d|utf-|iso-|ietf-)/.test(id)) out.add(id);
  }
  return [...out].sort();
}

async function fetchPage(url) {
  try {
    const res = await fetch(url, { headers: { "user-agent": "modelshift calendar check (+https://github.com/angledsapiens/modelshift)" }, signal: AbortSignal.timeout(60_000) });
    if (!res.ok) return { error: `HTTP ${res.status}` };
    return { html: await res.text() };
  } catch (e) {
    return { error: e.message };
  }
}

async function main(argv) {
  const update = argv.includes("--update");
  const outIdx = argv.indexOf("--out");
  const cal = JSON.parse(readFileSync(calPath, "utf8"));
  let stored = {};
  try {
    stored = JSON.parse(readFileSync(fpPath, "utf8")).sources ?? {};
  } catch {
    /* first run */
  }
  const next = {};
  const sections = [];
  let changed = 0;
  for (const [provider, url] of Object.entries(cal.sources)) {
    const page = await fetchPage(url);
    if (page.error) {
      sections.push(`### ${provider}: could not load\n\n${url}: ${page.error}. Check it by hand.`);
      if (stored[provider]) next[provider] = stored[provider];
      continue;
    }
    const tokens = fingerprint(visibleText(page.html));
    next[provider] = { url, tokens };
    const before = new Set(stored[provider]?.url === url ? stored[provider].tokens : []);
    if (!before.size) {
      sections.push(`### ${provider}: no stored fingerprint\n\n${tokens.length} ids and dates recorded from ${url}.`);
      continue;
    }
    const added = tokens.filter((t) => !before.has(t));
    const removed = [...before].filter((t) => !tokens.includes(t));
    if (!added.length && !removed.length) continue;
    changed++;
    sections.push(
      `### ${provider}: changed\n\n${url}\n\n` +
        (added.length ? `New on the page: ${added.map((t) => `\`${t}\``).join(", ")}\n\n` : "") +
        (removed.length ? `No longer on the page: ${removed.map((t) => `\`${t}\``).join(", ")}\n\n` : "") +
        "Read the page, then update `data/retirements.json` (every entry from the official page) and run `node scripts/check-sources.mjs --update`.",
    );
  }
  const report = `${changed ? "changed" : "unchanged"}\n\n## Retirement sources: ${changed} changed\n\nCalendar last updated ${cal.updated}.\n\n${sections.join("\n\n") || "No changes."}\n`;
  process.stdout.write(report);
  if (outIdx > 0) writeFileSync(argv[outIdx + 1], report);
  if (update) writeFileSync(fpPath, JSON.stringify({ checked: new Date().toISOString().slice(0, 10), sources: next }, null, 1) + "\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main(process.argv.slice(2));
