#!/usr/bin/env node
// Form eval: replays saved real-world forms in WebKit and scores what Umete's
// local matching fills.
//
// 1. The test person "remembers" persona/learn-full.html with the real
//    content scripts (UME_COLLECT) and rememberAnswers, exactly as Remember
//    my answers does: the form's address becomes one structured answer.
// 2. Each corpus form is opened with network access blocked, the same content
//    scripts are injected, and UME_FILL runs with those saved answers.
// 3. Every labeled field is compared with what the person should get.
//
// Corpora (--corpus): Chromium's autofill corpus (fetch-chromium.sh), Firefox's
// form autofill test pages (fetch-firefox.sh, with hand-checked labels in
// labels/firefox), and Umete's own fixtures, which always run.
//
// Variants (--variant):
//   learned     every answer, address included, comes from remembering one form
//               (the address as Remember folds it from the form's fields)
//   structured  name, email, phone, company learned; the address is a
//               structured address answer, as entered in the app
//   opaque      (only when asked for) as learned, but as if the form that was
//               remembered named none of its fields: each answer keeps its
//               value and is called "Answer 1", "Answer 2"… A made-up worst
//               case, for seeing what an AI can do with values alone.
//   relabeled   (only when asked for) the opaque answers, each named again on
//               the device from its value: --labels app (as the app's Remember
//               does: an email or a phone number), or the experiments in
//               label.js: patterns (those and dates, by shape), apple (Apple's
//               on-device model), or both (patterns, then the model).
//
// AI matching (--ai), the step Fill runs after local matching for fields it
// left unhandled (UME_SCHEMAS):
//   off      local matching only (default)
//   dry      no requests; reports which missed fields the AI would be asked about
//   openai   the OpenAI Decisions API with OPENAI_API_KEY, as "OpenAI Decisions
//            (your key)" does; --model overrides the app's default
//   tinfoil  Tinfoil's decision models with TINFOIL_API_KEY (decision-large,
//            or --model); the same request
//
// Experiments, beyond what the app does (see ai.js):
//   --values         put each saved answer's value in its description
//   --threshold 0.6  the probability a choice needs to be applied
// Replies are kept in .cache, so a rerun or another --threshold asks nothing.
//
// Usage: node run.js [--corpus chromium|firefox|all] [--variant learned|structured|both|opaque|relabeled --labels app|patterns|apple|both] [--ai off|dry|openai|tinfoil] [--model m] [--values] [--threshold 0.6] [--only 017] [--verbose]
//        node compare.js    the AI runs in reports/ side by side

const fs = require("node:fs");
const path = require("node:path");
const { webkit } = require("playwright");
const { expectations, matches } = require("./expect.js");
const { parseExpected, mapRows } = require("./corpus.js");
const ai = require("./ai.js");
const { labelGroups, LABELS } = require("./label.js");
const { injectUmete } = require("./inject.js");
const { rememberAnswers } = require("../Extension/lib/matcher.js");

// Each corpus's pages and the .out files that label them, in Chromium's format.
const CORPORA = {
  chromium: {
    pages: path.join(__dirname, "corpus", "chromium"),
    labels: path.join(__dirname, "corpus", "chromium"),
    page: (labels, stem) => path.join(labels, stem)
  },
  // Pages are corpus/firefox/<Site>/<Page>.html; labels are <Site>_<Page>.out.
  firefox: {
    pages: path.join(__dirname, "corpus", "firefox"),
    labels: path.join(__dirname, "labels", "firefox"),
    page: (_, stem) => {
      const [site, ...rest] = stem.split("_");
      return path.join(__dirname, "corpus", "firefox", site, rest.join("_"));
    }
  },
  // Umete's own forms with hand-written labels, for cases the corpora lack.
  fixtures: {
    pages: path.join(__dirname, "fixtures"),
    labels: path.join(__dirname, "fixtures"),
    page: (labels, stem) => path.join(labels, stem)
  }
};
const REPORTS = path.join(__dirname, "reports");
const PERSONA = JSON.parse(fs.readFileSync(path.join(__dirname, "persona", "persona.json"), "utf8"));
const RULES = expectations(PERSONA);
const PAGE_TIMEOUT_MS = 15_000;

