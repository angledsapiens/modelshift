import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { matchSegment, normalizeId, stringSegments, detectHosts } from "../src/scan/matchers.js";
import { assess, scanRepo, scanText, sortAssessments } from "../src/scan/index.js";
import { loadCalendar } from "../src/calendar.js";
import { parseArgs } from "../src/cli.js";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/sample-repo", import.meta.url));
const TODAY = "2026-11-24";

test("string segments only come from literals and config values", () => {
  assert.deepEqual(stringSegments(`x = call(model="gpt-4o") # o3`, ".py"), ["gpt-4o"]);
  assert.deepEqual(stringSegments(`MODEL=gpt-4-turbo`, ".env"), ["gpt-4-turbo"]);
  assert.deepEqual(stringSegments(`  model: o3`, ".yaml"), ["o3"]);
  assert.deepEqual(stringSegments(`const o3 = 1;`, ".ts"), []);
});

test("adjacent ids are both detected; gateway ids are reported once", () => {
  const ids = matchSegment("gpt-4o vs gpt-4o-mini").map((m) => m.rawId);
  assert.deepEqual(ids.sort(), ["gpt-4o", "gpt-4o-mini"]);
  const gw = matchSegment("openai/gpt-4o-mini-2024-07-18");
  assert.equal(gw.length, 1);
  assert.equal(gw[0].rawId, "openai/gpt-4o-mini-2024-07-18");
});

test("no false positives from object paths or non-model org paths", () => {
  assert.equal(matchSegment("meta.get").length, 0);
  assert.equal(matchSegment("meta.ayanamsa").length, 0);
  assert.equal(matchSegment("google/callback").length, 0);
  assert.equal(matchSegment("microsoft/vscode").length, 0);
  assert.equal(matchSegment("meta.llama3-70b-instruct-v1:0")[0]?.family, "bedrock");
  assert.equal(matchSegment("google/gemma-3-12b-it")[0]?.rawId, "google/gemma-3-12b-it");
});

test("short o-series ids only match as a whole value", () => {
  assert.equal(matchSegment("o3").length, 1);
  assert.equal(matchSegment("use o3 here").length, 0);
});

test("normalization handles fine-tunes, gemini paths and gateway prefixes", () => {
  assert.equal(normalizeId("ft:gpt-4o-mini-2024-07-18:acme::abc", "openai"), "gpt-4o-mini-2024-07-18");
  assert.equal(normalizeId("models/gemini-2.5-pro", "google"), "gemini-2.5-pro");
  assert.equal(normalizeId("openai/gpt-4o", "open-weight"), "gpt-4o");
  assert.equal(normalizeId("Qwen/Qwen3-235B-A22B", "open-weight"), "qwen/qwen3-235b-a22b");
});

test("host detection", () => {
  assert.deepEqual(detectHosts(`baseURL: "https://api.deepinfra.com/v1/openai"`), ["deepinfra"]);
  assert.deepEqual(detectHosts(`OPENROUTER_API_KEY`), ["openrouter"]);
});

test("scanning the fixture repo finds the expected ids", () => {
  const ids = new Set(scanRepo(FIXTURE).map((f) => f.id));
  for (const id of [
    "gpt-4o-2024-08-06", "gpt-4o", "gpt-4o-mini-2024-07-18", "gpt-6-luna", "claude-sonnet-4-5-20250929",
    "gemini-2.5-pro", "meta-llama/meta-llama-3.1-70b-instruct", "qwen/qwen3-235b-a22b", "gpt-4-turbo", "o3",
  ]) assert.ok(ids.has(id), `missing ${id} in ${[...ids].join(", ")}`);
  assert.ok(![...ids].some((i) => i.includes("comment")));
});

test("assessment against the calendar", () => {
  const cal = loadCalendar();
  const byId = new Map(assess(scanRepo(FIXTURE), cal, TODAY).map((a) => [a.id, a]));
  assert.equal(byId.get("gpt-4o-2024-08-06")?.status, "retiring");
  assert.equal(byId.get("gpt-4o-2024-08-06")?.daysLeft, 51);
  assert.equal(byId.get("gpt-4o-2024-08-06")?.replacement, "gpt-6-luna");
  assert.equal(byId.get("gpt-4o-mini-2024-07-18")?.status, "retiring"); // fine-tune + gateway id follow base model
  assert.equal(byId.get("gpt-4-turbo")?.status, "retired");
  assert.equal(byId.get("o3")?.status, "retiring");
  assert.equal(byId.get("gpt-4o")?.status, "check"); // undated alias
  assert.equal(byId.get("claude-sonnet-4-5-20250929")?.daysLeft, 6);
  assert.equal(byId.get("gemini-2.5-pro")?.status, "retiring");
  assert.equal(byId.get("gpt-6-luna")?.status, "ok");
  const sorted = sortAssessments([...byId.values()]);
  assert.equal(sorted[0].status, "retired");
});

