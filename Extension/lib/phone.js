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

  // Every calling code in use, the same ones as the app's CallingCodes.
  const CALLING_CODES = new Set((
    "1 7 20 27 30 31 32 33 34 36 39 40 41 43 44 45 46 47 48 49 51 52 53 54 55 56 57 58 60 61 62 63 64 65 66 "
    + "81 82 84 86 90 91 92 93 94 95 98 211 212 213 216 218 220 221 222 223 224 225 226 227 228 229 230 231 "
    + "232 233 234 235 236 237 238 239 240 241 242 243 244 245 246 247 248 249 250 251 252 253 254 255 256 "
    + "257 258 260 261 262 263 264 265 266 267 268 269 290 291 297 298 299 350 351 352 353 354 355 356 357 "
    + "358 359 370 371 372 373 374 375 376 377 378 380 381 382 383 385 386 387 389 420 421 423 500 501 502 "
    + "503 504 505 506 507 508 509 590 591 592 593 594 595 596 597 598 599 670 672 673 674 675 676 677 678 "
    + "679 680 681 682 683 685 686 687 688 689 690 691 692 850 852 853 855 856 880 886 960 961 962 963 964 "
    + "965 966 967 968 970 971 972 973 974 975 976 977 992 993 994 995 996 998"
  ).split(" "));

  // The code of a number saved with it, like 81 in "+81 90-1234-5678". A
  // number saved in one piece ("+819012345678") doesn't show where its code
  // ends, but no calling code is the start of another, so the first known
  // one is it.
  function countryCodeDigits(saved) {
    const stored = digitsOnly(saved?.countryCode);
    if (stored) return stored;
    const value = String(saved?.value ?? "").trim();
    if (!value.startsWith("+")) return "";
    const leading = value.slice(1).match(/^\d*/)[0];
    for (let length = 1; length <= Math.min(3, leading.length); length += 1) {
      if (CALLING_CODES.has(leading.slice(0, length))) return leading.slice(0, length);
    }
    return leading.slice(0, 3);
  }

  // Countries where a number written without its country code starts with a 0,
  // on mobiles and landlines alike: +81 90-1234-5678 is 090-1234-5678 in Japan.
  // A country that only sometimes does this is left out, since its numbers
  // can't be told apart; a 0 the person saved is kept there all the same.
  const LEADING_ZERO = new Set((
    "20 27 31 32 33 41 43 44 46 49 60 61 62 63 64 66 81 82 84 90 92 94 212 234 254 353 358 359 380 381 385 386 421 "
    + "886 971 972"
  ).split(" "));
  // Italy's and Ivory Coast's 0 is part of the number, and stays after the code.
  const ZERO_AFTER_CODE = new Set(["39", "225"]);

  function localNumberDigits(saved, code) {
    let digits = digitsOnly(saved?.value);
    if (code && digits.startsWith(code)) digits = digits.slice(code.length);
    else if (!code && digits.length > 10 && digits.startsWith("1")) digits = digits.slice(1);
    if (code && code !== "1" && !ZERO_AFTER_CODE.has(code) && digits.startsWith("0")) digits = digits.slice(1);
    return digits;
  }

  // The number as written within its country, for a page that shows no country
  // code: with its leading 0, whether or not it was saved with one.
  function nationalNumberDigits(saved, code) {
    const local = localNumberDigits(saved, code);
    if (!code || code === "1" || !local || local.startsWith("0")) return local;
    let digits = digitsOnly(saved?.value);
    if (digits.startsWith(code)) digits = digits.slice(code.length);
    if (digits.startsWith("0")) return digits;
    // Short numbers, and Australia's 1300 and 1800 ones, have no 0.
    const written = LEADING_ZERO.has(code) && local.length >= 9 && !(code === "61" && local.startsWith("1"));
    return written ? `0${local}` : local;
  }

  // codeShown: whether the page shows a country code beside the field, as in
  // "(+81) [        ]", where the number goes without its leading 0.
  function valueForField(saved, callingCodeField, { codeShown = true } = {}) {
    const code = countryCodeDigits(saved);
    if (callingCodeField) return code;
    return codeShown ? localNumberDigits(saved, code) : nationalNumberDigits(saved, code);
  }

  // Whether text beside a phone field shows a country code: "(+81)", "Japan: +81".
  function showsCallingCode(text) {
    return /[+＋]\s?\d{1,3}/.test(String(text || ""));
  }

  // How many digits go into each of three boxes for a Japanese mobile number:
  // 090 | 1234 | 5678. Their maxlengths alone can't say, since many forms allow
  // 5 digits in the first box, for area codes. Null for any other number.
  function boxLengths(digits, code) {
    return (code === "81" || !code) && /^0[5-9]0\d{8}$/.test(digits) ? [3, 4, 4] : null;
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

  return { boxLengths, callingCodeFromOption, countryCodeDigits, digitsOnly, localNumberDigits, preferredCallingCodeOption, resolveCountryCode, showsCallingCode, valueForField };
});