function parseArgs(argv) {
  const args = { corpus: "all", variant: "both", only: null, verbose: false, ai: "off", model: "", values: false, threshold: ai.MINIMUM_PROBABILITY, labels: "both" };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--corpus") args.corpus = argv[++i];
    else if (argv[i] === "--variant") args.variant = argv[++i];
    else if (argv[i] === "--only") args.only = argv[++i];
    else if (argv[i] === "--verbose") args.verbose = true;
    else if (argv[i] === "--ai") args.ai = argv[++i];
    else if (argv[i] === "--model") args.model = argv[++i];
    else if (argv[i] === "--values") args.values = true;
    else if (argv[i] === "--labels") args.labels = argv[++i];
    else if (argv[i] === "--threshold") args.threshold = Number(argv[++i]);
    else throw new Error(`Unknown argument ${argv[i]}`);
  }
  if (!["chromium", "firefox", "all"].includes(args.corpus)) throw new Error("--corpus is chromium, firefox, or all");
  if (!["learned", "structured", "both", "opaque", "relabeled"].includes(args.variant)) throw new Error("--variant is learned, structured, both, opaque, or relabeled");
  if (!["app", "patterns", "apple", "both"].includes(args.labels)) throw new Error("--labels is app, patterns, apple, or both");
  if (!["off", "dry", "openai", "tinfoil"].includes(args.ai)) throw new Error("--ai is off, dry, openai, or tinfoil");
  if (!(args.threshold > 0 && args.threshold <= 1)) throw new Error("--threshold is a probability above 0, up to 1");
  const provider = ai.PROVIDERS[args.ai];
  if (provider && !process.env[provider.key]) throw new Error(`--ai ${args.ai} needs ${provider.key} in the environment.`);
  if (provider) args.model ||= provider.model;
  return args;
}

// Every form control in DOM order, open shadow roots included, with what a
// person would read from it.
function snapshotControls() {
  const controls = [];
  const walk = (root) => {
    for (const element of root.querySelectorAll("*")) {
      if (element.matches("input, select, textarea")) controls.push(element);
      if (element.shadowRoot) walk(element.shadowRoot);
    }
  };
  walk(document);
  return controls.map((element, index) => {
    const select = element instanceof HTMLSelectElement ? element : null;
    const option = select ? select.options[select.selectedIndex] : null;
    return {
      index,
      tag: element.tagName.toLowerCase(),
      type: (element.type || "").toLowerCase(),
      name: element.getAttribute("name") || "",
      id: element.id || "",
      maxLength: typeof element.maxLength === "number" ? element.maxLength : -1,
      visible: element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible",
      value: element.type === "checkbox" || element.type === "radio" ? String(element.checked) : String(element.value ?? ""),
      optionText: option ? option.text.trim() : ""
    };
  });
}

async function remember(browser, variant, labels) {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(`file://${path.join(__dirname, "persona", "learn-full.html")}`);
  if (variant === "structured") await page.evaluate(() => document.querySelector("fieldset.address").remove());
  await injectUmete(page);
  const { answers: collected } = await page.evaluate(() => globalThis.__umeEvalSend({ type: "UME_COLLECT" }));
  await context.close();
  // As the popup does: the form's address becomes one structured answer.
  const { answers } = rememberAnswers([], collected);
  if (variant === "opaque" || variant === "relabeled") {
    let number = 0;
    const opaque = answers.map((answer) => {
      if (answer.answerType === "address") return answer;
      number += 1;
      const name = `Answer ${number}`;
      return {
        answerID: answer.answerID, accessibleName: name, label: name, accessibleDescription: "", autocomplete: "", form: "",
        group: "", id: "", inputType: "text", kind: answer.kind, name: "", placeholder: "", section: "", tableHeaders: [],
        value: answer.value
      };
    });
    if (variant === "opaque") return opaque;
    // Named again from their values alone, all the form's values together.
    const loose = opaque.filter((answer) => answer.answerType !== "address");
    if (labels === "app") {
      // What the app's Remember does with fields that say nothing (matcher.js).
      const fields = loose.map(({ answerID, ...answer }) => ({ ...answer, accessibleName: "", label: "" }));
      const named = rememberAnswers(opaque.filter((answer) => answer.answerType === "address"), fields).answers;
      console.log(`  named by the app's Remember: ${named.filter((answer) => answer.answerType !== "address").map((answer) => `${JSON.stringify(answer.value)} → ${answer.label || "(no name)"}`).join(", ")}`);
      return named;
    }
    const [kinds] = labelGroups([loose.map((answer) => String(answer.value))], labels);
    loose.forEach((answer, index) => {
      const named = LABELS[kinds[index].kind];
      if (!named) return;
      Object.assign(answer, { accessibleName: named.label, label: named.label }, named.inputType ? { inputType: named.inputType } : {}, named.answerType ? { answerType: named.answerType } : {});
    });
    console.log(`  named ${labels === "both" ? "by patterns, then Apple's model" : labels === "apple" ? "by Apple's model" : "by patterns"}: ${loose.map((answer) => `${JSON.stringify(answer.value)} → ${answer.label}`).join(", ")}`);
    return opaque;
  }
  if (variant === "structured") {
    const { houseNumber, streetName, administrativeAreaName, ...value } = PERSONA.address;
    answers.push({
      answerType: "address",
      accessibleName: "Home address",
      accessibleDescription: "", autocomplete: "", form: "", group: "", id: "", inputType: "",
      kind: "aggregate", label: "Home address", name: "", placeholder: "", section: "", tableHeaders: [],
      value
    });
  }
  return answers;
}