test("every calendar entry has a provider source and valid dates", () => {
  const cal = loadCalendar();
  for (const e of cal.entries) {
    assert.ok(cal.sources[e.provider], `no source for ${e.provider}`);
    if (e.shutdown) assert.match(e.shutdown, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(e.ids.length > 0);
  }
  // Azure OpenAI reuses OpenAI's model names with its own dates, so ids are unique within each namespace.
  for (const azure of [false, true]) {
    const all = cal.entries.filter((e) => (e.provider === "azure") === azure).flatMap((e) => e.ids.map((i) => i.toLowerCase()));
    assert.equal(new Set(all).size, all.length, `duplicate id across ${azure ? "Azure" : "non-Azure"} calendar entries`);
  }
});

test("code that talks to Azure OpenAI gets Azure's retirement dates", () => {
  const cal = loadCalendar();
  const today = "2026-12-04";
  const azure = scanText(`from openai import AzureOpenAI
client = AzureOpenAI(azure_endpoint=ep)
m = "gpt-4o-2024-08-06"`, "a.py", ".py");
  assert.equal(azure[0].azure, true);
  const a = assess(azure, cal, today)[0];
  assert.equal(a.shutdown, "2027-04-14"); // OpenAI's own API: 2027-01-14
  assert.equal(a.replacement, "gpt-5.1");
  assert.match(a.source!, /learn\.microsoft\.com/);
  assert.match(a.note!, /Azure OpenAI schedule/);

  // Same id used both ways: OpenAI's date, with Azure's in the note.
  const plain = scanText(`m = "gpt-4o-2024-08-06"`, "b.py", ".py");
  const mixed = assess([...azure, ...plain], cal, today)[0];
  assert.equal(mixed.shutdown, "2027-01-14");
  assert.match(mixed.note!, /Azure OpenAI, which retires it on 2027-04-14/);

  // OpenAI-only code is unchanged.
  assert.equal(assess(plain, cal, today)[0].shutdown, "2027-01-14");

  // An id OpenAI retires but Azure doesn't (yet): not flagged for Azure-only code, with a note.
  const azureLuna = assess(scanText(`AzureOpenAI()
"gpt-5-mini-2025-08-07"`, "c.py", ".py"), cal, today)[0];
  assert.equal(azureLuna.status, "ok");
  assert.match(azureLuna.note!, /OpenAI's own API retires it on 2026-12-11/);
});

test("Bedrock inference-profile ids and newly listed families are matched", () => {
  const cal = loadCalendar();
  const f = scanText(`ids = ["us.anthropic.claude-sonnet-4-5-20250929-v1:0", "mistral.voxtral-small-24b-2507", "gpt-live-1", "voxtral-mini-tts-2603"]`, "d.py", ".py");
  const byId = new Map(assess(f, cal, "2026-12-04").map((a) => [a.id, a]));
  assert.equal(byId.get("us.anthropic.claude-sonnet-4-5-20250929-v1:0")?.shutdown, "2027-04-08");
  assert.equal(byId.get("mistral.voxtral-small-24b-2507")?.shutdown, "2027-03-30");
  assert.equal(byId.get("gpt-live-1")?.shutdown, "2027-06-01");
  assert.equal(byId.get("voxtral-mini-tts-2603")?.shutdown, "2027-04-30");
});

test("scanText ignores very long lines", () => {
  assert.equal(scanText(`"gpt-4o"` + " ".repeat(3000), "x.ts", ".ts").length, 0);
});

test("CLI argument parsing", () => {
  const a = parseArgs(["scan", "./repo", "--live", "--providers", "deepinfra,openrouter", "--fail-on", "retiring"]);
  assert.equal(a.cmd, "scan");
  assert.equal(a.path, "./repo");
  assert.equal(a.live, true);
  assert.deepEqual(a.providers, ["deepinfra", "openrouter"]);
  assert.equal(a.failOn, "retiring");
  assert.deepEqual(a.errors, []);
});

test("CLI rejects unknown options and missing values instead of ignoring them", () => {
  const typo = parseArgs(["run", "--fail-on-unsafee", "--from", "openai:gpt-4o"]);
  assert.match(typo.errors[0], /Unknown option --fail-on-unsafee\. Did you mean --fail-on-unsafe\?/);
  assert.equal(typo.opts["--from"], "openai:gpt-4o"); // the typo didn't swallow the next option
  assert.match(parseArgs(["scan", "--format", "markdown"]).errors[0], /Unknown option --format/);
  assert.match(parseArgs(["run", "--from"]).errors[0], /--from needs a value/);
  assert.match(parseArgs(["run", "--from", "--to", "x"]).errors[0], /--from needs a value/);
  assert.match(parseArgs(["scan", "--json=yes"]).errors[0], /--json doesn't take a value/);
  const eq = parseArgs(["run", "--from=openai:gpt-4o", "--temperature", "-0.5", "-o", "r.json"]);
  assert.deepEqual(eq.errors, []);
  assert.equal(eq.opts["--from"], "openai:gpt-4o");
  assert.equal(eq.opts["--temperature"], "-0.5");
  assert.equal(eq.opts["--out"], "r.json");
  assert.equal(parseArgs(["--zzzzzzzzzz"]).errors[0].includes("Did you mean"), false);
});
