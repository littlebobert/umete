(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.UmeDate = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function parseDateParts(raw) {
    const text = String(raw ?? "").trim();
    if (!text) return null;
    let match = text.match(/^(\d{4})\D+(\d{1,2})\D+(\d{1,2})$/);
    if (match) return { year: match[1], month: String(Number(match[2])), day: String(Number(match[3])) };
    match = text.match(/^(\d{1,2})\D+(\d{1,2})\D+(\d{4})$/);
    if (match) return { year: match[3], month: String(Number(match[1])), day: String(Number(match[2])) };
    const timestamp = Date.parse(text);
    if (Number.isNaN(timestamp)) return null;
    const date = new Date(timestamp);
    return { year: String(date.getFullYear()), month: String(date.getMonth() + 1), day: String(date.getDate()) };
  }

  // A format shown to the person, such as "MM/DD/YYYY", "YYYY-MM-DD", "MMDDYY",
  // "JJ/MM/AAAA" (French), or "TT.MM.JJJJ" (German).
  const FORMAT_LETTERS = { yyyy: "year", jjjj: "year", aaaa: "year", yy: "year", mm: "month", dd: "day", tt: "day", jj: "day" };
  const LETTERS = Object.keys(FORMAT_LETTERS).join("|");
  const FORMAT_RE = new RegExp(`(?:^|[^a-z])(${LETTERS})(\\s*[./-]?\\s*)(${LETTERS})(\\s*[./-]?\\s*)(${LETTERS})(?![a-z])`, "i");

  function shownFormat(hint) {
    const match = String(hint || "").match(FORMAT_RE);
    if (!match) return null;
    const letters = [match[1], match[3], match[5]].map((item) => item.toLowerCase());
    const order = letters.map((item) => FORMAT_LETTERS[item]);
    if (new Set(order).size !== 3) return null;
    // "MM DD YYYY" is spaced out; "MM / DD / YYYY" only pads its slashes.
    const separators = [match[2], match[4]].map((item) => item.trim() || (item ? " " : ""));
    return { order, separators, shortYear: letters.includes("yy") };
  }

  // Whether text describes a whole date rather than one part of it: a format,
  // or the words day, month, and year together.
  function describesWholeDate(hint) {
    return Boolean(shownFormat(hint))
      || [/\b(?:dd|day)\b/i, /\b(?:mm|month)\b/i, /\b(?:yyyy|yy|year)\b/i].every((part) => part.test(String(hint || "")));
  }

  // The order a page's readers write dates in. The page's language decides when
  // it names a region ("en-GB") or isn't the browser's own; a page that says only
  // "en", or nothing, goes by the browser's region.
  function dateOrder(pageLanguage, browserLanguage) {
    const page = String(pageLanguage || "").trim().replace(/_/g, "-");
    const browser = String(browserLanguage || "").trim();
    const base = (language) => language.split("-")[0].toLowerCase();
    const usePage = page && (page.includes("-") || base(page) !== base(browser));
    for (const language of usePage ? [page, browser] : [browser, page]) {
      if (!language) continue;
      try {
        const order = new Intl.DateTimeFormat(language, { year: "numeric", month: "2-digit", day: "2-digit" })
          .formatToParts(new Date(2000, 0, 2)).map((part) => part.type).filter((type) => ["year", "month", "day"].includes(type));
        if (order.length === 3) return order;
      } catch (_error) {
        // Not a language tag; try the next.
      }
    }
    return DEFAULT_ORDER;
  }

  const DEFAULT_ORDER = ["day", "month", "year"];

  // `fallbackOrder` is for a field that doesn't show which order it wants.
  function formatDateParts(parts, hint, inputType = "text", fallbackOrder = DEFAULT_ORDER) {
    if (!parts) return "";
    const day = parts.day.padStart(2, "0");
    const month = parts.month.padStart(2, "0");
    const year = parts.year.padStart(4, "0");
    if (inputType === "date") return `${year}-${month}-${day}`;

    const values = { day, month, year };
    const format = shownFormat(hint);
    if (format) {
      if (format.shortYear) values.year = year.slice(-2);
      const [first, second, third] = format.order.map((part) => values[part]);
      return `${first}${format.separators[0]}${second}${format.separators[1]}${third}`;
    }
    const normalized = String(hint || "").toLowerCase();
    const positions = {
      day: normalized.search(/(?:\bdd\b|\bday\b)/),
      month: normalized.search(/(?:\bmm\b|\bmonth\b)/),
      year: normalized.search(/(?:\byyyy\b|\byear\b)/)
    };
    const ordered = Object.entries(positions).filter(([, position]) => position >= 0).sort((left, right) => left[1] - right[1]).map(([part]) => part);
    return (ordered.length === 3 ? ordered : fallbackOrder).map((part) => values[part]).join("/");
  }

  const SHOWN = /^\s*(\d{1,4})(\s*[./年-]\s*)(\d{1,2})(\s*[./月-]\s*)(\d{1,4})(\s*日?)\s*$/;

  /** Whether a text box takes a whole date, from what it holds and the format it shows. */
  function isDateBox(shown, hint) {
    const match = String(shown || "").match(SHOWN);
    if (match) return (match[1].length === 4) !== (match[5].length === 4) && match[1].length !== 3 && match[5].length !== 3;
    return Boolean(shownFormat(hint));
  }

  /** 2027-02-05 the way a text box writes dates, going by the one it holds or its format. */
  function dateLike(iso, shown, hint, fallbackOrder = DEFAULT_ORDER) {
    const [, year, month, day] = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/) || [];
    if (!year) return "";
    const match = String(shown || "").match(SHOWN);
    if (!match) return formatDateParts({ year, month, day }, hint, "text", fallbackOrder);
    const [, first, one, second, two, third, end] = match;
    let order = fallbackOrder;
    if (first.length === 4) order = ["year", "month", "day"];
    else if (Number(first) > 12) order = ["day", "month", "year"];
    else if (Number(second) > 12) order = ["month", "day", "year"];
    else if (order[0] === "year") order = ["month", "day", "year"];
    // 2026/1/5 rather than 2026/01/05.
    const short = [first, second, third].some((part) => part.length === 1);
    const values = { year, month: short ? String(Number(month)) : month, day: short ? String(Number(day)) : day };
    return `${values[order[0]]}${one}${values[order[1]]}${two}${values[order[2]]}${end}`;
  }

  return { dateLike, dateOrder, describesWholeDate, formatDateParts, isDateBox, parseDateParts };
});