// Lines up UME_SCHEMAS fields (indexes into the content script's own list)
// with snapshot controls by name and id, in order.
function schemaControls(schemas, controls) {
  const used = new Set();
  const byField = new Map();
  for (const schema of schemas) {
    const control = controls.find((candidate) => !used.has(candidate.index)
      && candidate.name === (schema.name || "") && candidate.id === (schema.id || ""));
    if (!control) continue;
    used.add(control.index);
    byField.set(schema.field, control.index);
  }
  return byField;
}

async function askAI(answers, schemas, args) {
  const { requests, values } = ai.buildRequests(answers, schemas, args);
  const apiKey = process.env[ai.PROVIDERS[args.ai].key];
  // A form's requests go out together, as nothing in one depends on another.
  const results = await Promise.all(requests.map((body) => ai.ask(args.ai, body, { apiKey, model: args.model, threshold: args.threshold })));
  return {
    mappings: results.flatMap((result) => result.mappings),
    decisions: results.flatMap((result) => result.decisions),
    refusals: results.reduce((sum, result) => sum + result.refusals, 0),
    // How long each fresh request took; ones answered from .cache don't count.
    latencies: results.filter((result) => !result.cached).map((result) => result.milliseconds),
    characters: requests.reduce((sum, body) => sum + JSON.stringify(body).length, 0),
    values,
    requests: requests.length
  };
}

