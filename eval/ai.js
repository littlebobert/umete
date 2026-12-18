// The AI step of Fill, ported from the app so the eval can run it:
// popup.js (aiSavedEntries, schemaForAI) and SafariWebExtensionHandler.swift
// (sanitizing, then requestDecisions and its helpers for the OpenAI Decisions
// API). Keep this in step with those files; the constants are copied as-is.
//
// One thing here goes beyond what the app sends, for measuring whether it'd be
// worth sending (run.js --values, off unless asked for): each saved answer's
// description includes its value. And one more provider: Tinfoil's decision
// models, which take the same request.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { addressParts, addressValue } = require("../Extension/lib/matcher.js");

const AI_SCHEMA_KEYS = [
  "accessibleDescription", "accessibleName", "answerType", "autocomplete", "form", "group",
  "groupName", "id", "inputType", "kind", "label", "name", "options", "placeholder",
  "required", "section", "tableHeaders", "userLabel"
];
const UMETE_URL = "https://api.umete.jp/v1/decisions";
const PROVIDERS = {
  openai: { url: "https://api.openai.com/v1/decisions", key: "OPENAI_API_KEY", model: "gpt-6-luna" },
  // Asked directly here, with the key, as Karui's eval does; an app would seal
  // the request to the enclave instead.
  tinfoil: { url: "https://inference.tinfoil.sh/v1/decisions", key: "TINFOIL_API_KEY", model: "decision-large" }
};
const CACHE = path.join(__dirname, ".cache");
const QUESTIONS_PER_REQUEST = 10;
const MAXIMUM_CHOICES = 30;
const MAXIMUM_INPUT_CHARACTERS = 7_800;
const MAXIMUM_DESCRIPTION_CHARACTERS = 280;
const MINIMUM_PROBABILITY = 0.6;
const ADDRESS_PART = "addressPart";
const NONE = "none";

function schemaForAI(source, identityKey, identityValue) {
  const result = { [identityKey]: identityValue };
  for (const key of AI_SCHEMA_KEYS) if (source?.[key] !== undefined) result[key] = source[key];
  return result;
}

// popup.js aiSavedEntries, without contacts: the test person has none.
function aiSavedEntries(answers) {
  const addressCount = answers.filter((answer) => answer.answerType === "address").length;
  return answers.flatMap((answer, index) => {
    if (answer.answerType === "address") {
      if (addressCount !== 1) return [];
      return addressParts(answer).map(({ part, entry }) => ({ key: `saved-${index}-${part}`, ...entry }));
    }
    return [{ key: `saved-${index}`, ...answer }];
  });
}

function describe(schema, includeOptions) {
  const parts = [];
  const name = [schema.userLabel, schema.accessibleName, schema.label].find((value) => typeof value === "string" && value);
  if (name) parts.push(`labeled "${name}"`);
  // Only saved answers carry a value this far, and only with --values.
  if (schema.value !== undefined && typeof schema.value !== "object") {
    parts.push(`value "${String(schema.value).replace(/\s+/g, " ").slice(0, 80)}"${schema.countryCode ? ` (calling code +${schema.countryCode})` : ""}`);
  }
  if (schema.answerType && schema.answerType !== ADDRESS_PART) parts.push(`type ${schema.answerType}`);
  if (schema.inputType && schema.inputType !== "text") parts.push(`input ${schema.inputType}`);
  if (schema.kind && schema.kind !== "text") parts.push(schema.kind);
  if (schema.autocomplete) parts.push(`autocomplete ${schema.autocomplete}`);
  if (schema.placeholder) parts.push(`placeholder "${schema.placeholder}"`);
  if (schema.accessibleDescription) parts.push(`hint "${schema.accessibleDescription}"`);
  const context = [schema.group, schema.section, schema.form].filter((value) => typeof value === "string" && value);
  if (context.length) parts.push(`in ${context.map((value) => `"${value}"`).join(" / ")}`);
  if (Array.isArray(schema.tableHeaders) && schema.tableHeaders.length) parts.push(`columns ${schema.tableHeaders.join(", ")}`);
  if (includeOptions && Array.isArray(schema.options) && schema.options.length) parts.push(`options: ${schema.options.slice(0, 12).join(" | ")}`);
  if (schema.name) parts.push(`name=${schema.name}`);
  return parts.length ? parts.join(", ") : "unlabeled field";
}

function decisionInput(fields, values = false) {
  const lines = fields.map((field) => `- ${field.field}: ${describe(field, true).slice(0, MAXIMUM_DESCRIPTION_CHARACTERS * 2)}`);
  const about = values
    ? "Each saved answer is described by what it was originally entered for and its value."
    : "Each saved answer is described by what it was originally entered for, not its value.";
  const text = `A web form has these unfilled fields. ${about}\n` + lines.join("\n");
  return text.slice(0, MAXIMUM_INPUT_CHARACTERS);
}

function decisionInstructions(field) {
  return `Which saved answer should fill form field ${field.field} (${describe(field, false)})? Choose a saved answer only when its meaning clearly matches this field. If nothing fits, or two could fit equally, choose none.`;
}

