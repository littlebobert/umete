const test = require("node:test");
const assert = require("node:assert/strict");
const { boxLengths, callingCodeFromOption, countryCodeDigits, preferredCallingCodeOption, resolveCountryCode, showsCallingCode, valueForField } = require("../Extension/lib/phone.js");

test("country code text fields receive only the saved dialing code", () => {
  const phone = { value: "09012345678", countryCode: "81" };
  assert.equal(countryCodeDigits(phone), "81");
  assert.equal(valueForField(phone, true), "81");
  assert.equal(valueForField(phone, false), "9012345678");
});

test("international phone values can provide a dialing code", () => {
  const phone = { value: "+81 90-1234-5678" };
  assert.equal(valueForField(phone, true), "81");
  assert.equal(valueForField(phone, false), "9012345678");
});

test("a number saved in one piece is split at its calling code", () => {
  // "+818012345678" once read as code 818, which cut the number to 12345678.
  for (const [value, code, number] of [
    ["+818012345678", "81", "8012345678"],
    ["+8108012345678", "81", "8012345678"],
    ["+14155550142", "1", "4155550142"],
    ["+447911123456", "44", "7911123456"],
    ["+35312345678", "353", "12345678"],
    ["+1 (684) 555-0142", "1", "6845550142"],
    ["+999 123456", "999", "123456"]
  ]) {
    assert.equal(valueForField({ value }, true), code, value);
    assert.equal(valueForField({ value }, false), number, value);
  }
});

test("a number keeps or gains its leading 0 where the page shows no country code", () => {
  const without = (saved) => valueForField(saved, false, { codeShown: false });
  for (const [saved, number] of [
    [{ value: "09012345678", countryCode: "81" }, "09012345678"],
    [{ value: "9012345678", countryCode: "81" }, "09012345678"],
    [{ value: "+81 90-1234-5678" }, "09012345678"],
    [{ value: "+81 (0)3-1234-5678" }, "0312345678"],
    [{ value: "+447911123456" }, "07911123456"],
    [{ value: "+82 10-1234-5678" }, "01012345678"],
    // Numbers that never have one.
    [{ value: "+1 415 555 0142" }, "4155550142"],
    [{ value: "4155550142", countryCode: "1" }, "4155550142"],
    [{ value: "+34 612 345 678" }, "612345678"],
    [{ value: "+61 1300 123 456" }, "1300123456"],
    // Not on the list, but saved with it: kept as it was written.
    [{ value: "0612345678", countryCode: "36" }, "0612345678"],
    // No country known: exactly as saved.
    [{ value: "09012345678" }, "09012345678"],
    [{ value: "9012345678" }, "9012345678"]
  ]) assert.equal(without(saved), number, JSON.stringify(saved));
});

test("Italy's 0 stays after the country code", () => {
  for (const codeShown of [true, false]) assert.equal(valueForField({ value: "+39 06 1234 5678" }, false, { codeShown }), "0612345678");
});

test("a country code is seen in the text beside a field", () => {
  for (const text of ["(+81)", "Japan (日本): +81", "＋81", "+ 44"]) assert.equal(showsCallingCode(text), true, text);
  for (const text of ["", "電話番号", "10+ minutes", "03-1234-5678", "A + B"]) assert.equal(showsCallingCode(text), false, text);
});

test("a Japanese mobile number splits 3-4-4", () => {
  assert.deepEqual(boxLengths("09012345678", "81"), [3, 4, 4]);
  assert.deepEqual(boxLengths("09012345678", ""), [3, 4, 4]);
  assert.equal(boxLengths("0312345678", "81"), null);
  assert.equal(boxLengths("07911123456", "44"), null);
});

test("the extension knows the same calling codes as the app", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const swift = fs.readFileSync(path.join(__dirname, "..", "Safari", "Ume", "Shared (App)", "Stores.swift"), "utf8");
  const table = swift.slice(swift.indexOf("regionsByCode: [String: [String]] = ["), swift.indexOf("private static let codeByRegion"));
  const codes = [...table.matchAll(/"(\d{1,3})": \[/g)].map((match) => match[1]);
  assert.ok(codes.length > 200);
  for (const code of codes) {
    assert.equal(countryCodeDigits({ value: `+${code}5550142` }), code);
  }
});

test("country code fields are not filled when no code was saved", () => {
  assert.equal(valueForField({ value: "09012345678" }, true), "");
});

test("calling codes are read from select values or labels", () => {
  assert.equal(callingCodeFromOption("81", "Japan +81"), "81");
  assert.equal(callingCodeFromOption("81|JP", "Japan +81"), "81");
  assert.equal(callingCodeFromOption("1|US", "United States +1"), "1");
  assert.equal(callingCodeFromOption("1 684|AS", "American Samoa +1 684"), "1684");
  // Delta: "Japan (81)", with an ISO code or the calling code as the value.
  assert.equal(callingCodeFromOption("JP", "Japan (81)"), "81");
  assert.equal(callingCodeFromOption("KR", "Korea, Republic of (82)"), "82");
  assert.equal(callingCodeFromOption("", "United States (1)"), "1");
  assert.equal(callingCodeFromOption("Japan (81)", "Japan (81)"), "81");
  assert.equal(callingCodeFromOption("United States (1)", "United States (1), selected"), "1");
  assert.equal(callingCodeFromOption("Holy See (Vatican City) (39)", "Holy See (Vatican City) (39)"), "39");
  assert.equal(callingCodeFromOption("Cocos (Keeling) Islands (61)", "Cocos (Keeling) Islands (61)"), "61");
  assert.equal(callingCodeFromOption("JP", "Japan +81"), "81");
});