async function fillForm(browser, htmlPath, answers, args) {
  const context = await browser.newContext({ javaScriptEnabled: false });
  // Saved pages still point at their sites' scripts, images, and trackers.
  await context.route(/^(?!file:)/, (route) => route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(PAGE_TIMEOUT_MS);
  try {
    await page.goto(`file://${htmlPath}`, { waitUntil: "load", timeout: PAGE_TIMEOUT_MS }).catch(() => {});
    await injectUmete(page);
    const before = await page.evaluate(snapshotControls);
    const result = await page.evaluate((saved) => globalThis.__umeEvalSend({ type: "UME_FILL", answers: saved }), answers);
    const local = await page.evaluate(snapshotControls);
    if (args.ai === "off") return { before, after: local, local, result };
    const { fields: schemas = [] } = await page.evaluate((saved) => globalThis.__umeEvalSend({ type: "UME_SCHEMAS", answers: saved }), answers) || {};
    const asked = schemaControls(schemas, before);
    const aiInfo = { asked: [...asked.values()], requests: 0, characters: 0, decisions: {}, refusals: 0, latencies: [] };
    if (args.ai === "dry" && schemas.length) {
      const { requests } = ai.buildRequests(answers, schemas, args);
      aiInfo.requests = requests.length;
      aiInfo.characters = requests.reduce((sum, body) => sum + JSON.stringify(body).length, 0);
    }
    if (ai.PROVIDERS[args.ai] && schemas.length) {
      const { mappings, decisions, values, requests, refusals, latencies, characters } = await askAI(answers, schemas, args);
      Object.assign(aiInfo, { requests, refusals, latencies, characters });
      for (const decision of decisions) {
        const index = asked.get(decision.field);
        if (index !== undefined) aiInfo.decisions[index] = decision;
      }
      if (mappings.length) {
        await page.evaluate(({ mappings: chosen, values: saved }) => globalThis.__umeEvalSend({ type: "UME_APPLY_MAPPINGS", mappings: chosen, values: saved }), { mappings, values });
      }
    }
    const after = await page.evaluate(snapshotControls);
    return { before, after, local, result, aiInfo };
  } finally {
    await context.close();
  }
}

function readings(control) {
  return [control.value, control.optionText].filter(Boolean);
}

function changed(before, after) {
  return before.value !== after.value || before.optionText !== after.optionText;
}

function scoreForm(stem, expectedRows, before, after, local = after, aiInfo = null) {
  const fields = [];
  const mapped = mapRows(expectedRows, before);
  const labeledIndexes = new Set();
  for (const { row, control } of mapped) {
    if (!control) {
      fields.push({ outcome: "unmapped", type: row.type, name: row.name, label: row.label });
      continue;
    }
    labeledIndexes.add(control.index);
    const now = after[control.index];
    const filled = Boolean(now) && changed(control, now);
    const rule = RULES[row.type];
    const isPassword = control.type === "password";
    const base = { type: row.type, name: row.name, label: row.label, got: now ? (now.optionText || now.value) : "" };
    const outcomeOf = (state) => {
      const filled = Boolean(state) && changed(control, state);
      if (isPassword || rule?.sensitive) return filled ? "sensitive-fill" : "correct-skip";
      if (rule?.accept) return !filled ? "missed" : matches(rule, readings(state), state.optionText, state.maxLength) ? "correct" : "wrong";
      if (rule?.none) return filled ? "wrong" : "correct-skip";
      return filled ? "review" : "correct-skip";
    };
    // A field that already held the right value isn't a miss, and Umete
    // leaves out fields a person can't see; so does the score.
    const scoredOutcome = (state) => {
      const untouched = !changed(control, state || control);
      if (untouched && rule?.accept && control.value !== "" && matches(rule, readings(control), control.optionText, control.maxLength)) return "already-set";
      if (untouched && !control.visible && !(isPassword || rule?.sensitive)) return "hidden";
      return outcomeOf(state);
    };
    const outcome = scoredOutcome(now);
    if (outcome === "wrong" && rule?.accept) base.expected = rule.accept[0];
    if (aiInfo) {
      base.localOutcome = scoredOutcome(local[control.index]);
      base.askedAI = aiInfo.asked.includes(control.index);
      if (aiInfo.decisions[control.index]) base.aiDecision = aiInfo.decisions[control.index];
    }
    fields.push({ outcome, ...base });
  }
  // Fills on controls Chromium didn't label at all (checkboxes, radios, fields
  // it ignores), so they're still seen.
  for (const control of before) {
    if (labeledIndexes.has(control.index)) continue;
    const now = after[control.index];
    if (!now || !changed(control, now)) continue;
    const outcome = control.type === "password" ? "sensitive-fill" : "review";
    fields.push({ outcome, type: "(not labeled)", name: control.name || control.id, label: "", got: now.optionText || now.value, unlabeled: true });
  }
  return { form: stem, fields };
}

const OUTCOMES = ["correct", "wrong", "sensitive-fill", "missed", "correct-skip", "review", "unmapped", "hidden", "already-set"];

function tally(forms) {
  const totals = Object.fromEntries(OUTCOMES.map((outcome) => [outcome, 0]));
  for (const form of forms) for (const field of form.fields) totals[field.outcome] += 1;
  const attempted = totals.correct + totals.wrong;
  const shouldFill = totals.correct + totals.wrong + totals.missed;
  return {
    ...totals,
    precision: attempted ? totals.correct / attempted : 1,
    recall: shouldFill ? totals.correct / shouldFill : 1
  };
}

const pct = (value) => `${(value * 100).toFixed(1)}%`;

// What the AI step changed: fields local matching missed that the AI was
// asked about, and what came of them.
function aiSummary(forms) {
  const fields = forms.flatMap((form) => form.fields).filter((field) => field.localOutcome !== undefined);
  const missedLocally = fields.filter((field) => field.localOutcome === "missed");
  const asked = missedLocally.filter((field) => field.askedAI);
  const changedBy = (from, to) => fields.filter((field) => field.localOutcome === from && field.outcome === to).length;
  const requests = forms.reduce((sum, form) => sum + (form.aiRequests || 0), 0);
  const characters = forms.reduce((sum, form) => sum + (form.aiCharacters || 0), 0);
  const refusals = forms.reduce((sum, form) => sum + (form.aiRefusals || 0), 0);
  const latencies = forms.flatMap((form) => form.aiLatencies || []).sort((left, right) => left - right);
  const at = (share) => latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * share))];
  return {
    asked: asked.length,
    missedLocally: missedLocally.length,
    nowCorrect: changedBy("missed", "correct"),
    nowWrong: changedBy("missed", "wrong"),
    wrongWhereNothingBelonged: changedBy("correct-skip", "wrong"),
    reviewWhereNothingBelonged: changedBy("correct-skip", "review"),
    requests,
    inputTokens: Math.round(characters / 4),
    refusals,
    ...(latencies.length ? { medianMilliseconds: at(0.5), p90Milliseconds: at(0.9) } : {})
  };
}