function tokens(schema) {
  const text = ["userLabel", "accessibleName", "label", "name", "placeholder", "autocomplete", "group", "section"]
    .map((key) => schema[key]).filter((value) => typeof value === "string").join(" ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase();
  return new Set(text.split(/[^\p{L}\p{N}]+/u).filter((token) => token.length > 1));
}

function decisionChoices(field, candidates) {
  const fieldKind = field.kind || "text";
  const fieldInputType = field.inputType || "";
  const fieldTokens = tokens(field);
  const ranked = candidates
    .filter((candidate) => ((candidate.kind || "text") === "checkbox") === (fieldKind === "checkbox"))
    .map((candidate) => {
      let score = 0;
      if ((candidate.inputType || "") === fieldInputType) score += 3;
      if ((candidate.kind || "text") === fieldKind) score += 1;
      for (const token of tokens(candidate)) if (fieldTokens.has(token)) score += 2;
      return { score, candidate };
    });
  // Swift's sort isn't stable; ties keep their order here.
  const kept = ranked.length > MAXIMUM_CHOICES
    ? ranked.slice().sort((left, right) => right.score - left.score).slice(0, MAXIMUM_CHOICES)
    : ranked;
  return kept.map(({ candidate }) => ({
    value: candidate.key,
    description: `Saved answer ${describe(candidate, false)}`.slice(0, MAXIMUM_DESCRIPTION_CHARACTERS)
  }));
}

// Builds the requests Fill would send for these unmatched fields.
function buildRequests(answers, fields, { values = false } = {}) {
  const saved = aiSavedEntries(answers).map((answer) => {
    const schema = schemaForAI(answer, "key", answer.key);
    if (values && answer.answerType === ADDRESS_PART) schema.value = addressValue(answer, answer.addressPart);
    else if (values) for (const key of ["value", "countryCode"]) if (answer[key] !== undefined) schema[key] = answer[key];
    return schema;
  });
  const sanitized = fields.map((field) => schemaForAI(field, "field", field.field));
  const requests = [];
  for (let start = 0; start < sanitized.length; start += QUESTIONS_PER_REQUEST) {
    const chunk = sanitized.slice(start, start + QUESTIONS_PER_REQUEST);
    const questions = chunk.flatMap((field) => {
      const choices = decisionChoices(field, saved);
      if (!choices.length) return [];
      return [{
        type: "choice",
        name: field.field,
        instructions: decisionInstructions(field).slice(0, 600),
        choices: [{ value: NONE, description: "No saved answer belongs in this field, or it is ambiguous which one does." }, ...choices]
      }];
    });
    if (questions.length) requests.push({ input: decisionInput(chunk, values), questions });
  }
  return { requests, values: aiSavedEntries(answers) };
}

// A stable, random-looking device ID per eval install, as the app sends one.
function evalDeviceID() {
  return crypto.createHash("sha256").update(`umete-eval-${__dirname}`).digest("hex").slice(0, 32);
}

// One request's reply, from .cache when this exact request was made before:
// a rerun, or the same run at another --threshold, then costs nothing. Only the
// fictional test person's data is ever in there.
async function post(provider, payload, headers, url) {
  const file = path.join(CACHE, `${crypto.createHash("sha256").update(JSON.stringify([provider, url, payload])).digest("hex")}.json`);
  if (fs.existsSync(file)) return { ...JSON.parse(fs.readFileSync(file, "utf8")), cached: true };
  for (let attempt = 0; ; attempt += 1) {
    const started = Date.now();
    let status = 0;
    let json = {};
    let failure = "";
    try {
      const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(60_000) });
      status = response.status;
      json = await response.json().catch(() => ({}));
    } catch (error) {
      failure = error.message;
    }
    const milliseconds = Date.now() - started;
    if (status === 200 && Array.isArray(json.answers)) {
      fs.mkdirSync(CACHE, { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ json, milliseconds }));
      return { json, milliseconds, cached: false };
    }
    const retryable = !status || status === 429 || status >= 500;
    if (!retryable || attempt >= 4) {
      const message = typeof json?.error === "string" ? json.error : json?.error?.message || json?.message;
      throw new Error(message || failure || (status === 200 ? "No decisions returned." : `HTTP ${status}`));
    }
    await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
  }
}

async function ask(provider, body, { apiKey, model, threshold = MINIMUM_PROBABILITY } = {}) {
  const free = provider === "umete";
  const settings = PROVIDERS[provider];
  if (!free && !settings) throw new Error(`Unknown provider ${provider}`);
  const url = free ? UMETE_URL : settings.url;
  const headers = { "Content-Type": "application/json" };
  if (free) headers["X-Umete-Client"] = "umete-eval/1";
  else headers.Authorization = `Bearer ${apiKey}`;
  const payload = free ? { ...body, device: evalDeviceID() } : { ...body, model: model || settings.model };
  const { json, milliseconds, cached } = await post(provider, payload, headers, url);
  const mappings = [];
  const decisions = [];
  let refusals = 0;
  for (const answer of json.answers) {
    if (answer?.type === "refusal") refusals += 1;
    if (answer?.type !== "choice" || typeof answer.choice !== "string") continue;
    const probabilities = Object.fromEntries((answer.probabilities || []).map((entry) => [entry.value, entry.probability]));
    // A reply without probabilities is taken at its confidence, or its word.
    const probability = probabilities[answer.choice] ?? (typeof answer.confidence === "number" ? answer.confidence : (answer.probabilities ? 0 : 1));
    const accepted = answer.choice !== NONE && probability >= threshold;
    decisions.push({ field: answer.name, choice: answer.choice, probability, accepted });
    if (accepted) mappings.push({ field: answer.name, key: answer.choice });
  }
  return { mappings, decisions, refusals, milliseconds, cached };
}

module.exports = { buildRequests, ask, MINIMUM_PROBABILITY, PROVIDERS };
