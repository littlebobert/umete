// Pages that need their own scripts running, filled with answers typed in
// Settings (a phone with its country code, a date of birth, a gender, a passport), and
// checked field by field. Unlike run.js, which scores the Chromium corpus with
// page scripts off, these pages imitate one site's widgets closely.
//
// Usage: node scenarios.js [--only delta|american-booking|american|american-passport|priceline|gender-buttons|dates|country-codes|country-codes-canada|phone-log|phone-zero-…]

const path = require("node:path");
const { webkit } = require("playwright");
const { injectUmete } = require("./inject.js");

// Typed answers as Stores.add saves them; the values are fictional.
function typed(label, value, answerType) {
  return {
    answerID: label, userLabel: label, accessibleName: label, label,
    kind: "text", inputType: "text", value,
    ...(answerType ? { answerType } : {})
  };
}

// A number saved with its country code, on pages that show one and pages that don't.
const PHONE_ZERO = [
  ["plain", {"#phone": "09012345678"}],
  ["full", {"#phone": "09012345678"}],
  ["trip", {"#phone": "9012345678"}],
  ["flat", {"#code option:checked": "81", "#phone": "9012345678", "#confirm": "9012345678"}],
  ["kuni", {"#phone": "9012345678"}],
  ["prefix", {"#phone": "9012345678"}],
  ["flag", {"#phone": "9012345678"}],
  ["hint", {"#phone": "9012345678"}],
  ["boxes", {"#a": "090", "#b": "1234", "#c": "5678"}],
  ["wide", {"#a": "090", "#b": "1234", "#c": "5678"}],
  ["twice", {"#phone": "09012345678", "#confirm": "09012345678"}],
  ["ten", {"#phone": "9012345678"}],
  ["far", {"#phone": "09012345678", "#company": ""}]
].flatMap(([layout, expect]) => [
  ["", { value: "+81 9012345678" }], ["-saved-with-0", { value: "090-1234-5678", countryCode: "81" }]
].map(([suffix, saved]) => ({
  name: `phone-zero-${layout}${suffix}`,
  page: `scenarios/phone-zero.html?${layout}`,
  answers: [{ ...typed("Phone number", saved.value, "phone"), ...saved }],
  expect
})));

const PERSON = [
  typed("First name", "Kenji"),
  typed("Last name", "Mori"),
  typed("Phone number", "+81 9012345678", "phone"),
  typed("Date of birth", "1984-07-09", "date"),
  typed("Gender", "Female", "gender"),
  typed("Email address", "kenji.mori@example.com")
];

// A passport as Stores.addPassport saves it: one answer whose parts fill their
// own fields. Dates are yyyy-mm-dd, like a typed date's.
const PASSPORT = {
  answerID: "Passport", answerType: "passport", userLabel: "Passport", accessibleName: "Passport", label: "Passport",
  kind: "aggregate", inputType: "",
  value: {
    version: 1, number: "TK1234567",
    issuingCountryCode: "JP", issuingCountryName: "Japan",
    nationalityCode: "JP", nationalityName: "Japan",
    issueDate: "2021-03-15", expirationDate: "2031-03-15"
  }
};

// A home address as Stores.addAddress saves it.
const ADDRESS = {
  answerID: "Home", answerType: "address", userLabel: "Home", accessibleName: "Address", label: "Address",
  kind: "aggregate", inputType: "",
  value: {
    version: 1, addressLine1: "12 Bay St", addressLine2: "", locality: "Tampa",
    administrativeArea: "FL", postalCode: "33602", countryCode: "US", countryName: "United States"
  }
};

// A dropdown button shows its choice in its own text; inputs hold a value.
// A component's own control sits in its shadow root (American's <adc-select>).
function shown(selector) {
  let element = document.querySelector(selector);
  if (!element) return null;
  element = element.shadowRoot?.querySelector("select, input, button") || element;
  // Options can share a value, so these are told apart by their text.
  if (element.matches("option") && element.parentElement.querySelectorAll(`option[value="${element.value}"]`).length > 1) return element.textContent.trim();
  if (element.matches("button")) return element.querySelector(".dropdown__placeholder--text")?.textContent.trim() ?? element.textContent.trim();
  return element.value;
}