function aiSummaryLine(summary) {
  return `AI: ${summary.asked} of ${summary.missedLocally} local misses asked about · ${summary.nowCorrect} now correct, ${summary.nowWrong} now wrong · ${summary.wrongWhereNothingBelonged} wrong and ${summary.reviewWhereNothingBelonged} for review where nothing belonged · ${summary.requests} requests${summary.inputTokens ? ` (~${Math.round(summary.inputTokens / 1000)}k input tokens)` : ""}${summary.refusals ? ` · ${summary.refusals} refused` : ""}${summary.medianMilliseconds ? ` · ${summary.medianMilliseconds} ms median, ${summary.p90Milliseconds} ms at the 90th percentile` : ""}`;
}

// What an AI run asked and sent, for its report's name and compare.js.
function aiConfig(args) {
  if (!ai.PROVIDERS[args.ai]) return null;
  return { provider: args.ai, model: args.model, parts: true, values: args.values, threshold: args.threshold };
}

function configTag(config) {
  if (!config) return "";
  return `-${config.provider}-${config.model.replace(/[^A-Za-z0-9.]+/g, "_")}-${config.values ? "values" : "labels"}${config.threshold === ai.MINIMUM_PROBABILITY ? "" : `-p${config.threshold}`}`;
}

// The totals for each corpus, as extra rows under the overall ones.
function corpusRows(forms) {
  const names = [...new Set(forms.map((form) => form.corpus))];
  if (names.length < 2) return [];
  return ["", "| Corpus | Forms | Correct | Wrong | Sensitive fills | Missed | Review | Precision | Recall |", "|---|---|---|---|---|---|---|---|---|",
    ...names.map((name) => {
      const subset = forms.filter((form) => form.corpus === name);
      const t = tally(subset);
      return `| ${name} | ${subset.length} | ${t.correct} | ${t.wrong} | ${t["sensitive-fill"]} | ${t.missed} | ${t.review} | ${pct(t.precision)} | ${pct(t.recall)} |`;
    })];
}