test("completed phones take precedence over a code-only learned default", () => {
  const japan = {
    answerType: "phone",
    accessibleName: "Phone number",
    inputType: "text",
    kind: "text",
    value: "09012345678",
    countryCode: "81"
  };
  const learnedDefault = {
    answerType: "phone",
    accessibleName: "Country calling code",
    inputType: "select-one",
    kind: "select",
    value: "United States +1",
    countryCode: "1"
  };
  const resolution = resolveCountryCode([japan, learnedDefault], {
    accessibleName: "Phone number",
    form: "Traveler 1: Justin Garcia",
    inputType: "tel",
    kind: "text",
    name: "rtiTraveler.travelers[0].extraDetails.phone.number"
  });
  assert.equal(resolution.saved, japan);
  assert.equal(resolution.result, "preferred completed phone");
  assert.deepEqual(resolution.codes, ["81", "1"]);
});

test("genuinely ambiguous completed phones do not choose a country code", () => {
  const first = {
    answerType: "phone",
    accessibleName: "Phone number",
    inputType: "text",
    kind: "text",
    value: "09012345678",
    countryCode: "81"
  };
  const second = { ...first, value: "4155550100", countryCode: "1" };
  const resolution = resolveCountryCode([first, second], {
    accessibleName: "Phone number",
    inputType: "tel",
    kind: "text"
  });
  assert.equal(resolution.saved, null);
  assert.equal(resolution.result, "conflicting saved country codes");
});

test("related phone context disambiguates two completed phone numbers", () => {
  const personal = {
    answerType: "phone",
    accessibleName: "Personal phone",
    group: "Traveler",
    inputType: "text",
    kind: "text",
    value: "09012345678",
    countryCode: "81"
  };
  const emergency = {
    ...personal,
    accessibleName: "Emergency contact phone",
    group: "Emergency contact",
    value: "4155550100",
    countryCode: "1"
  };
  const resolution = resolveCountryCode([personal, emergency], {
    accessibleName: "Phone number",
    form: "Traveler 1: Justin Garcia",
    group: "Traveler",
    inputType: "tel",
    kind: "text",
    name: "rtiTraveler.travelers[0].extraDetails.phone.number"
  });
  assert.equal(resolution.saved, personal);
  assert.equal(resolution.result, "matched related phone field");
});

test("a shared calling code picks a likely country, not the first one listed", () => {
  const pick = (texts, code, hints) => {
    const options = texts.map((text) => (typeof text === "string" ? { text, value: "" } : text));
    return preferredCallingCodeOption(options, code, hints)?.text;
  };
  const named = ["American Samoa +1", "Canada +1", "Puerto Rico +1", "United States +1", "U.S. Virgin Islands +1"];
  assert.equal(pick(named, "1"), "United States +1");
  assert.equal(pick(named, "1", { countries: ["CA"] }), "Canada +1");
  assert.equal(pick(named, "1", { countries: ["JP"] }), "United States +1");
  // Addresses in two of the countries don't say which.
  assert.equal(pick(named, "1", { countries: ["CA", "US"] }), "United States +1");
  assert.equal(pick(named, "1", { language: "en-CA" }), "Canada +1");
  assert.equal(pick(named, "1", { language: "ja-JP" }), "United States +1");
  assert.equal(pick(named, "1", { countries: ["US"], language: "en-CA" }), "United States +1");
  for (const us of ["US +1", "+1 US", "United States (+1)", "+1 (United States)", "United States (US) +1", "USA +1", "United States of America (1)", "United States/Canada +1", "アメリカ合衆国 +1", "アメリカ +1"]) {
    assert.equal(pick(["AS +1", "Virgin Islands (US) +1", us], "1"), us);
  }
  // Only the values say which country.
  assert.equal(pick([{ text: "+1", value: "1|AS" }, { text: "+1 ", value: "1|US" }], "1"), "+1 ");
  assert.equal(pick(["Guernsey +44", "Isle of Man +44", "United Kingdom +44"], "44"), "United Kingdom +44");
  assert.equal(pick(["Kazakhstan +7", "Russia +7"], "7"), "Russia +7");
  // Names it can't read keep the first option, and no options stay none.
  assert.equal(pick(["Aaa +1", "Bbb +1"], "1"), "Aaa +1");
  assert.equal(pick([], "1"), undefined);
});

test("a country the site already chose stays", () => {
  const options = [{ text: "American Samoa +1" }, { text: "Canada +1" }, { text: "United States +1" }];
  assert.equal(preferredCallingCodeOption(options, "1", { chosen: options[1], countries: ["US"] }), options[1]);
  assert.equal(preferredCallingCodeOption(options, "1", { chosen: { text: "Japan +81" } }), options[2]);
});