const SCENARIOS = [
  {
    name: "delta",
    page: "scenarios/delta-passenger.html",
    answers: PERSON,
    expect: {
      "#firstName_0_0": "Kenji",
      "#middleName_0_0": "",
      "#lastName_0_0": "Mori",
      "#suffix_0": "--",
      "#frequentFlyerProgram_0": "Delta Air Lines/SkyMiles",
      "#dobmonth_0": "Jul",
      "#dobday_0": "9",
      "#dobyear_0": "1984",
      "#gender_0": "Female (F)",
      "#contact_info_country": "Japan (81)",
      "#phone-number_0": "9012345678",
      "#email_0": "kenji.mori@example.com"
    },
    // Remember my answers afterwards keeps the phone's country code.
    rememberedPhoneCode: "81"
  },
  {
    // American's booking form: Gender's options appear only once it's opened,
    // so Fill opens it, picks Female, and closes it. Title and Loyalty program
    // have no saved answer and stay closed and unchosen.
    name: "american-booking",
    page: "scenarios/aa-booking.html",
    answers: PERSON,
    expect: {
      "#gender": "Female",
      "#title": "Choose a title",
      "#firstName": "Kenji",
      "#middleName": "",
      "#lastName": "Mori",
      "#program": "Select a program"
    },
    noOpenLists: true
  },
  {
    // The date of birth fills its dropdowns, and never the passport's
    // expiration date, though both are named only "month", "day", and "year".
    name: "american",
    page: "scenarios/aa-passport.html",
    answers: PERSON,
    expect: {
      "#firstName": "Kenji",
      "#lastName": "Mori",
      "#dob-month": "07",
      "#dob-day": "09",
      "#dob-year": "1984",
      "#passportNumber": "",
      "#exp-month": "",
      "#exp-day": "",
      "#exp-year": "",
      "#nationality": ""
    }
  },
  {
    // With a saved passport, its number, expiration date, and nationality fill
    // those fields, and the date of birth still goes only to its own.
    name: "american-passport",
    page: "scenarios/aa-passport.html",
    answers: [...PERSON, PASSPORT],
    expect: {
      "#firstName": "Kenji",
      "#lastName": "Mori",
      "#dob-month": "07",
      "#dob-day": "09",
      "#dob-year": "1984",
      "#passportNumber": "TK1234567",
      "#confirmPassportNumber": "TK1234567",
      "#exp-month": "03",
      "#exp-day": "15",
      "#exp-year": "2031",
      "#nationality": "JP"
    },
    // Remember my answers on the filled page gives back one passport: a new
    // one without a saved passport, the same one updated with it.
    rememberedPassport: { number: "TK1234567", expirationDate: "2031-03-15", nationalityCode: "JP" }
  },
  {
    // Gender is two toggle buttons, and the billing address sits in the card
    // section: its fields fill while every card detail stays empty. Filling
    // again must not turn the chosen button off, nor may anything submit.
    name: "priceline",
    page: "scenarios/priceline-checkout.html",
    answers: [...PERSON, ADDRESS],
    fills: 2,
    expect: {
      "#firstName": "Kenji",
      "#middleName": "",
      "#lastName": "Mori",
      "#suffix": "Suffix",
      "#dob": "07/09/1984",
      "#gender [aria-pressed='true']": "Female",
      "#cardName": "",
      "#cardNumber": "",
      "#cardMonth": "",
      "#cardYear": "",
      "#cardCode": "",
      "#cardStreet": "12 Bay St",
      "#cardCity": "Tampa",
      "#cardPostalCode": "33602"
    },
    expectText: { "#submitted": "no" }
  },
  {
    // Every way of asking gets one click, and weekday toggles, a shop's
    // buttons, voice choices, and buttons that would submit get none.
    name: "gender-buttons",
    page: "scenarios/gender-buttons.html",
    answers: PERSON,
    expect: { "#firstName": "Kenji" },
    expectText: { "#clicks": "plain:Female letters:F japanese:女性" }
  },
  {
    // One box gets the whole date, in the format it shows or else its page's
    // order; three boxes get a part each.
    name: "dates",
    page: "scenarios/dates.html",
    answers: PERSON,
    expect: {
      "#placeholder": "07/09/1984",
      "#label": "09/07/1984",
      "#iso": "1984-07-09",
      "#none": "07/09/1984",
      "#british": "09/07/1984",
      "#native": "1984-07-09",
      "#m": "7",
      "#d": "9",
      "#y": "1984"
    }
  },
  {
    // Many countries share +1. The saved address says which one, and a country
    // the site already chose stays.
    name: "country-codes",
    page: "scenarios/country-codes.html",
    answers: [typed("Phone number", "+1 8135550100", "phone"), ADDRESS],
    expect: {
      "#isoCode option:checked": "US",
      "#sameCode option:checked": "United States (+1)",
      "#chosenCode option:checked": "CA",
      "#firstCode option:checked": "US"
    }
  },
  {
    // With debug logging on, Fill notes each phone field's shape before and
    // after (digits as #, never the number), and again a little later: this
    // page reformats the number, then swaps the field for one holding another.
    name: "phone-log",
    page: "scenarios/phone-log.html",
    answers: [typed("Phone number", "+81 9012345678", "phone")],
    expect: { "#phone": "1234-5678" },
    phoneLog: {
      afterFill: [{ field: "phoneNumber", before: "", wrote: "###########", after: "+## ##-####-####", afterDigits: "ends with it", savedWithCode: true, codeBesideField: false, applied: false, skipped: false, stillInPage: true }],
      later: [{ field: "phoneNumber", stillInPage: false, replacedByNewField: true, now: "####-####", nowDigits: "different" }]
    }
  },
  {
    name: "phone-zero-us",
    page: "scenarios/phone-zero.html?plain",
    answers: [typed("Phone number", "+1 4155550142", "phone")],
    expect: { "#phone": "4155550142" }
  },
  ...PHONE_ZERO,
  {
    name: "country-codes-canada",
    page: "scenarios/country-codes.html",
    answers: [typed("Phone number", "+1 4165550100", "phone"), { ...ADDRESS, value: { ...ADDRESS.value, countryCode: "CA", countryName: "Canada" } }],
    expect: {
      "#isoCode option:checked": "CA",
      "#sameCode option:checked": "Canada (+1)",
      "#firstCode option:checked": "CA"
    }
  }
];

