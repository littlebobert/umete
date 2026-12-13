(function (root, factory) {
  const matcher = typeof module === "object" && module.exports ? require("./matcher.js") : root.UmeMatcher;
  const api = factory(matcher);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.UmePhone = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (UmeMatcher) {
  "use strict";

  function digitsOnly(value) {
    return String(value || "").replace(/\D/g, "");
  }

  function countryCodeDigits(saved) {
    const stored = digitsOnly(saved?.countryCode);
    if (stored) return stored;
    const value = String(saved?.value ?? "").trim();
    if (!value.startsWith("+")) return "";
    const match = value.match(/^\+(\d{1,3})/);
    return match ? match[1] : "";
  }

  function localNumberDigits(saved, code) {
    let digits = digitsOnly(saved?.value);
    if (code && digits.startsWith(code)) digits = digits.slice(code.length);
    else if (!code && digits.length > 10 && digits.startsWith("1")) digits = digits.slice(1);
    if (code && code !== "1" && digits.startsWith("0")) digits = digits.slice(1);
    return digits;
  }

  function valueForField(saved, callingCodeField) {
    const code = countryCodeDigits(saved);
    if (callingCodeField) return code;
    return localNumberDigits(saved, code || (String(saved?.value ?? "").trim().startsWith("+") ? countryCodeDigits(saved) : ""));
  }

  function callingCodeFromOption(value, label) {
    const codePart = String(value || "").split("|", 1)[0].trim();
    if (/^\+?\d(?:[\s-]?\d){0,4}$/.test(codePart)) return digitsOnly(codePart);
    const text = String(label || "");
    // A code in parentheses after the country, without a plus: "Japan (81)".
    // Delta repeats the text as the value, which stays clean when the shown
    // text gains a hidden ", selected".
    const inParentheses = (candidate) => String(candidate || "").trim().match(/\p{L}.*\((\d{1,4})\)$/u);
    const match = text.match(/\+(\d(?:[\s-]?\d){0,4})(?:\D|$)/)
      || inParentheses(value)
      || inParentheses(text);
    return match ? digitsOnly(match[1]) : "";
  }

  // The country a shared calling code is taken to mean when nothing says which,
  // like the first region listed for it in the app's CallingCodes.
  const MAIN_REGIONS = {
    1: "US", 7: "RU", 34: "ES", 39: "IT", 44: "GB", 47: "NO", 61: "AU", 64: "NZ",
    212: "MA", 246: "IO", 262: "RE", 290: "SH", 358: "FI", 590: "GP", 599: "CW"
  };

  // Which of several options with the same calling code to pick: "+1" is the
  // United States, Canada, American Samoa, and more. The one the site already
  // chose stays. Then the country of a saved address, the browser's region, and
  // the code's main country decide, in that order.
  function preferredCallingCodeOption(options, code, { chosen = null, countries = [], language = "" } = {}) {
    if (options.length < 2) return options[0] || null;
    if (chosen && options.includes(chosen)) return chosen;
    const regions = options.map((option) => UmeMatcher.callingCodeOptionRegions(option));
    const withRegion = (region) => options.find((_option, index) => region && regions[index].includes(region));
    const addressed = [...new Set(countries.map(withRegion).filter(Boolean))];
    const browserRegion = String(language).match(/[-_]([A-Za-z]{2})(?:[-_]|$)/)?.[1].toUpperCase();
    return (addressed.length === 1 ? addressed[0] : null)
      || withRegion(browserRegion)
      || withRegion(MAIN_REGIONS[code])
      || options[0];
  }

  function resolveCountryCode(savedEntries, relatedPhoneField) {
    const phones = (savedEntries || []).filter((saved) => UmeMatcher.answerType(saved) === "phone" && countryCodeDigits(saved));
    const codes = [...new Set(phones.map(countryCodeDigits))];
    const completed = phones.filter((saved) => localNumberDigits(saved, countryCodeDigits(saved)));
    const completedCodes = [...new Set(completed.map(countryCodeDigits))];

    if (completedCodes.length === 1) {
      return { codes, saved: completed[0], result: codes.length === 1 ? "single saved country code" : "preferred completed phone" };
    }
    if (relatedPhoneField && completed.length > 1) {
      const contextual = UmeMatcher.bestMatch(completed, relatedPhoneField);
      if (contextual) return { codes, saved: contextual, result: "matched related phone field" };
    }
    if (codes.length === 1) return { codes, saved: phones[0], result: "single saved country code" };
    return { codes, saved: null, result: codes.length ? "conflicting saved country codes" : "no saved phone country code" };
  }

  return { callingCodeFromOption, countryCodeDigits, digitsOnly, localNumberDigits, preferredCallingCodeOption, resolveCountryCode, valueForField };
});
