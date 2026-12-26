const test = require("node:test");
const assert = require("node:assert/strict");
const { dateLike, dateOrder, describesWholeDate, formatDateParts, isDateBox, parseDateParts } = require("../Extension/lib/date.js");

const birthday = parseDateParts("1962-04-18");

test("masked day-month-year inputs receive a four-digit year", () => {
  assert.equal(formatDateParts(birthday, "Day / Month / Year", "text"), "18/04/1962");
  assert.equal(formatDateParts(birthday, "dd/mm/yyyy", "text"), "18/04/1962");
});

test("masked month-day-year inputs follow their placeholder order", () => {
  assert.equal(formatDateParts(birthday, "MM/DD/YYYY", "text"), "04/18/1962");
});

test("native date inputs receive ISO dates", () => {
  assert.equal(formatDateParts(birthday, "", "date"), "1962-04-18");
});

test("dates follow the format a field shows, separators and all", () => {
  for (const [hint, expected] of [
    ["YYYY-MM-DD", "1962-04-18"],
    ["Date of birth (MM / DD / YYYY)", "04/18/1962"],
    ["MM DD YYYY", "04 18 1962"],
    ["MMDDYYYY", "04181962"],
    ["mm/dd/yy", "04/18/62"],
    ["TT.MM.JJJJ", "18.04.1962"],
    ["JJ/MM/AAAA", "18/04/1962"],
    ["dd/mm/yyyy o ddmmyy", "18/04/1962"]
  ]) assert.equal(formatDateParts(birthday, hint, "text"), expected, hint);
});

test("a date field with no format uses the order it's given, or day-month-year", () => {
  assert.equal(formatDateParts(birthday, "Date of birth", "text"), "18/04/1962");
  assert.equal(formatDateParts(birthday, "Date of birth", "text", ["month", "day", "year"]), "04/18/1962");
  assert.equal(formatDateParts(birthday, "DD/MM/YYYY", "text", ["month", "day", "year"]), "18/04/1962");
});

test("a whole date's hint is told from one part's", () => {
  for (const hint of ["MM/DD/YYYY", "Birthday, month day year", "TT.MM.JJJJ", "mmddyy"]) assert.equal(describesWholeDate(hint), true, hint);
  for (const hint of ["MM", "Month", "MM/YY", "Expiration date (MM / YYYY)", "Day of birth", "Date of birth", "Hammond day"]) assert.equal(describesWholeDate(hint), false, hint);
});

test("date order comes from the page's region, then the browser's", () => {
  const order = (page, browser) => dateOrder(page, browser).map((part) => part[0]).join("");
  assert.equal(order("en-US", "en-GB"), "mdy");
  assert.equal(order("en_GB", "en-US"), "dmy");
  assert.equal(order("en", "en-US"), "mdy");
  assert.equal(order("en", "en-GB"), "dmy");
  assert.equal(order("", "en-US"), "mdy");
  assert.equal(order("fr", "en-US"), "dmy");
  assert.equal(order("ja", "en-US"), "ymd");
  assert.equal(order("not a language", "en-US"), "mdy");
  assert.equal(order("", ""), "dmy");
});

test("a date goes into a text box the way the box writes dates", () => {
  const day = "2027-02-05";
  assert.equal(dateLike(day, "2026/12/25", ""), "2027/02/05");
  assert.equal(dateLike(day, "2026/1/5", ""), "2027/2/5");
  assert.equal(dateLike(day, "2026年12月25日", ""), "2027年02月05日");
  assert.equal(dateLike(day, "12/25/2026", "", ["day", "month", "year"]), "02/05/2027");
  assert.equal(dateLike(day, "25.12.2026", "", ["month", "day", "year"]), "05.02.2027");
  assert.equal(dateLike(day, "01/02/2027", "", ["day", "month", "year"]), "05/02/2027");
  assert.equal(dateLike(day, "01/02/2027", "", ["month", "day", "year"]), "02/05/2027");
  assert.equal(dateLike(day, "", "MM/DD/YYYY"), "02/05/2027");
  assert.equal(dateLike(day, "", "YYYY-MM-DD"), "2027-02-05");
  assert.equal(dateLike("February 5", "2026/12/25", ""), "");
});

test("only a box that shows a whole date or its format takes one", () => {
  for (const [shown, hint] of [["2026/12/25", ""], ["25.12.2026", ""], ["2026年1月5日", ""], ["", "MM/DD/YYYY"]]) assert.ok(isDateBox(shown, hint), shown || hint);
  for (const [shown, hint] of [["", ""], ["03-1234-5678", ""], ["150-0053", ""], ["12/25", ""], ["Kyoto", "Where to?"], ["090-1234-5678", ""], ["123/45/6789", ""]]) assert.ok(!isDateBox(shown, hint), shown || hint);
});