async function run(browser, scenario) {
  const context = await browser.newContext();
  await context.route(/^(?!file:)/, (route) => route.abort());
  const page = await context.newPage();
  await page.goto(`file://${path.join(__dirname, scenario.page)}`);
  await injectUmete(page);
  let result;
  for (let fill = 0; fill < (scenario.fills || 1); fill += 1) {
    result = await page.evaluate(([answers, diagnostics]) => globalThis.__umeEvalSend({ type: "UME_FILL", answers, diagnostics }), [scenario.answers, Boolean(scenario.phoneLog)]);
  }
  const failures = [];
  if (scenario.phoneLog) {
    await page.waitForTimeout(300);
    const later = (await page.evaluate(() => globalThis.__umeEvalSend({ type: "UME_PHONE_FIELDS" })))?.fields;
    for (const [name, actual] of [["afterFill", result?.phoneDiagnostics], ["later", later]]) {
      const wanted = scenario.phoneLog[name];
      if (JSON.stringify(actual) !== JSON.stringify(wanted)) failures.push({ selector: `phone log (${name})`, wanted, actual: actual ?? null });
    }
  }
  for (const [selector, wanted] of Object.entries(scenario.expectText || {})) {
    const actual = await page.evaluate((target) => document.querySelector(target)?.textContent ?? null, selector);
    if (actual !== wanted) failures.push({ selector, wanted, actual });
  }
  for (const [selector, wanted] of Object.entries(scenario.expect)) {
    const actual = await page.evaluate(shown, selector);
    if (actual !== wanted) failures.push({ selector, wanted, actual });
  }
  if (scenario.rememberedPhoneCode) {
    const { answers = [] } = await page.evaluate(() => globalThis.__umeEvalSend({ type: "UME_COLLECT" })) || {};
    const phone = answers.find((answer) => answer.answerType === "phone");
    if (phone?.countryCode !== scenario.rememberedPhoneCode) {
      failures.push({ selector: "remembered phone country code", wanted: scenario.rememberedPhoneCode, actual: phone?.countryCode ?? null });
    }
  }
  if (scenario.noOpenLists) {
    const open = await page.evaluate(() => document.querySelectorAll("[role='listbox']").length);
    if (open) failures.push({ selector: "lists left open", wanted: 0, actual: open });
  }
  if (scenario.rememberedPassport) {
    const { answers: collected = [] } = await page.evaluate(() => globalThis.__umeEvalSend({ type: "UME_COLLECT" })) || {};
    for (const [existing, name] of [[PERSON, "new"], [[...PERSON, PASSPORT], "updated"]]) {
      const { answers } = await page.evaluate(([saved, incoming]) => globalThis.UmeMatcher.rememberAnswers(saved, incoming), [existing, collected]);
      const passports = answers.filter((answer) => answer.answerType === "passport");
      const value = passports[0]?.value || {};
      const wrong = Object.entries(scenario.rememberedPassport).filter(([key, wanted]) => value[key] !== wanted);
      if (passports.length !== 1 || wrong.length || (name === "updated" && passports[0].answerID !== PASSPORT.answerID)) {
        failures.push({ selector: `remembered passport (${name})`, wanted: scenario.rememberedPassport, actual: passports.map((answer) => ({ answerID: answer.answerID, ...answer.value })) });
      }
    }
  }
  await context.close();
  return { result, failures };
}

async function main() {
  const onlyIndex = process.argv.indexOf("--only");
  const only = onlyIndex >= 0 ? process.argv[onlyIndex + 1] : null;
  const browser = await webkit.launch();
  let failed = 0;
  try {
    for (const scenario of SCENARIOS.filter((candidate) => !only || candidate.name === only)) {
      const { result, failures } = await run(browser, scenario);
      const checks = Object.keys(scenario.expect).length + Object.keys(scenario.expectText || {}).length + (scenario.rememberedPhoneCode ? 1 : 0) + (scenario.rememberedPassport ? 2 : 0) + (scenario.noOpenLists ? 1 : 0) + (scenario.phoneLog ? 2 : 0);
      console.log(`${failures.length ? "FAIL" : "ok  "} ${scenario.name}: ${checks - failures.length}/${checks} fields right (filled ${result?.filled}, eligible ${result?.eligibleFieldCount})`);
      for (const failure of failures) console.log(`     ${failure.selector}: wanted ${JSON.stringify(failure.wanted)}, got ${JSON.stringify(failure.actual)}`);
      failed += failures.length ? 1 : 0;
    }
  } finally {
    await browser.close();
  }
  process.exitCode = failed ? 1 : 0;
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
