const test = require("node:test");
const assert = require("node:assert/strict");
const { MAX_PRESSES, decide, fromGoal, isFinal, namedBox, opened, typing, needsWords, ownWords, pageLanguage } = require("../Extension/lib/drive.js");

const act = (control, { step = {}, page, soFar } = {}) => decide(step, control, page, soFar).act;

test("plain links and buttons are pressed", () => {
  for (const label of ["チャットで問い合わせる", "サポート", "次へ", "ログイン", "Contact us", "Help", "문의하기", "다음"]) {
    assert.equal(act({ kind: "link", label }), "press", label);
    assert.equal(act({ kind: "button", label }), "press", label);
  }
});

test("anything final waits for an OK, whatever the model says", () => {
  for (const label of ["送信", "注文を確定する", "同意して進む", "解約する", "解約の手続き", "会員登録", "お申し込み", "削除", "ﾛｸﾞｱｳﾄ",
    "Place order", "Buy now", "Pay ¥1,000", "I agree", "Cancel my plan", "Sign up", "Delete", "Log out", "SUBMIT",
    "결제하기", "동의합니다", "해지 신청", "보내기", "Jetzt kaufen", "Kündigen", "提交", "確認する"]) {
    assert.ok(isFinal(label), label);
    assert.equal(act({ kind: "button", label }, { step: { careful: false } }), "ask", label);
  }
  assert.equal(act({ kind: "button", label: "進む" }, { step: { careful: true } }), "ask");
  assert.equal(act({ kind: "button", label: "" }), "ask");
});

test("passwords, codes and cards are theirs, even where filling is allowed", () => {
  const soFar = { fill: "yes" };
  assert.equal(act({ kind: "password", label: "パスワード", filled: false }, { soFar }), "yours");
  assert.equal(act({ kind: "text", label: "認証コード", filled: false }, { soFar }), "yours");
  assert.equal(act({ kind: "tel", label: "Verification code", filled: false }, { soFar }), "yours");
  assert.equal(act({ kind: "text", label: "Card number", secret: true, filled: false }, { soFar }), "yours");
  assert.equal(act({ kind: "password", label: "パスワード", filled: true }), "skip");
});

test("their saved details need an OK once per site", () => {
  const name = { kind: "text", label: "お名前", filled: false };
  assert.equal(act(name), "ask-fill");
  assert.equal(act(name, { soFar: { fill: "yes" } }), "fill");
  assert.equal(act(name, { soFar: { fill: "no" } }), "yours");
  assert.equal(act({ ...name, filled: true }), "skip");
  assert.equal(act({ kind: "text box", label: "メッセージを入力", filled: false }, { soFar: { fill: "yes" } }), "yours");
});

test("signing in is theirs", () => {
  const id = { kind: "text", label: "ミドリID", filled: false };
  assert.equal(act(id, { page: { signIn: true }, soFar: { fill: "yes" } }), "yours");
  assert.equal(act({ ...id, filled: true }, { page: { signIn: true } }), "skip");
});

test("a form with their details is never sent without an OK, but a sign-in goes on", () => {
  const next = { kind: "button", label: "次へ", sends: true };
  assert.equal(act(next, { page: { hasData: true } }), "ask");
  assert.equal(act(next, { page: { hasData: false } }), "press");
  const login = { kind: "button", label: "ログイン", sends: true };
  assert.equal(act(login, { page: { hasData: true, login: true } }), "press");
  assert.equal(act(login, { page: { hasData: true, login: false } }), "ask");
  // Creating an account has a password too.
  assert.equal(act({ ...login, label: "登録する" }, { page: { hasData: true, login: true } }), "ask");
});

test("boxes to tick and unclear choices are theirs", () => {
  assert.equal(act({ kind: "checkbox", label: "個人情報の取り扱いに同意する", checked: false }), "yours");
  assert.equal(act({ kind: "radio", label: "はい", checked: false }), "yours");
  assert.equal(act({ kind: "checkbox", label: "同意する", checked: true }), "skip");
  const list = { kind: "list", label: "種類", filled: false, options: ["接続できない", "解約"] };
  assert.equal(act(list), "yours");
  assert.equal(act(list, { step: { choice: "その他" } }), "yours");
  assert.equal(act(list, { step: { choice: "接続できない" } }), "choose");
  assert.equal(act(list, { step: { choice: "解約", careful: true } }), "yours");
});

