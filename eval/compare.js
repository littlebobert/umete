// Puts the AI runs in reports/ side by side: for each set of answers, what local
// matching fills alone, then each provider, model, and what was sent, from its
// latest report.
//
// Usage: node compare.js [--variant learned|structured|opaque]

const fs = require("node:fs");
const path = require("node:path");

const REPORTS = path.join(__dirname, "reports");
const only = process.argv.includes("--variant") ? process.argv[process.argv.indexOf("--variant") + 1] : null;
const pct = (value) => `${(value * 100).toFixed(1)}%`;

function tally(outcomes) {
  const count = (name) => outcomes.filter((outcome) => outcome === name).length;
  const [correct, wrong, missed] = [count("correct"), count("wrong"), count("missed")];
  return {
    correct, wrong, missed, review: count("review"), sensitive: count("sensitive-fill"),
    precision: correct + wrong ? correct / (correct + wrong) : 1,
    recall: correct + wrong + missed ? correct / (correct + wrong + missed) : 1
  };
}

const latest = new Map();
for (const file of fs.existsSync(REPORTS) ? fs.readdirSync(REPORTS).filter((name) => name.endsWith(".json")).sort() : []) {
  const report = JSON.parse(fs.readFileSync(path.join(REPORTS, file), "utf8"));
  if (!report.ai || (only && report.variant !== only)) continue;
  const { provider, model, parts, values, threshold } = report.ai;
  latest.set([report.variant, provider, model, parts, values, threshold].join("|"), report);
}
if (!latest.size) {
  console.log("No AI runs in reports/ yet. Run node run.js --ai openai or --ai tinfoil first.");
  process.exit(0);
}

const variants = [...new Set([...latest.values()].map((report) => report.variant))];
for (const variant of variants) {
  const reports = [...latest.values()].filter((report) => report.variant === variant);
  console.log(`\n## ${variant} answers\n`);
  console.log("| AI | Sends | Cutoff | Correct | Wrong | Sensitive | Review | Missed | Precision | Recall | AI: right | AI: wrong | AI: filled where nothing belonged | Refused | Median |");
  console.log("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
  const row = (name, sends, cutoff, t, summary) => console.log(`| ${name} | ${sends} | ${cutoff} | ${t.correct} | ${t.wrong} | ${t.sensitive} | ${t.review} | ${t.missed} | ${pct(t.precision)} | ${pct(t.recall)} | ${summary ? `+${summary.nowCorrect}` : ""} | ${summary ? summary.nowWrong : ""} | ${summary ? `${summary.wrongWhereNothingBelonged} wrong, ${summary.reviewWhereNothingBelonged} to review` : ""} | ${summary ? summary.refusals : ""} | ${summary?.medianMilliseconds ? `${(summary.medianMilliseconds / 1000).toFixed(1)} s` : ""} |`);
  // Every AI run of these answers starts from the same local fill.
  const fields = reports[0].forms.flatMap((form) => form.fields);
  row("none (local matching)", "", "", tally(fields.map((field) => field.localOutcome ?? field.outcome)), null);
  for (const report of reports) {
    const { provider, model, parts, values, threshold } = report.ai;
    // Runs from before the app offered a saved address to the AI say so.
    const sends = ["labels", parts ? "" : "no address parts", values ? "values" : ""].filter(Boolean).join(" + ");
    row(`${provider} ${model}`, sends, threshold, tally(report.forms.flatMap((form) => form.fields).map((field) => field.outcome)), report.aiSummary);
  }
}