function markdownReport(variant, forms, totals, answers, startedAt) {
  const lines = [
    `# Umete form eval: ${[...new Set(forms.map((form) => form.corpus))].join(", ")}, ${variant} answers`,
    "",
    `${startedAt.toISOString()} · ${forms.length} forms · ${answers.length} saved answers`,
    "",
    "| Correct | Wrong | Sensitive fills | Missed | Review | Precision | Recall |",
    "|---|---|---|---|---|---|---|",
    `| ${totals.correct} | ${totals.wrong} | ${totals["sensitive-fill"]} | ${totals.missed} | ${totals.review} | ${pct(totals.precision)} | ${pct(totals.recall)} |`,
    "",
    ...corpusRows(forms),
    "",
    "Precision is correct ÷ (correct + wrong). Recall is correct ÷ fields the person had an answer for.",
    "Review counts fills on fields labeled UNKNOWN_TYPE or not labeled; they may be fine.",
    ""
  ];
  const section = (title, outcome) => {
    const rows = forms.flatMap((form) => form.fields.filter((field) => field.outcome === outcome).map((field) => ({ form: form.form, ...field })));
    if (!rows.length) return;
    lines.push(`## ${title} (${rows.length})`, "", "| Form | Field | Label | Type | Got | Expected |", "|---|---|---|---|---|---|");
    for (const row of rows) {
      const cell = (value) => String(value ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").slice(0, 60);
      lines.push(`| ${cell(row.form)} | ${cell(row.name)} | ${cell(row.label)} | ${cell(row.type)} | ${cell(row.got)} | ${cell(row.expected)} |`);
    }
    lines.push("");
  };
  section("Sensitive fills", "sensitive-fill");
  section("Wrong fills", "wrong");
  section("For review", "review");
  section("Missed", "missed");
  const errors = forms.filter((form) => form.error);
  if (errors.length) {
    lines.push(`## Forms that failed to run (${errors.length})`, "");
    for (const form of errors) lines.push(`- ${form.form}: ${form.error}`);
    lines.push("");
  }
  return lines.join("\n");
}

async function runVariant(browser, variant, args) {
  const answers = await remember(browser, variant, args.labels);
  const names = args.corpus === "all" ? Object.keys(CORPORA) : [args.corpus, "fixtures"];
  const entries = names.filter((name) => fs.existsSync(CORPORA[name].pages) && fs.existsSync(CORPORA[name].labels)).flatMap((name) => {
    const corpus = CORPORA[name];
    return fs.readdirSync(corpus.labels)
      .filter((file) => file.endsWith(".out"))
      .map((file) => ({ name, corpus, file: file.slice(0, -4), stem: name === "chromium" ? file.slice(0, -4) : `${name}/${file.slice(0, -4)}` }))
      .filter(({ stem }) => !args.only || stem.includes(args.only))
      .sort((left, right) => left.stem.localeCompare(right.stem));
  });
  const forms = [];
  for (const { name, corpus, file, stem } of entries) {
    const base = corpus.page(corpus.labels, file);
    const html = ["html", "htm", "xhtml"].map((ext) => `${base}.${ext}`).find((candidate) => fs.existsSync(candidate));
    if (!html) continue;
    const expectedRows = parseExpected(fs.readFileSync(path.join(corpus.labels, `${file}.out`), "utf8"));
    try {
      const { before, after, local, result, aiInfo } = await fillForm(browser, html, answers, args);
      const scored = scoreForm(stem, expectedRows, before, after, local, aiInfo);
      scored.corpus = name;
      if (aiInfo) {
        scored.aiRequests = aiInfo.requests;
        scored.aiCharacters = aiInfo.characters;
        scored.aiRefusals = aiInfo.refusals;
        scored.aiLatencies = aiInfo.latencies;
      }
      scored.umeteFilled = result?.filled ?? null;
      forms.push(scored);
      if (args.verbose) {
        const counts = tally([scored]);
        console.log(`${stem}: ${counts.correct} correct, ${counts.wrong} wrong, ${counts.missed} missed, ${counts["sensitive-fill"]} sensitive`);
      }
    } catch (error) {
      forms.push({ form: stem, corpus: name, fields: [], error: error.message.split("\n")[0] });
      if (args.verbose) console.log(`${stem}: ERROR ${error.message.split("\n")[0]}`);
    }
  }
  return { answers, forms, totals: tally(forms) };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const missing = ["chromium", "firefox"].filter((name) => (args.corpus === "all" || args.corpus === name) && !fs.existsSync(CORPORA[name].pages));
  for (const name of missing) console.warn(`No ${name} pages yet; run ./fetch-${name}.sh to include them.`);
  fs.mkdirSync(REPORTS, { recursive: true });
  const startedAt = new Date();
  const stamp = startedAt.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const variants = args.variant === "both" ? ["learned", "structured"] : [args.variant];
  const browser = await webkit.launch();
  let failed = false;
  try {
    for (const variant of variants) {
      const { answers, forms, totals } = await runVariant(browser, variant, args);
      const config = aiConfig(args);
      const name = variant === "relabeled" ? `relabeled-${args.labels}` : variant;
      const base = path.join(REPORTS, `${stamp}-${name}${configTag(config)}`);
      const summary = args.ai === "off" ? null : aiSummary(forms);
      fs.writeFileSync(`${base}.json`, JSON.stringify({ variant: name, startedAt, ...(config ? { ai: config, aiSummary: summary } : {}), answers, totals, forms }, null, 2));
      fs.writeFileSync(`${base}.md`, markdownReport(variant, forms, totals, answers, startedAt));
      for (const line of corpusRows(forms).slice(3)) console.log(`  ${line}`);
      console.log(`${variant}: ${totals.correct} correct, ${totals.wrong} wrong, ${totals["sensitive-fill"]} sensitive fills, ${totals.missed} missed, ${totals.review} for review · precision ${pct(totals.precision)}, recall ${pct(totals.recall)}`);
      if (summary) console.log(`  ${aiSummaryLine(summary)}`);
      console.log(`  ${path.relative(process.cwd(), base)}.md`);
      if (totals["sensitive-fill"] > 0) failed = true;
    }
  } finally {
    await browser.close();
  }
  // A sensitive fill breaks a promise Umete makes, so it fails the run.
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 2;
});