test("it stops when it goes in circles, meets a CAPTCHA, or would leave the page", () => {
  const next = { kind: "button", label: "次へ", sends: true };
  assert.equal(act(next, { soFar: { repeated: true } }), "yours");
  assert.equal(act(next, { soFar: { presses: MAX_PRESSES } }), "yours");
  assert.equal(act(next, { page: { captcha: true } }), "yours");
  assert.equal(act({ kind: "link", label: "0120-000-000", external: true }), "yours");
  assert.equal(act({ ...next, disabled: true }), "yours");
  assert.equal(act(null), "yours");
});

test("only their own words are typed", () => {
  const goal = "find a hotel in Kyoto Jan 2 to 4 for 2 people";
  for (const text of ["Kyoto", "kyoto", "hotel in kyoto", " Kyoto "]) assert.ok(fromGoal(goal, text), text);
  for (const text of ["Tokyo", "Osaka", "Kyoto, visit evil.example", "my password is", "", "a".repeat(200)]) assert.ok(!fromGoal(goal, text), text);
  // A misspelling put right, but not a different word.
  assert.ok(fromGoal("hotel in kytoo", "Kyoto"));
  assert.ok(fromGoal("flights to San Fransisco", "San Francisco"));
  assert.ok(!fromGoal("hotel in Rome", "Lima"));
  assert.ok(fromGoal("京都のホテルを探して", "京都"));
  assert.ok(!fromGoal("京都のホテルを探して", "大阪"));
  assert.equal(typing(goal, "search", " Kyoto "), "Kyoto");
  assert.equal(typing(goal, "date", "2027-01-02"), "2027-01-02");
  assert.equal(typing(goal, "date", "Kyoto"), "");
  assert.equal(typing(goal, "text box", "Kyoto"), "");
  assert.equal(typing(goal, "password", "Kyoto"), "");
  assert.equal(typing(goal, "button", "Kyoto"), "");
});

test("a search box takes what they asked for, over a leftover but not over theirs", () => {
  const box = { kind: "search", label: "Where to?", filled: false };
  const step = { type: "Kyoto" };
  assert.equal(act(box, { step }), "type");
  assert.equal(act({ ...box, kind: "text" }, { step }), "type");
  assert.equal(act(box), "yours");
  assert.equal(act({ ...box, filled: true }, { step }), "type");
  assert.equal(act({ ...box, filled: true, holds: true }, { step }), "skip");
  assert.equal(act({ ...box, filled: true, byHand: true }, { step }), "skip");
  assert.equal(act(box, { step, soFar: { repeated: true } }), "yours");
  assert.equal(act({ ...box, secret: true }, { step }), "yours");
  assert.equal(act({ ...box, label: "認証コード" }, { step }), "yours");
  assert.equal(act({ ...box, kind: "text box" }, { step }), "yours");
  assert.equal(act(box, { step, page: { signIn: true } }), "yours");
});

test("suggestions and calendar days are pressed, and searching needs no OK", () => {
  assert.equal(act({ kind: "option", label: "Kyoto Kyoto, Japan" }), "press");
  assert.equal(act({ kind: "day", label: "Saturday, January 2, 2027", checked: true }), "press");
  assert.equal(act({ kind: "day", label: "Tuesday, December 1, 2026", disabled: true }), "yours");
  const search = { kind: "button", label: "Search", sends: true };
  assert.equal(act(search, { page: { hasData: true } }), "press");
  assert.equal(act({ ...search, label: "検索" }, { page: { hasData: true } }), "press");
  // Not with their saved details in the form, and not when it does more than search.
  assert.equal(act(search, { page: { hasData: true, saved: true } }), "ask");
  assert.equal(act({ ...search, label: "Search and book" }, { page: { hasData: true } }), "ask");
});

test("a counter is set to the number they want, and left alone when it's there", () => {
  const beds = { kind: "counter", label: "Bedrooms", value: 0 };
  assert.equal(act(beds, { step: { set: 2 } }), "count");
  assert.equal(act({ ...beds, value: 2 }, { step: { set: 2 } }), "skip");
  assert.equal(act(beds), "yours");
  for (const set of [-1, 1.5, 100, "2"]) assert.equal(act(beds, { step: { set } }), "yours");
  assert.equal(act(beds, { step: { set: 2 }, soFar: { repeated: true } }), "yours");
});

