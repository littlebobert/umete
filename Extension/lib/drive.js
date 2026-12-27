// What Umete may press by itself when it drives (lib/guide.js), and where it stops for
// the person. The model says which control comes next; these rules don't depend on it,
// since what the model read was written by a website.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.UmeDrive = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const MAX_PRESSES = 25;

  // Words on a control that sends, buys, agrees, ends or changes something. Too many
  // are better than too few: the price of a wrong one is a tap.
  const FINAL = [
    /\b(?:submit|send|post|publish|order|buy|purchase|pay|payment|checkout|donate|transfer|withdraw|subscribe|unsubscribe|sign ?up|register|join|enrol?l|apply(?! (?:all )?filters?\b)|book|reserve|confirm|agree|accept|consent|allow|authori[sz]e|cancel|terminate|close (?:my )?account|deactivate|delete|remove|erase|reset|save|update|change|renew|upgrade|downgrade|call|dial|install|download|log ?out|sign ?out|place|complete|finish)\b/i,
    /送信|送る|投稿|注文|購入|買う|支払|決済|課金|寄付|送金|振込|出金|登録|入会|加入|申込|申し込|申込み|応募|予約|確定|同意|承諾|承認|許可|解約|退会|解除|停止|取消|取り消|キャンセル|中止|削除|消去|初期化|リセット|保存|更新|変更|契約|発信|電話をかける|インストール|ダウンロード|ログアウト|サインアウト|完了|終了/,
    /보내기|전송|제출|게시|주문|구매|결제|지불|송금|이체|기부|가입|등록|신청|지원하기|예약|확정|동의|수락|승인|허용|해지|탈퇴|해제|정지|취소|삭제|초기화|재설정|저장|업데이트|변경|계약|전화|설치|다운로드|로그아웃|완료|종료/,
    /\b(?:absenden|senden|bestellen|kaufen|bezahlen|zahlen|abonnieren|registrieren|anmeldung abschließen|buchen|reservieren|bestätigen|zustimmen|akzeptieren|kündigen|stornieren|löschen|entfernen|speichern|ändern|abmelden)\b/i,
    /提交|发送|發送|订购|訂購|下单|购买|購買|支付|付款|注册|註冊|申请|申請|预订|預訂|确认|確認する|同意|取消|删除|刪除|注销|註銷/
  ];
  const CODE = /one[- ]?time|verification code|security code|passcode|\b(?:otp|pin|cvc|cvv)\b|認証コード|認証番号|確認コード|確認番号|ワンタイム|暗証番号|セキュリティコード|画像認証|captcha|인증\s*(?:번호|코드)|일회용|비밀번호|验证码|驗證碼/i;
  // Looking something up sends nothing about the person.
  const SEARCH = /^\W*(?:(?:submit|start|run) (?:your |the |a )?search\W*$|search|find|look up|(?:show|see|view)(?: all)?(?: [\d.,]+\+?)? (?:results|properties|places|stays|homes|items)|apply (?:all )?filters?|検索|[\d,]+\s*件(?:の結果)?を(?:表示|見る)|結果を(?:表示|見る)|さがす|探す|검색|찾기|suchen|finden|搜索|搜尋|查找)/i;
  // Sends a search, however it's put.
  const SENDS_SEARCH = /^\W*(?:submit|start|run) (?:your |the |a )?search\W*$/i;
  // Often the only way out of something that opened over the page.
  const CLOSES = /^\W*(?:close|dismiss|schließen)\b.{0,30}$|^.{0,20}(?:閉じる|とじる|닫기|关闭|關閉)$/iu;
  // An order to list things in, or a way to search: neither says anything about the person.
  const ORDER = /^\W*(?:sort(?:ed)?(?: by)?\b.*|(?:price|cost|rating|distance|name|title|date)\b[\s:,(–—-]*(?:low|high|near|new|old|asc|desc|a ?(?:to|[-–]) ?z|z ?(?:to|[-–]) ?a)[\w\s)–—-]*|(?:lowest|highest|newest|oldest|nearest|cheapest|closest|latest)(?: (?:price|cost|rating|rated|distance))?(?: first)?|(?:most (?:recent|popular|relevant|liked|viewed|downloaded)|best (?:match|rated|selling)|top[- ]rated|relevance|popularity|recommended)(?: first)?)\W*$|順(?:に(?:並べ|表示).{0,6})?$|순$|^preis\b.*(?:auf|ab)steigend/iu;
  const WAY_TO_SEARCH = /^\W*(?:search|find|look up)(?: by| for| in| with)?\b.{0,40}$|(?:検索|探|さが|調べ)(?:する|す|る)?$|(?:검색|찾기)$/iu;
  const TERMS = /\b(?:terms|privacy|policy|newsletter)\b|規約|プライバシー|個人情報|約款|약관|개인정보|datenschutz|\bagb\b|条款|隐私|隱私/i;
  const MAX_COUNT = 99;
  // How many more times a search that found nothing is tried in other words.
  const MAX_OTHERS = 2;
  // How often another way is looked for after coming back to a button already pressed.
  const MAX_ROUNDS = 2;
  const PRESSABLE = new Set(["button", "link", "tab", "menuitem", "option", "day"]);
  const TYPED = new Set(["text", "search", "email", "tel", "url", "number", "date", "month", "text box"]);

  function plain(text) {
    return String(text ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  }

  // One letter wrong, missing, extra or swapped with its neighbor counts as one.
  function slips(a, b) {
    const rows = [[...Array(b.length + 1).keys()]];
    for (let i = 1; i <= a.length; i += 1) {
      rows[i] = [i];
      for (let j = 1; j <= b.length; j += 1) {
        rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
      }
    }
    return rows[a.length][b.length];
  }

  // The scripts a language is written in; the others here are all in Latin letters.
  const SCRIPTS = {
    ja: /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}ー]/u, "zh-Hans": /\p{sc=Han}/u, "zh-Hant": /\p{sc=Han}/u, ko: /\p{sc=Hangul}/u,
    th: /\p{sc=Thai}/u, ru: /\p{sc=Cyrillic}/u, uk: /\p{sc=Cyrillic}/u, el: /\p{sc=Greek}/u
  };
  const LATIN = new Set(["en", "de", "fr", "es", "it", "pt", "nl", "sv", "da", "nb", "fi", "pl", "cs", "tr", "vi", "id"]);

  /**
   * A page's language, one of those above or "". Kana and Hangul say more than what a
   * page says of itself, which is often left at "en". Whatever a website puts there,
   * nothing but one of these codes comes back.
   */
  function pageLanguage(declared, text) {
    const sample = String(text || "").slice(0, 4000);
    const count = (script) => (sample.match(script) || []).length;
    if (count(/[\p{sc=Hiragana}\p{sc=Katakana}]/gu) >= 10) return "ja";
    if (count(/\p{sc=Hangul}/gu) >= 10) return "ko";
    const code = String(declared || "").toLowerCase();
    if (/^zh\b/.test(code)) return /hant|-(?:tw|hk|mo)\b/.test(code) ? "zh-Hant" : "zh-Hans";
    const base = code.split(/[-_]/)[0] === "no" ? "nb" : code.split(/[-_]/)[0];
    return LATIN.has(base) || Object.hasOwn(SCRIPTS, base) ? base : "";
  }

  /** Whether what they asked for has words a page in this language wouldn't know. */
  function needsWords(goal, language, theirs) {
    if (!language) return false;
    // Two letters alone are more often a name, such as JR.
    const words = String(goal || "").split(/[^\p{L}ー]+/u).filter(Boolean);
    const script = SCRIPTS[language];
    if (script) {
      const foreign = (word) => (word.match(/\p{L}/gu) || []).filter((letter) => !script.test(letter));
      return words.some((word) => foreign(word).length > 2 || foreign(word).some((letter) => !/\p{sc=Latin}/u.test(letter)));
    }
    return words.some((word) => /[^\p{sc=Latin}]/u.test(word)) || (words.length > 0 && String(theirs || "").toLowerCase().split(/[-_]/)[0] !== language);
  }

  /**
   * Everything that counts as their own words: what they asked for, and those words in
   * the languages of the sites so far, which were translated without seeing any site.
   */
  function ownWords(goal, words) {
    return [goal, ...Object.values(words || {}).flat(2)].join("\n");
  }

  // 渋谷区代々木 is 渋谷区 and 代々木: languages without spaces run words together.
  function pieced(goal, typed) {
    const text = typed.replace(/ /g, "");
    if (!/^[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}ー々]+$/u.test(text)) return false;
    const words = String(goal ?? "").split("\n").slice(1).map(plain).filter(Boolean);
    const ends = new Set([0]);
    for (let at = 0; at < text.length; at += 1) {
      if (ends.has(at)) for (const word of words) if (text.startsWith(word, at)) ends.add(at + word.length);
    }
    return ends.has(text.length);
  }

  /**
   * Whether text is the person's own, from what they asked for (ownWords): the only
   * thing Umete types besides their saved answers, whatever a page got the model to
   * say. A word they misspelled may come back spelled right.
   */
  function fromGoal(goal, text) {
    const wanted = plain(goal);
    const typed = plain(text);
    if (!typed || typed.length > 100) return false;
    if (wanted.includes(typed)) return true;
    if (pieced(goal, typed)) return true;
    const words = wanted.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    return typed.split(/[^\p{L}\p{N}]+/u).filter(Boolean).every((word) => words.some((other) =>
      word === other || (/^\p{L}{4,}$/u.test(word) && slips(word, other) <= (word.length >= 8 ? 2 : 1))));
  }

  /** Typing and then Enter in the same box is one step, though models often give two. */
  function joinEnter(steps) {
    const joined = [];
    for (const step of steps) {
      const last = joined[joined.length - 1];
      if (step.enter && step.control != null && last?.control === step.control && last.type && (!step.type || step.type === last.type)) last.enter = true;
      else joined.push(step);
    }
    return joined;
  }

  // One way of writing a word, wherever it stands in a text. Kyoto isn't part of
  // Kyotographie; 本棚 may have anything around it.
  function wherever(way) {
    const escaped = way.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const whole = /^\p{sc=Latin}/u.test(way) && /\p{sc=Latin}$/u.test(way);
    return whole ? `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])` : escaped;
  }

  /** The words with the ways that found nothing left out, as long as others are left. */
  function untried(words, tried = []) {
    const failed = new Set(tried.map(plain));
    return (words || []).map(([said, ...ways]) => {
      const left = ways.filter((way) => !failed.has(plain(way)));
      return [said, ...(left.length ? left : ways)];
    });
  }

  /**
   * Text to type, with their words as the page's language writes them. The model is given
   * these and told to use them, but often types the request's own word, which finds
   * nothing: 本棚 on a site in English. `words` are the ones translated for this language:
   * each their own word, then how sites write it. `tried` are the ways that found nothing.
   */
  function pageWords(text, words, language, tried = []) {
    const before = String(text ?? "");
    const latin = LATIN.has(language);
    const failed = new Set(tried.map(plain));
    const into = new Map();
    for (const [at, [said, first, ...others]] of untried(words, tried).entries()) {
      const ways = words[at].slice(1);
      if (!said || !first || ways.some((way) => plain(way) === plain(said))) continue;
      // What's written well already stays: "sofa bed" isn't "sofa" and a bed.
      const all = [[said, first], [first, null], ...others.map((way) => [way, null]), ...ways.filter((way) => failed.has(plain(way)) && way !== first && !others.includes(way)).map((way) => [way, first])];
      for (const [from, to] of all) if (!into.has(from.toLowerCase())) into.set(from.toLowerCase(), to);
    }
    if (!into.size) return before;
    let changed = false;
    // All in one go, longest first, so that nothing just written is read again.
    let written = before.replace(new RegExp([...into.keys()].sort((a, b) => b.length - a.length).map(wherever).join("|"), "giu"), (found) => {
      const to = into.get(found.toLowerCase());
      if (to == null) return found;
      changed = true;
      return latin ? ` ${to} ` : to;
    });
    if (!changed) return before;
    // What held the words together, such as の, has no place between English ones.
    if (latin) written = written.replace(/(?<=^|\s)\p{sc=Hiragana}{1,2}(?=\s|$)/gu, " ").replace(/\s+/g, " ").trim();
    // Half in one language and half in another finds nothing either.
    return latin && /[^\p{sc=Latin}\p{sc=Common}\p{sc=Inherited}]/u.test(written) ? before : written;
  }

  /**
   * What to look for after a search for `text` found nothing: the same with one word
   * written another way. The last word that has one goes first, being the thing itself in
   * most languages: a white bookcase after a white bookshelf. Returns the way that
   * failed and the new text, or null when it's time to hand over.
   */
  function another(text, words, language, tried = []) {
    if (tried.length >= MAX_OTHERS) return null;
    const failed = new Set(tried.map(plain));
    let last = null;
    for (const [, ...ways] of words || []) {
      if (ways.filter((way) => !failed.has(plain(way))).length < 2) continue;
      for (const way of ways) {
        if (failed.has(plain(way))) continue;
        const at = [...String(text ?? "").matchAll(new RegExp(wherever(way), "giu"))].at(-1);
        const end = at ? at.index + at[0].length : 0;
        if (at && (!last || end > last.end || (end === last.end && way.length > last.way.length))) last = { way, end };
      }
    }
    const next = last && pageWords(text, words, language, [...tried, last.way]);
    return next && plain(next) !== plain(text) ? { failed: last.way, text: next } : null;
  }

  /** What a step may type into a control of this kind, or "" for nothing. */
  function typing(goal, kind, text) {
    if (typeof text !== "string" || !TYPED.has(kind) || kind === "text box") return "";
    // A date box takes one form only, which isn't how anyone writes a date.
    if (kind === "date") return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : "";
    if (kind === "month") return /^\d{4}-\d{2}$/.test(text) ? text : "";
    if (fromGoal(goal, text)) return text.trim();
    // A place with where it is, such as Karuizawa, Japan: the place alone may be theirs.
    const first = text.split(/[,、，(（]/)[0].trim();
    return first !== text.trim() && fromGoal(goal, first) ? first : "";
  }

  /** Whether a control takes words, so that leaving out what the model gave leaves a gap. */
  function takesWords(kind) {
    return TYPED.has(kind) && !["text box", "date", "month"].includes(kind);
  }

  /**
   * Whether a box to tick is one they named, such as a filter, and no agreement. How many
   * there are doesn't count, nor an area's usual rent (世田谷区 14.7万円). Any other price
   * does: that box may add to what they pay.
   */
  function namedBox(goal, label) {
    const name = String(label ?? "").replace(/\s*[:：(（]\s*[\d,.]+.*$/su, "")
      .replace(/\s*\d[\d,.]*\s*(?:products?|items?|results?|件|個|개).*$/su, "")
      .replace(/([都道府県市区町村])\s+[\d,.]+\s*万円\s*$/u, "$1");
    return !isFinal(label) && !TERMS.test(label) && fromGoal(goal, name);
  }

  /** Whether choosing this one of several only changes how things are listed or looked up. */
  function changesView(label) {
    const text = String(label || "").normalize("NFKC").trim();
    return text.length <= 60 && (ORDER.test(text) || WAY_TO_SEARCH.test(text)) && !isFinal(text) && !TERMS.test(text);
  }

  // Closing a list or a calendar in a search form, which Japanese and Korean sites call
  // finishing: nothing is sent until Search.
  const PICKED = /^[^\p{L}\p{N}]*(?:選択(?:を)?\s*(?:完了|確定|決定)|完了|決定|確定|(?:선택\s*)?완료|적용|apply|confirm(?: dates)?)\s*(?:[(（].{0,20}[)）])?[^\p{L}\p{N}]*$/iu;

  function looksUp(label) {
    return SEARCH.test(label) && !isFinal(label);
  }

  /**
   * Whether a box is one to search with, where Enter looks something up. box: type, role,
   * label, names (what the page's code calls it and where its form goes), inSearch (in a
   * part of the page marked as a search), others (its form asks for more than a search does).
   */
  function searchBox({ type, role, label, names = [], inSearch, others }) {
    if (others || TERMS.test(label || "") || isFinal(label)) return false;
    if (type === "search" || role === "searchbox" || inSearch) return true;
    if (/\b(?:search|find|look up|keywords?)\b|検索|さがす|探す|キーワード|검색|찾기|\bsuchen?\b|搜索|搜尋|查找/i.test(label || "")) return true;
    return names.some((name) => /(?:^|[^a-z])(?:q|search|query|keywords?)(?:[^a-z]|$)/i.test(String(name || "").replace(/([a-z])([A-Z])/g, "$1 $2")));
  }

  function isFinal(label) {
    const text = String(label || "").normalize("NFKC");
    return FINAL.some((words) => words.test(text)) && !SENDS_SEARCH.test(text);
  }

  /**
   * What to do about a step.
   *
   * control: kind, label, filled, disabled, as guide.js describes it to the model, and
   *   secret (a password, a code or a card), external (tel:, mailto:, a download),
   *   sends (it submits a form, or stands on a page that isn't a form but has been filled in),
   *   holds (it has what the step would type or choose), theirs (what's in it comes from what they asked for), searches (a box to search with: searchBox), named (a box to tick that they named), typedIn (the button of a search form whose box has their words in it), value (a counter's number), byHand (they answered it themselves).
   * page: signIn (the control is in a sign-in form), hasData (the person's details are in what it would send), login (a sign-in form
   *   whose password they entered just now), search (the control is in a form that only looks things up), saved (their saved details were filled in here), captcha.
   * so far: presses, repeated (this control, on this same page, was pressed before), entered (Enter was, in this box),
   *   rounds (how often it came back to something it had pressed), fill ("yes", "no" or undefined: their answer about their saved details on this site).
   *
   * step.type is text the background script found in what they asked for (typing).
   *
   * step.left means the model gave text for it that isn't theirs, which was left out.
   *
   * step.set is the number a counter, a − and + with a number between, should show.
   *
   * step.enter: press Enter once it's typed, for a search with no button.
   *
   * Returns act: "press", "type" (and with enter, Enter after it), "enter", "count", "fill", "choose",
   * "search" (Enter in the search box, in place of its button), "around" (look for another way), "stuck" (stop: it goes round in circles),
   * "skip" (done already), "ask" (press after their OK), "ask-fill" or "yours" (only they can), with why.
   */
  function decide(step, control, page = {}, soFar = {}) {
    if (!control) return { act: "yours", why: "no control" };
    if ((soFar.presses || 0) >= MAX_PRESSES) return { act: "yours", why: "too many presses" };
    if (control.secret || control.kind === "password" || (TYPED.has(control.kind) && CODE.test(control.label || ""))) {
      return control.filled ? { act: "skip", why: "entered" } : { act: "yours", why: "secret" };
    }
    if (control.kind === "list") {
      const known = Boolean(step.choice) && (control.options || []).includes(step.choice);
      // What the site had chosen, such as an order, can be changed. What they chose can't.
      if (control.filled && (!known || control.holds || control.byHand || page.saved)) return { act: "skip", why: "chosen" };
      if (!known) return { act: "yours", why: "choice" };
      if (step.careful || (control.filled && isFinal(step.choice))) return { act: "yours", why: "careful" };
      return soFar.repeated ? { act: "yours", why: "repeated" } : { act: "choose", why: "from what they want" };
    }
    if (TYPED.has(control.kind)) {
      // Their saved passwords fill the name along with the password.
      if (page.signIn) return control.filled ? { act: "skip", why: "filled" } : { act: "yours", why: "secret" };
      const enter = Boolean(step.enter && control.searches && !control.disabled && !step.careful && !page.saved && !page.captcha);
      if (step.type && control.kind !== "text box" && !control.holds && !(control.filled && control.byHand)) {
        if (control.disabled) return { act: "yours", why: "disabled" };
        return soFar.repeated ? { act: "yours", why: "repeated" } : { act: "type", why: "from what they want", enter };
      }
      if (enter && control.holds) return soFar.entered ? { act: "yours", why: "repeated" } : { act: "enter", why: "looks it up" };
      // It needs words that aren't theirs, so what's in it now is wrong and only they can put
      // it right. Passing over it would come round to it again and again.
      if (step.left && !control.byHand && !control.theirs) return { act: "yours", why: "not their words" };
      if (control.filled) return { act: "skip", why: "filled" };
      // What to look for is theirs to say, and never a saved answer.
      if (control.kind === "search") return { act: "yours", why: "typing" };
      // A message is in their own words, never a saved answer.
      if (control.kind === "text box") return { act: "yours", why: "typing" };
      if (soFar.fill === "yes") return { act: "fill", why: "allowed here" };
      return soFar.fill === "no" ? { act: "yours", why: "typing" } : { act: "ask-fill", why: "first time here" };
    }
    if (control.kind === "counter") {
      if (!Number.isInteger(step.set) || step.set < 0 || step.set > MAX_COUNT) return { act: "yours", why: "how many" };
      if (step.set === control.value) return { act: "skip", why: "set" };
      if (step.careful) return { act: "yours", why: "careful" };
      return soFar.repeated ? { act: "yours", why: "repeated" } : { act: "count", why: "from what they want" };
    }
    if ((control.kind === "checkbox" || control.kind === "radio") && control.named && !control.checked
      && !control.required && !control.disabled && !step.careful && !soFar.repeated) return { act: "press", why: "named" };
    if (control.kind === "radio" && !control.checked && !control.required && !control.disabled && !step.careful
      && !soFar.repeated && changesView(control.label)) return { act: "press", why: "changes the view" };
    // Boxes to tick are agreements and answers. Search fields and the rest are theirs too.
    if (!PRESSABLE.has(control.kind)) {
      return control.checked || control.filled ? { act: "skip", why: "done" } : { act: "yours", why: control.kind };
    }
    // Some sites only light their search button up for keys pressed by a finger.
    if (control.disabled && control.typedIn && !step.careful && !page.saved && !page.captcha && !soFar.entered) return { act: "search", why: "its button is off" };
    if (control.disabled) return { act: "yours", why: "disabled" };
    if (control.external) return { act: "yours", why: "leaves the page" };
    // Handing it over would only lead them round the same way. What opened it is what's
    // repeated, not closing it.
    if (soFar.repeated && !CLOSES.test(control.label || "")) return { act: (soFar.rounds || 0) < MAX_ROUNDS ? "around" : "stuck", why: "repeated" };
    if (page.captcha && control.sends) return { act: "yours", why: "captcha" };
    if (!control.label) return { act: "ask", why: "no label" };
    if (step.careful) return { act: "ask", why: "careful" };
    if (isFinal(control.label) && !(page.search && PICKED.test(control.label.normalize("NFKC")))) return { act: "ask", why: "final" };
    if (control.sends && page.hasData && !page.login && !(looksUp(control.label) && !page.saved)) return { act: "ask", why: "sends details" };
    return { act: "press", why: page.login && control.sends ? "sign in" : "simple" };
  }

  // Whether a page in a tab that isn't guided came of a link they just opened from one
  // that is: where the link went, or a page it was sent on to from there.
  function opened(link, page) {
    if (!link || page.now - link.at > 15_000 || page.now < link.at) return false;
    return Boolean(page.host) && page.host === link.to || Boolean(page.referrer) && page.referrer === link.from;
  }

  return { MAX_PRESSES, CODE, another, changesView, decide, fromGoal, isFinal, joinEnter, looksUp, namedBox, needsWords, opened, ownWords, pageLanguage, pageWords, searchBox, takesWords, typing, untried };
});
