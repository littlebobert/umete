// An experiment: can a saved answer whose label says nothing ("Answer 3") be
// named on the device, from its value, when it's remembered? Then local
// matching and a labels-only AI could use it, and its value would still never
// leave the device.
//
// Two ways of naming, each given only the values remembered from one form:
//   patterns  shapes anyone can check: an email address, a phone number, a date
//   apple     Apple's on-device model (Foundation Models), through
//             ondevice/label-answers.swift, built on first use; needs a Mac
//             with Apple Intelligence on
//
// node label.js [--method patterns|apple|both]
//   scores each against persona/label-cases.json, made-up people's values of
//   known kinds, and says which kinds each gets right.
// run.js --variant relabeled --labels patterns|apple|both
//   names the test person's unlabeled answers that way, then fills the forms.

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const SOURCE = path.join(__dirname, "ondevice", "label-answers.swift");
const BINARY = path.join(__dirname, "ondevice", ".build", "label-answers");

// What a named answer is saved as: the label local matching and the AI read.
const LABELS = {
  givenName: { label: "First name" },
  familyName: { label: "Last name" },
  fullName: { label: "Full name" },
  email: { label: "Email address", inputType: "email" },
  phone: { label: "Phone number", inputType: "tel", answerType: "phone" },
  company: { label: "Company" },
  streetAddress: { label: "Street address" },
  city: { label: "City" },
  stateOrProvince: { label: "State or province" },
  postalCode: { label: "ZIP or postal code" },
  country: { label: "Country" },
  date: { label: "Date" }
};

// Only what a shape settles. A run of digits could be a ZIP code, a year, or
// a membership number, so it stays unnamed.
function byPattern(value) {
  const text = String(value).trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return "email";
  const digits = text.replace(/\D/g, "");
  if (/^(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4})$/.test(text)) return "date";
  // Not a ZIP+4 ("97232-1104"), which has a phone number's digits and dash.
  if (/^\+?[\d\s().-]+$/.test(text) && digits.length >= 9 && digits.length <= 15 && /[\s().+-]/.test(text) && !/^\d{5}-\d{4}$/.test(text)) return "phone";
  return "other";
}

function buildLabeler() {
  const stale = !fs.existsSync(BINARY) || fs.statSync(BINARY).mtimeMs < fs.statSync(SOURCE).mtimeMs;
  if (!stale) return;
  fs.mkdirSync(path.dirname(BINARY), { recursive: true });
  execFileSync("xcrun", ["swiftc", "-O", "-parse-as-library", SOURCE, "-o", BINARY], { stdio: ["ignore", "inherit", "inherit"] });
}

function byAppleModel(groups) {
  buildLabeler();
  const output = execFileSync(BINARY, { input: JSON.stringify({ groups }), maxBuffer: 16 * 1024 * 1024 });
  return JSON.parse(output).groups;
}

// The kind of each value in each group, as { value, kind, seconds? }.
// "both" takes what a pattern settles and asks the model about the rest.
function labelGroups(groups, method) {
  const patterns = groups.map((group) => group.map((value) => ({ value, kind: byPattern(value) })));
  if (method === "patterns") return patterns;
  const model = byAppleModel(groups);
  if (method === "apple") return model;
  return patterns.map((group, index) => group.map((row, position) => (row.kind === "other" ? model[index][position] : row)));
}

module.exports = { labelGroups, LABELS };

function main() {
  const argv = process.argv.slice(2);
  const method = argv.includes("--method") ? argv[argv.indexOf("--method") + 1] : "both";
  if (!["patterns", "apple", "both"].includes(method)) throw new Error("--method is patterns, apple, or both");
  const cases = JSON.parse(fs.readFileSync(path.join(__dirname, "persona", "label-cases.json"), "utf8"));
  // Each person's form, plus one of the values that are none of the kinds.
  const forms = cases.people.map((person, index) => [...Object.entries(person), ["other", cases.other[index % cases.other.length]]]);
  const groups = forms.map((form) => form.map(([, value]) => value));
  const methods = method === "both" ? ["patterns", "apple", "both"] : [method];
  for (const name of methods) {
    const started = Date.now();
    const labeled = labelGroups(groups, name);
    const kinds = {};
    const misses = [];
    let seconds = [];
    forms.forEach((form, index) => form.forEach(([expected, value], position) => {
      const row = labeled[index][position];
      kinds[expected] ??= { right: 0, wrong: 0, unnamed: 0, total: 0 };
      kinds[expected].total += 1;
      if (row.kind === expected) kinds[expected].right += 1;
      else if (row.kind === "other") kinds[expected].unnamed += 1;
      else {
        kinds[expected].wrong += 1;
        misses.push(`${JSON.stringify(value)} is ${expected}, named ${row.kind}`);
      }
      if (row.seconds) seconds.push(row.seconds);
    }));
    const total = Object.values(kinds).reduce((sum, kind) => ({ right: sum.right + kind.right, wrong: sum.wrong + kind.wrong, unnamed: sum.unnamed + kind.unnamed, total: sum.total + kind.total }), { right: 0, wrong: 0, unnamed: 0, total: 0 });
    seconds = seconds.sort((left, right) => left - right);
    console.log(`\n## ${name}: ${total.right} of ${total.total} right, ${total.wrong} named wrongly, ${total.unnamed} left unnamed${seconds.length ? ` · ${seconds[Math.floor(seconds.length / 2)].toFixed(2)} s a value (median), ${((Date.now() - started) / 1000).toFixed(0)} s in all` : ""}\n`);
    console.log("| Kind | Values | Right | Named wrongly | Left unnamed |\n|---|---|---|---|---|");
    for (const [kind, count] of Object.entries(kinds)) console.log(`| ${kind} | ${count.total} | ${count.right} | ${count.wrong} | ${count.unnamed} |`);
    if (misses.length) console.log(`\nNamed wrongly:\n${misses.map((miss) => `- ${miss}`).join("\n")}`);
  }
}

if (require.main === module) main();