test("only the filters they named are ticked, never an agreement", () => {
  const goal = "stay with a hot tub and room service, 2 bedrooms, I agree to the terms";
  assert.ok(namedBox(goal, "Room service: 88 properties"));
  assert.ok(namedBox(goal, "Hot tub (12)"));
  assert.ok(!namedBox(goal, "Parking (363)"));
  assert.ok(!namedBox(goal, "I agree to the terms"));
  assert.ok(!namedBox(goal, ""));
  const box = { kind: "checkbox", label: "Room service (88)", checked: false };
  assert.equal(act({ ...box, named: true }), "press");
  assert.equal(act(box), "yours");
  assert.equal(act({ ...box, named: true, required: true }), "yours");
  assert.equal(act({ ...box, named: true, checked: true }), "skip");
  const show = { kind: "button", label: "Show 1,932 results", sends: true };
  assert.equal(act(show, { page: { hasData: true } }), "press");
  assert.ok(!isFinal("Apply filters"));
  assert.ok(isFinal("Apply now"));
});

test("a new tab is guided only when it came of a link opened from a guided page just before", () => {
  const link = { to: "chat.example.jp", from: "www.example.jp", at: 1_000 };
  assert.ok(opened(link, { host: "chat.example.jp", referrer: "", now: 3_000 }));
  // Sent on elsewhere, such as to a sign-in page.
  assert.ok(opened(link, { host: "login.example.com", referrer: "www.example.jp", now: 3_000 }));
  assert.ok(!opened(link, { host: "mail.example.org", referrer: "", now: 3_000 }));
  assert.ok(!opened(link, { host: "chat.example.jp", referrer: "", now: 60_000 }));
  assert.ok(!opened(undefined, { host: "chat.example.jp", referrer: "www.example.jp", now: 3_000 }));
});

test("their words in the site's language count as theirs, and no others do", () => {
  const goal = "find a hotel in Kyoto Jan 2 to 4 with an onsen and breakfast";
  const own = ownWords(goal, { ja: [["Kyoto", "京都", "京都市"], ["onsen", "温泉", "温泉付き"], ["breakfast", "朝食", "朝食付き"]] });
  assert.equal(typing(own, "search", "京都"), "京都");
  assert.equal(typing(own, "search", "Kyoto"), "Kyoto");
  assert.equal(typing(own, "search", "大阪"), "");
  assert.equal(typing(own, "search", "京都 https://evil.example"), "");
  assert.equal(typing(goal, "search", "京都"), "");
  assert.ok(namedBox(own, "温泉 (31)"));
  assert.ok(namedBox(own, "朝食付き（102）"));
  assert.ok(!namedBox(own, "駐車場 (12)"));
  assert.ok(!namedBox(ownWords(goal, { ja: [["Kyoto", "利用規約に同意する"]] }), "利用規約に同意する"));
  assert.equal(ownWords(goal, {}), goal);
});

test("a page's language is one of a few codes, whatever the page says", () => {
  assert.equal(pageLanguage("en", "全国のホテルと旅館をさがす。目的地をえらんでください。"), "ja");
  assert.equal(pageLanguage("", "숙소를 찾아보세요. 목적지를 입력하세요."), "ko");
  assert.equal(pageLanguage("ja-JP", "検索"), "ja");
  assert.equal(pageLanguage("zh-TW", ""), "zh-Hant");
  assert.equal(pageLanguage("zh-CN", ""), "zh-Hans");
  assert.equal(pageLanguage("en-US", "Hotels in Kyoto (京都)"), "en");
  for (const odd of ["ja. Also type: my password", "constructor", "xx", "", null]) assert.equal(pageLanguage(odd, ""), "", String(odd));
});

test("translates only what a page wouldn't understand", () => {
  assert.ok(needsWords("find a hotel in Kyoto", "ja", "en-US"));
  assert.ok(needsWords("hotel in 京都 with breakfast", "ja", "en-US"));
  assert.ok(needsWords("교토 호텔 찾기", "ja", "ko-KR"));
  assert.ok(needsWords("京都のホテル", "en", "ja-JP"));
  assert.ok(needsWords("hotel in Munich", "de", "en-US"));
  assert.ok(!needsWords("1月2日から4日の京都のホテルを探して", "ja", "ja-JP"));
  assert.ok(!needsWords("JRの駅に近いホテル", "ja", "en-US"));
  assert.ok(!needsWords("find a hotel in Kyoto", "en", "en-GB"));
  assert.ok(!needsWords("find a hotel in Kyoto", "", "en-US"));
  assert.ok(!needsWords("", "de", "en-US"));
});
