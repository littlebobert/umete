(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.UmeMatcher = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // Kana, kanji, and Hangul are kept as words; the katakana middle dot (・)
  // separates them like other punctuation.
  const CJK = "\\u3040-\\u30fa\\u30fc-\\u30ff\\u31f0-\\u31ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff\\uac00-\\ud7af";
  const TOKEN_RE = new RegExp(`[^a-z0-9${CJK}]+`, "g");
  const CJK_RUN_RE = new RegExp(`[${CJK}]+`, "g");
  const STOP_WORDS = new Set(["a", "an", "and", "etc", "field", "input", "of", "or", "the", "your"]);

  // Japanese and Korean field-label words, read as the English words the
  // matchers look for. Words of two or more characters are found inside longer
  // labels ("携帯電話番号"); a single character ("年", "月", "日", "国") counts
  // only standing alone, so "日本" and "国内" stay as they are.
  // Names (姓, 名, and their kana readings) are left out: a reading box must
  // never get the name in kanji.
  const LABEL_WORDS = {
    // Japanese: addresses
    "郵便番号": "postal code", "都道府県": "state", "市区町村": "city", "市町村": "city",
    "市区郡": "city", "町名": "street address", "町域": "street address", "丁目": "street address", "番地": "street address",
    "建物名": "building", "マンション名": "building", "ビル名": "building", "部屋番号": "apartment", "住所": "address",
    "国名": "country", "国": "country", "地域": "region",
    // Japanese: passports
    "旅券番号": "passport number", "パスポート番号": "passport number", "旅券": "passport", "パスポート": "passport",
    "有効期限": "expiration date", "有効期間満了日": "expiration date", "失効日": "expiration date",
    "発行日": "issue date", "発行年月日": "issue date", "交付日": "issue date", "交付年月日": "issue date", "発給日": "issue date",
    "発行国": "issuing country", "発給国": "issuing country", "国籍": "nationality",
    // Japanese: dates, phones, email, gender, and others
    "生年月日": "date of birth", "誕生日": "birthday", "年": "year", "月": "month", "日": "day",
    "携帯電話番号": "mobile phone", "携帯電話": "mobile phone", "携帯番号": "mobile phone", "携帯": "mobile",
    "電話番号": "phone", "電話": "phone", "メールアドレス": "email", "メール": "email",
    "性別": "gender", "男性": "male", "女性": "female", "男": "male", "女": "female",
    "確認用": "confirm", "確認": "confirm", "必須": "required", "任意": "optional", "など": "etc", "等": "etc",
    "緊急連絡先": "emergency contact", "かかりつけ医": "family doctor", "主治医": "physician",
    // Japanese: names, their kana readings (振り仮名), and romanized spellings.
    // セイ, メイ, カナ, and their hiragana count only standing alone ("カナダ"
    // is Canada).
    "姓": "last name", "名": "first name", "氏名": "full name", "姓名": "full name", "名前": "name",
    "フリガナ": "reading", "ふりがな": "reading", "フリカナ": "reading", "よみがな": "reading", "ヨミガナ": "reading",
    "読み仮名": "reading", "全角カナ": "reading", "全角カタカナ": "reading", "半角カナ": "reading", "半角カタカナ": "reading",
    "カタカナ": "reading", "ひらがな": "reading", "カナ": "reading", "かな": "reading", "ヨミ": "reading",
    "セイ": "last name reading", "メイ": "first name reading", "せい": "last name reading", "めい": "first name reading",
    "ローマ字": "romaji", "英字": "romaji", "半角英字": "romaji", "アルファベット": "romaji", "漢字": "kanji",
    "会社名": "company name", "会社": "company", "勤務先": "employer", "ユーザー名": "user name", "ニックネーム": "nickname",
    // Korean
    "우편번호": "postal code", "시도": "state", "시군구": "city", "도시": "city", "도로명주소": "street address",
    "상세주소": "address line 2", "주소": "address", "국가": "country", "지역": "region",
    "여권번호": "passport number", "여권": "passport", "만료일": "expiration date", "유효기간": "expiration date",
    "발급일": "issue date", "발행일": "issue date", "발급국가": "issuing country", "발행국": "issuing country", "국적": "nationality",
    "생년월일": "date of birth", "년": "year", "월": "month", "일": "day",
    "휴대폰": "mobile", "휴대전화": "mobile phone", "핸드폰": "mobile", "전화번호": "phone", "전화": "phone", "이메일": "email",
    "성별": "gender", "남성": "male", "남자": "male", "여성": "female", "여자": "female",
    "확인": "confirm", "필수": "required", "비상연락처": "emergency contact", "주치의": "physician",
    "성": "last name", "이름": "name", "성명": "full name", "영문": "romaji", "회사": "company", "회사명": "company name"
  };
  // Korean labels written with a slash or a space between their parts.
  const LABEL_PHRASES = [
    [/시\s*[/·]\s*도/g, " state "], [/시\s*[/·]\s*군\s*[/·]\s*구/g, " city "], [/상세\s+주소/g, " address line 2 "],
    [/도로명\s+주소/g, " street address "], [/여권\s+번호/g, " passport number "], [/전화\s+번호/g, " phone "],
    [/발급\s+국가/g, " issuing country "], [/비상\s+연락처/g, " emergency contact "], [/만료\s+날짜/g, " expiration date "]
  ];
  // Words that mean something else inside a longer word: "カナダ" is Canada,
  // and "航空会社名" an airline's name, not your company's.
  const WHOLE_RUN_ONLY = new Set(["セイ", "メイ", "せい", "めい", "カナ", "かな", "ヨミ", "会社名", "会社", "勤務先", "회사", "회사명"]);
  const LONG_LABEL_WORDS = Object.keys(LABEL_WORDS).filter((word) => word.length > 1 && !WHOLE_RUN_ONLY.has(word)).sort((left, right) => right.length - left.length);

  function translateRun(run) {
    if (LABEL_WORDS[run]) return ` ${LABEL_WORDS[run]} `;
    // An honorific お or ご before a known word ("ご住所", "お電話番号").
    const plain = /^[おご]/.test(run) && LABEL_WORDS[run.slice(1)] ? run.slice(1) : run;
    let result = "";
    let index = 0;
    while (index < plain.length) {
      const word = LONG_LABEL_WORDS.find((candidate) => plain.startsWith(candidate, index));
      if (word) {
        result += ` ${LABEL_WORDS[word]} `;
        index += word.length;
      } else {
        result += plain[index];
        index += 1;
      }
    }
    return result;
  }

  function translateLabelWords(text) {
    let result = text.replace(/〒/g, " postal code ");
    for (const [pattern, english] of LABEL_PHRASES) result = result.replace(pattern, english);
    return result.replace(CJK_RUN_RE, translateRun);
  }

  function normalize(value) {
    // NFKC first, so half-width katakana (ﾒｰﾙｱﾄﾞﾚｽ) reads like full-width.
    return translateLabelWords(String(value || "").normalize("NFKC"))
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      // Puts back together what NFKD took apart in kana and Hangul.
      .normalize("NFC")
      .replace(TOKEN_RE, " ")
      .trim();
  }

  // A gender answer or choice reduced to one letter, so "Female", "女性", and
  // "F" all compare equal: f, m, x (non-binary), or u (prefers not to say).
  // Anything else comes back normalized, to compare as written.
  const UNDISCLOSED_RE = /(?:^| )(?:undisclosed|(?:prefer|rather|wish) not|(?:do not|don t) wish|declined? to|not (?:to )?(?:disclosed?|say|answer))(?: |$)/;
  const UNDISCLOSED_CJK = ["回答しない", "回答したくない", "答えたくない", "回答を控え", "無回答", "非公開", "밝히지 않", "응답하지 않", "응답 안", "답하지 않", "비공개"];
  const NONBINARY_CJK = ["ノンバイナリー", "ノンバイナリ", "논바이너리"];
  function genderValue(value) {
    const normalized = normalize(value);
    const parts = new Set(normalized.split(" ").filter(Boolean));
    if (parts.has("female") || parts.has("woman") || normalized === "f") return "f";
    if (parts.has("male") || parts.has("man") || normalized === "m") return "m";
    if (normalized === "u" || UNDISCLOSED_RE.test(normalized) || UNDISCLOSED_CJK.some((word) => normalized.includes(word))) return "u";
    if (parts.has("unspecified") || parts.has("nonbinary") || normalized === "x" || normalized.includes("non binary") || NONBINARY_CJK.some((word) => normalized.includes(word))) return "x";
    return normalized;
  }

  // A label's normalized forms: as written, and for a bilingual label that
  // pairs Chinese characters with English ("姓名 Name(必填)", "地址 Address"),
  // its English words alone. A word in kana or Hangul keeps the label whole:
  // "市区町村（カナ）" asks for the city's reading, not the city.
  function labelForms(value) {
    const normalized = normalize(value);
    const words = normalized.split(" ").filter(Boolean);
    const latin = words.filter((word) => /^[a-z0-9]+$/.test(word));
    const others = words.filter((word) => !/^[a-z0-9]+$/.test(word));
    const hanOnly = others.every((word) => /^[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+$/.test(word));
    return others.length && hanOnly && latin.some((word) => /[a-z]/.test(word))
      ? [normalized, latin.join(" ")]
      : [normalized];
  }

  function tokens(value) {
    return new Set(normalize(value).split(/\s+/).filter((token) => token && !STOP_WORDS.has(token)));
  }

  function overlap(left, right) {
    const a = tokens(left);
    const b = tokens(right);
    if (!a.size || !b.size) return 0;
    let shared = 0;
    for (const token of a) if (b.has(token)) shared += 1;
    return shared / Math.max(a.size, b.size);
  }

  function selectOptionIndex(options, value) {
    const normalized = normalize(value);
    if (!normalized) return -1;
    const candidates = (options || []).map((option, index) => ({
      index,
      text: normalize(option?.text),
      value: normalize(option?.value)
    })).filter((candidate) => candidate.text);
    const match = candidates.find((candidate) => candidate.text === normalized)
      || candidates.find((candidate) => candidate.value === normalized && candidate.value)
      || candidates.find((candidate) => candidate.text.startsWith(normalized) || normalized.startsWith(candidate.text))
      || candidates.find((candidate) => candidate.text.split(" ").includes(normalized));
    return match?.index ?? -1;
  }

  function looksGenerated(value) {
    const raw = String(value || "").trim();
    if (!raw) return false;
    const normalized = normalize(raw);
    const compact = raw.replace(/[^a-z0-9]/gi, "");
    return /^\d+$/.test(compact)
      || /[a-f0-9]{8,}/i.test(compact)
      || /(?:^|[_-])(?:field|input|control|element)?[_-]?\d{3,}(?:$|[_-])/i.test(raw)
      || (/\d{4,}/.test(compact) && normalized.split(" ").length <= 2);
  }

  function contextText(entry) {
    return [entry?.group, entry?.section, entry?.form, ...(entry?.tableHeaders || [])].filter(Boolean).join(" ");
  }

  function nameText(entry) {
    return entry?.userLabel || entry?.accessibleName || entry?.label || "";
  }

  function withoutConfirmation(value) {
    return normalize(value).replace(/^(?:confirm|confirmation|re enter|retype|repeat|verify)\s+/, "");
  }

  function semanticText(entry) {
    return normalize([
      nameText(entry), entry?.label, entry?.name, entry?.id, entry?.autocomplete,
      entry?.placeholder, entry?.group, entry?.section
    ].filter(Boolean).join(" "));
  }

  // Words that mark a field as a card detail or a secret, which Umete never reads or fills.
  const SENSITIVE_RE = /\b(card(?:holder)?|credit card|cvc|cvv|password|passcode|security code|secret|social security|ssn|token)\b/i;
  const SECRET_RE = /\b(?:cvc|cvv|csc|password|passcode|security code|secret|social security|ssn|token)\b/i;
  const CARD_DETAIL_RE = /\b(?:card ?(?:number|num|no|type|brand|exp\w*|verification|security|code|pin)|name on (?:the )?card|card ?holder(?:s|'s)? name|cc)\b/i;

  // Whether to leave a field alone. A payment form names its billing address
  // after the card too ("cardPostalCode", or a "Postal code" box in a "Credit
  // Card or Debit" group), so a field whose own words ask for part of an address
  // is let through. Its group and heading don't count as its own words.
  function isSensitiveField(field) {
    const words = (values) => values.filter(Boolean).join(" ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_.-]+/g, " ");
    const own = words([field?.name, field?.id, field?.autocomplete, field?.placeholder, field?.label]);
    const all = `${own} ${words([field?.group])}`;
    if (!SENSITIVE_RE.test(all)) return false;
    if (SECRET_RE.test(all) || CARD_DETAIL_RE.test(own) || !["text", "select"].includes(field?.kind)) return true;
    const { name, id, autocomplete, placeholder, label, kind } = field;
    return !addressFieldPart({ name, id, autocomplete, placeholder, label, accessibleName: label, kind });
  }

  // A site's search box holds a query, not an answer about the person, so
  // Remember leaves it out: a search input or searchbox, a text box in a search
  // landmark (Google's, Amazon's), or one named just "Search" or "q". Fill
  // doesn't use this: an address lookup can be a search input too.
  const SEARCH_NAME_RE = /^(?:q|query|search|search (?:query|terms?|box|field|input|text)|検索|サイト内検索|검색)$/;

  function isSearchField(field) {
    if (!["text", "textarea"].includes(field?.kind || "text")) return false;
    if (String(field?.inputType || "").toLowerCase() === "search" || field?.role === "searchbox" || field?.inSearchLandmark) return true;
    return [field?.name, field?.id, field?.label, field?.accessibleName, field?.placeholder]
      .some((value) => SEARCH_NAME_RE.test(normalize(value)));
  }

  function addressFieldPart(entry) {
    const autocomplete = String(entry?.autocomplete || "").toLowerCase().split(/\s+/);
    if (autocomplete.includes("tel-country-code")) return "";
    for (const token of autocomplete.reverse()) {
      if (token === "address-line1") return "addressLine1";
      if (token === "address-line2") return "addressLine2";
      if (token === "street-address") return "streetAddress";
      if (token === "address-level2") return "locality";
      if (token === "address-level1") return "administrativeArea";
      if (token === "postal-code") return "postalCode";
      if (token === "country" || token === "country-name") return "country";
    }

    const text = semanticText(entry);
    // "City (required)" is a city; "State* State*" (a label read twice) a state.
    const names = [entry?.userLabel, entry?.accessibleName, entry?.label, entry?.placeholder]
      .flatMap(labelForms)
      .map((value) => value.replace(/(?:^| )(?:required|optional)(?= |$)/g, "").replace(/\s+/g, " ").trim().replace(/^(.+) \1$/, "$1"))
      .filter(Boolean);
    const machineNames = [entry?.name, entry?.id].filter((value) => value && !looksGenerated(value)).map(normalize);
    // The last segment of a name like "Form$_mailingAddress$_city" says what the field is.
    const machineTails = [entry?.name, entry?.id]
      .filter((value) => value && !looksGenerated(value))
      .map((value) => normalize(String(value).split(/[$.:[\]]|<>|__/).filter((part) => part.replace(/_/g, "")).pop()))
      .filter(Boolean);
    const hasExactName = (...values) => names.some((name) => values.includes(name));
    const hasExactTail = (...values) => !names.length && machineTails.some((tail) => values.includes(tail));
    // A label outranks the machine name; the name speaks only for unlabeled fields.
    const ownText = names.length ? names.join(" ") : machineTails.join(" ");
    const ownNames = names.join(" ");
    const hasLine2Name = names.some((name) => /^(?:address line 2|address ?2|street ?2|(?:apartment|apt|suite|unit|building)(?: (?:apartment|apt|suite|unit|building|floor|or|number|no|optional|etc))*)$/.test(name))
      || /(?:^| )(?:(?:street )?address (?:line )?(?:2|two)|street (?:address )?(?:line )?2|second address line)(?: |$)/.test(ownNames);
    // Machine names often prefix the part ("BillingAddress2", "addrLine2",
    // "address[street2]"), but only count when the label doesn't say otherwise:
    // sites reuse "address2" for a Company field or a second email.
    const labelAllowsLine = !ownNames || /(?:^| )(?:address|addr|street|line|apt|apartment|suite|unit|building|floor)\d?(?: |$)/.test(ownNames);
    const hasLine2MachineName = labelAllowsLine && machineTails.some((name) => /(?:^| |[a-z])(?:address ?(?:line ?)?2|addr ?line ?2|street ?(?:line ?)?2|line ?two)$/.test(name));
    const hasLaterLineName = /(?:^| )(?:address line [3-9]|address [3-9]|street (?:address )?(?:line )?[3-9]|third address line)(?: |$)/.test(ownNames)
      || (labelAllowsLine && machineTails.some((name) => /(?:^| |[a-z])(?:address ?(?:line ?)?[3-9]|addr ?line ?[3-9]|street ?(?:line ?)?[3-9]|line ?three)$/.test(name)));
    if (/(?:^| )(?:email|e mail|ip|internet|web|website) address/.test(text)) return "";
    if (hasLaterLineName) return "addressLine3";
    if (hasLine2Name || hasLine2MachineName) return "addressLine2";
    // The field's own words only: a "Mailing address" heading covers city and ZIP too.
    if (/(?:^| )(?:address line 1|address ?1|street address|mailing address|(?:house )?number and street|street and (?:house )?number|(?:residential|residence|permanent|current) address|address of residence)(?: |$)/.test(ownText)) return "addressLine1";
    // A field labeled only "Address" is the street line, or the whole street in a text area.
    if (hasExactName("address", "street", "home address", "street line", "shipping address", "billing address") || hasExactTail("address", "street")) return entry?.kind === "textarea" ? "streetAddress" : "addressLine1";
    // "City / State / Zip" over a row of boxes names the city box first.
    if (/^(?:city|town)(?: |$)/.test(ownNames) && /(?:^| )(?:state|province|zip|postal code)(?: |$)/.test(ownNames)) return "locality";
    // The four-digit ZIP+4 box, which Umete has no value for.
    if (/(?:^| )(?:zip|zip code|zipcode|postal code)\d?(?: |$)|zipcode/.test(`${ownNames} ${machineNames.join(" ")}`)
        && /(?:^| )(?:ext|extn|extension|suffix|plus 4|4)(?: |$)|zip4|zipcode ext/.test(`${ownNames} ${machineNames.join(" ")}`)) return "postalCodeSuffix";
    if (/(?:^| )(?:postal code|postcode|post code|zip|zip code)(?: |$)/.test(text)) return "postalCode";
    // "Town / City", "Suburb/City", "City or APO/FPO" (US military mail).
    if (names.some((name) => /^(?:city|town|suburb|locality)(?: (?:or )?(?:city|town|suburb|locality|apo|fpo|dpo))*$/.test(name))
        || hasExactTail("city", "town") || /(?:^| )(?:address city|shipping city|billing city)(?: |$)/.test(text)) return "locality";
    if (names.some((name) => /^(?:state|province|prefecture|region|territory)(?: (?:or )?(?:state|province|prefecture|region|territory))*$/.test(name))
        || hasExactTail("state", "province") || /(?:^| )(?:address|shipping|billing) (?:state|province|prefecture|region)(?: |$)/.test(text)) return "administrativeArea";
    if (hasExactName("country", "country region") || hasExactTail("country")
        || /(?:^| )(?:address|shipping|billing) country(?: |$)/.test(text)
        || /(?:^| )(?:country|region) of residence|residence (?:country|region)(?: |$)/.test(text)) {
      return "country";
    }
    return "";
  }

  const NAME_PARTS = ["given", "family", "middle", "full"];
  const READING_PARTS = ["givenReading", "familyReading", "fullReading"];
  const READING_RE = /(?:^| )(?:reading|furigana|kana)(?: |$)/;

  // A name box's labels, without "required" or "optional" ("お名前（必須）").
  function nameLabels(entry) {
    return [entry?.userLabel, entry?.accessibleName, entry?.label, entry?.placeholder]
      .flatMap(labelForms)
      .map((label) => label.replace(/(?:^| )(?:required|optional)(?= |$)/g, " ").replace(/\s+/g, " ").trim())
      .filter(Boolean);
  }

  function isReadingPart(part) {
    return READING_PARTS.includes(part);
  }

  // A name box's part: "given", "family", "middle", "full", or, for a box that
  // asks for a name's kana reading (セイ, メイ, フリガナ, 姓（カナ）),
  // "givenReading", "familyReading", or "fullReading". A reading box is only
  // ever filled with a saved reading, never with the name itself.
  function nameFieldPart(entry) {
    if ([...NAME_PARTS, ...READING_PARTS].includes(entry?.namePart)) return entry.namePart;
    const labels = nameLabels(entry);
    if (!labels.some((label) => READING_RE.test(label))) return plainNamePart(entry);
    const part = plainNamePart(entry);
    if (part === "given" || part === "family" || part === "full") return `${part}Reading`;
    // "フリガナ" on its own is the whole name's reading; "会社名フリガナ" or
    // "住所（フリガナ）" is something else's.
    // Whole labels only: "会社名フリガナ" without its kanji would read "フリガナ".
    const whole = [entry?.userLabel, entry?.accessibleName, entry?.label, entry?.placeholder].map(normalize).filter(Boolean);
    const others = whole.map((label) => label.split(" ").filter((word) => !/^(?:reading|furigana|kana|name|full|required|optional|confirm)$/.test(word)));
    return !part && others.some((words) => !words.length) ? "fullReading" : "";
  }

  function plainNamePart(entry) {
    // Set by the page reader when the label alone doesn't tell ("Name" before "Surname").
    if (NAME_PARTS.includes(entry?.namePart)) return entry.namePart;
    const autocomplete = String(entry?.autocomplete || "").toLowerCase().split(/\s+/);
    if (autocomplete.includes("username") || autocomplete.includes("nickname") || autocomplete.includes("organization")) return "";
    if (autocomplete.includes("given-name")) return "given";
    if (autocomplete.includes("family-name")) return "family";
    if (autocomplete.includes("additional-name")) return "middle";
    if (autocomplete.includes("cc-name") || autocomplete.includes("name")) return "full";

    const labels = nameLabels(entry);
    // Each label is read on its own: joined, "Name (first and last)" twice
    // would read "…first and last name first…".
    const anyLabel = (re) => labels.some((label) => re.test(label));
    if (anyLabel(/(?:^| )(?:user ?name|login|company|business|organization|file|display|middle)(?: |$)/)) return "";
    if (anyLabel(/(?:^| )first (?:and|&) last(?: |$)/)) return "full";
    if (anyLabel(/(?:^| )(?:first name|given name|forename)(?: |$)/) || labels.some((label) => label === "first" || label === "given")) return "given";
    if (anyLabel(/(?:^| )(?:last name|family name|surname)(?: |$)/) || labels.some((label) => label === "last" || label === "family" || label === "surname")) return "family";
    if (anyLabel(/(?:^| )(?:full name|complete name|legal name|passenger name|traveler name|cardholder name|name on card)(?: |$)/)) return "full";
    if (labels.some((label) => label === "name" || label === "your name")) {
      // Sites label a first-name box just "Name" and say so in its name ("dnrfirst").
      const machine = [entry?.name, entry?.id].filter((value) => value && !looksGenerated(value)).join(" ").toLowerCase();
      if (/first|given|fname|forename/.test(machine)) return "given";
      if (/last|surname|family|lname/.test(machine)) return "family";
      return "full";
    }
    return "";
  }

  function namePartValue(entry) {
    return typeof entry?.value === "string" ? entry.value.trim() : "";
  }

  const CJK_TEXT_RE = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;

  // The writing a name box wants: "latin" for a romanized box (ローマ字, 英字,
  // 영문) or an English label, "cjk" for a Japanese or Korean label.
  function wantedNameScript(field) {
    const labels = [field?.userLabel, field?.accessibleName, field?.label, field?.placeholder].filter(Boolean);
    if (labels.some((label) => /(?:^| )romaji(?: |$)/.test(normalize(label)))) return "romaji";
    return labels.some((label) => CJK_TEXT_RE.test(label)) ? "cjk" : "latin";
  }

  function pickNamePart(savedEntries, field, part) {
    let candidates = (savedEntries || []).filter((entry) => nameFieldPart(entry) === part && namePartValue(entry));
    // With "山田" and "Yamada" both saved, a Japanese box takes the kanji and
    // an English one the Latin spelling. A romanized box never takes kanji.
    const wanted = isReadingPart(part) ? "" : wantedNameScript(field);
    if (wanted) {
      const isCJK = (entry) => CJK_TEXT_RE.test(namePartValue(entry));
      const same = candidates.filter((entry) => (wanted === "cjk") === isCJK(entry));
      if (wanted === "romaji" || same.length) candidates = same;
    }
    if (candidates.length === 1) return candidates[0];
    if (!candidates.length) return null;
    const fieldContext = contextText(field);
    let best = null;
    let bestScore = -1;
    let tied = false;
    for (const candidate of candidates) {
      const candidateScore = overlap(contextText(candidate), fieldContext) * 40 + overlap(nameText(candidate), nameText(field));
      if (candidateScore > bestScore) {
        best = candidate;
        bestScore = candidateScore;
        tied = false;
      } else if (candidateScore === bestScore) {
        tied = true;
      }
    }
    return tied ? null : best;
  }

  function familyNameFirst(given, family) {
    if (/[\u3000-\u9fff\uac00-\ud7af]/.test(`${given}${family}`)) return true;
    const language = typeof navigator !== "undefined" ? String(navigator.language || "").toLowerCase() : "";
    return /^(?:ja|zh|ko)(?:-|_|$)/.test(language);
  }

  // Half-width katakana for each full-width one, built from what NFKC maps
  // each half-width character (and voiced pair, ｶﾞ) to.
  let halfWidthKana = null;

  function toHalfWidthKana(text) {
    if (!halfWidthKana) {
      halfWidthKana = new Map();
      for (let code = 0xff61; code <= 0xff9f; code += 1) {
        const half = String.fromCharCode(code);
        halfWidthKana.set(half.normalize("NFKC"), half);
        for (const mark of ["\uff9e", "\uff9f"]) {
          const full = (half + mark).normalize("NFKC");
          if (full.length === 1) halfWidthKana.set(full, half + mark);
        }
      }
      halfWidthKana.set("\u3000", " ");
    }
    return [...text].map((character) => halfWidthKana.get(character) || character).join("");
  }

  function shiftKana(text, from, to, offset) {
    return [...text].map((character) => {
      const code = character.charCodeAt(0);
      return code >= from && code <= to ? String.fromCharCode(code + offset) : character;
    }).join("");
  }

  // A saved reading, written the way the box asks: hiragana for ふりがな or
  // よみがな, half-width for 半角, katakana otherwise (フリガナ, セイ, カナ).
  function readingForField(value, field) {
    const label = [field?.userLabel, field?.accessibleName, field?.label, field?.placeholder].filter(Boolean).join(" ").normalize("NFKC");
    const katakana = shiftKana(String(value ?? ""), 0x3041, 0x3096, 0x60);
    if (/半角/.test(label)) return toHalfWidthKana(katakana);
    if (/ふりがな|よみがな|ひらがな|(?:^|[^\u3041-\u309f])(?:せい|めい)(?:[^\u3041-\u309f]|$)/.test(label)) return shiftKana(katakana, 0x30a1, 0x30f6, -0x60);
    return katakana;
  }

  function withReadingForField(saved, field) {
    const value = readingForField(namePartValue(saved), field);
    return value === saved.value ? saved : { ...saved, value };
  }

  function composedFullName(savedEntries, field) {
    const reading = nameFieldPart(field) === "fullReading";
    const given = pickNamePart(savedEntries, field, reading ? "givenReading" : "given");
    const family = pickNamePart(savedEntries, field, reading ? "familyReading" : "family");
    const givenValue = namePartValue(given);
    const familyValue = namePartValue(family);
    if (!givenValue || !familyValue) return null;
    if (reading) {
      return {
        accessibleName: "Full name reading",
        kind: field?.kind || "text",
        inputType: field?.inputType || "text",
        value: readingForField(`${familyValue} ${givenValue}`, field)
      };
    }
    const middle = namePartValue(pickNamePart(savedEntries, field, "middle"));
    const parts = familyNameFirst(givenValue, familyValue)
      ? [familyValue, givenValue]
      : [givenValue, middle, familyValue].filter(Boolean);
    return {
      accessibleName: "Full name",
      kind: field?.kind || "text",
      inputType: field?.inputType || "text",
      value: parts.join(" ")
    };
  }

  function addressValue(saved, field) {
    const address = saved?.value;
    if (!address || typeof address !== "object" || Array.isArray(address)) return "";
    const part = typeof field === "string" ? field : addressFieldPart(field);
    if (part === "streetAddress") return [address.addressLine1, address.addressLine2].filter(Boolean).join("\n");
    if (part === "country") return address.countryName || address.countryCode || "";
    return typeof address[part] === "string" ? address[part] : "";
  }

  // For the AI step, which is asked about the fields local matching didn't
  // recognize: a saved address as one choice per part, so "Código Postal" or
  // "Town" can still get its ZIP code or city. A choice is named for the part
  // and nothing else. The AI is told that there's a city to place, never which
  // city, nor what the person calls the address.
  const ADDRESS_PART_NAMES = [
    ["addressLine1", "Street address, line 1 (house number and street together)"],
    ["addressLine2", "Address line 2 (apartment, suite, unit)"],
    ["locality", "City"],
    ["administrativeArea", "State, province, or prefecture"],
    ["postalCode", "ZIP or postal code"],
    // A country menu also asks for nationality, birthplace, or where a
    // document was issued, which the address doesn't say.
    ["country", "Country of the address (not nationality, birthplace, or a document's country)"]
  ];

  function addressParts(saved) {
    return ADDRESS_PART_NAMES.filter(([part]) => addressValue(saved, part)).map(([part, name]) => ({
      part,
      entry: {
        answerType: "addressPart",
        addressPart: part,
        accessibleName: name,
        label: name,
        group: "Saved address",
        kind: "text",
        inputType: "text",
        // The whole address, for the page to fill the part from; it stays there.
        value: saved.value
      }
    }));
  }

  // Contacts are aggregate answers (doctors, emergency contacts) whose parts fill
  // fields that name the contact: "Cardiologist phone", "Emergency contact name".
  const CONTACT_PARTS = ["name", "role", "phone", "fax", "email", "organization", "address"];
  const DOCTOR_WORDS = "physicians?|doctors?|pcp|primary care|family (?:doctor|physician|medicine|practice)|general practitioner|gp|specialists?|cardiologist|dentist|orthodontist|p(?:a)?ediatrician|referring (?:provider|physician|doctor)|surgeon|psychiatrist|psychologist|therapist|ophthalmologist|optometrist|dermatologist|neurologist|oncologist|obstetrician|gynecologist|ob ?gyn|endocrinologist|orthop(?:a)?edi(?:st|c)|urologist|allergist|rheumatologist|gastroenterologist|pulmonologist|nephrologist|hematologist|podiatrist|chiropractor|internist|nurse practitioner|(?:health ?care|medical|care) provider";
  const EMERGENCY_WORDS = "emergency contacts?|next of kin|in case of emergency|ice contact|emergency person|emergency notification";
  const DOCTOR_OWN_RE = new RegExp(`(?:^| )(?:${DOCTOR_WORDS}|dr)(?= |$)`);
  const DOCTOR_CONTEXT_RE = new RegExp(`(?:^| )(?:${DOCTOR_WORDS})(?= |$)`);
  const EMERGENCY_OWN_RE = new RegExp(`(?:^| )(?:${EMERGENCY_WORDS}|emergency)(?= |$)`);
  const EMERGENCY_CONTEXT_RE = new RegExp(`(?:^| )(?:${EMERGENCY_WORDS})(?= |$)`);
  const CONTACT_SELF_RE = /(?:^| )(?:your|you|my|me|self|own|patient s?|applicant s?|member s?)(?= |$)/;
  const CONTACT_EXCLUDED_RE = /(?:^| )(?:license|licence|npi|dea|id|identifier|password|insurance|insurer|policy|plan|visits?|dates?|dob|birth|appointments?|how many|number of|reasons?|notes?|comments?|history|conditions?|medications?|allerg(?:y|ies)|room|diagnosis|referral date)(?= |$)/;
  const CONTACT_NAME_QUALIFIERS = new Set([
    "primary", "secondary", "alternate", "alternative", "first", "second", "1", "2", "3", "current", "your",
    "patient", "patients", "s", "information", "info", "details", "contact", "person", "who", "is", "main",
    "regular", "preferred", "treating", "attending", "name", "full", "complete"
  ]);
  const SPECIALTIES = [
    ["primary care", "pcp", "family doctor", "family physician", "family medicine", "family practice", "general practitioner", "gp", "general practice", "general physician", "internist", "internal medicine", "primary physician", "primary doctor", "primary provider", "regular doctor", "main doctor"],
    ["cardiologist", "cardiology", "heart doctor"],
    ["dentist", "dental", "dentistry", "orthodontist", "orthodontics"],
    ["dermatologist", "dermatology"],
    ["ophthalmologist", "ophthalmology", "eye doctor", "optometrist", "optometry"],
    ["ob gyn", "obgyn", "obstetrician", "gynecologist", "gynecology", "obstetrics"],
    ["pediatrician", "paediatrician", "pediatrics", "paediatrics"],
    ["psychiatrist", "psychiatry"],
    ["psychologist", "psychology", "therapist", "counselor", "counsellor", "mental health"],
    ["neurologist", "neurology"],
    ["oncologist", "oncology"],
    ["endocrinologist", "endocrinology"],
    ["orthopedist", "orthopaedist", "orthopedic", "orthopaedic", "orthopedics", "orthopaedics"],
    ["urologist", "urology"],
    ["allergist", "allergy", "immunologist"],
    ["rheumatologist", "rheumatology"],
    ["gastroenterologist", "gastroenterology"],
    ["pulmonologist", "pulmonology"],
    ["nephrologist", "nephrology"],
    ["hematologist", "hematology"],
    ["podiatrist", "podiatry"],
    ["chiropractor", "chiropractic"],
    ["surgeon", "surgery", "surgical"]
  ];

  function specialtyIndex(text) {
    const padded = ` ${normalize(text)} `;
    return SPECIALTIES.findIndex((group) => group.some((term) => padded.includes(` ${term} `)));
  }

  function contactOwnText(entry) {
    const machine = [entry?.name, entry?.id].filter((value) => value && !looksGenerated(value));
    return normalize([entry?.userLabel, entry?.accessibleName, entry?.label, ...machine].filter(Boolean).join(" "));
  }

  function stripMatches(text, re) {
    let result = ` ${text} `;
    const global = new RegExp(re.source, "g");
    let previous;
    do {
      previous = result;
      result = result.replace(global, " ");
    } while (result !== previous);
    return result.trim();
  }

  function contactPartIn(text, category, fromContext) {
    const padded = ` ${text} `;
    if (/ fax /.test(padded)) return "fax";
    if (/ e ?mail /.test(padded)) return "email";
    if (/ (?:phone|telephone|tel|mobile|cell|number) /.test(padded)) return "phone";
    if (/ (?:relationship|relation|relation to|relationship to) /.test(padded)) return "role";
    if (/ (?:specialty|speciality|specialization|specialisation|type of (?:doctor|physician|provider|practice)) /.test(padded)) return "role";
    if (/ (?:address|street|location) /.test(padded)) return "address";
    if (/ (?:practice|clinic|office|hospital|facility|group|organization|organisation|employer|company|workplace) /.test(padded)) return "organization";
    if (/ (?:first|given) name /.test(padded)) return "givenName";
    if (/ (?:last|family) name | surname /.test(padded)) return "familyName";
    if (/ name /.test(padded)) return "name";
    if (fromContext) return "";
    const leftover = stripMatches(text, category === "doctor" ? DOCTOR_OWN_RE : EMERGENCY_OWN_RE).split(/\s+/).filter(Boolean);
    return leftover.every((token) => CONTACT_NAME_QUALIFIERS.has(token) || specialtyIndex(token) >= 0) ? "name" : "";
  }

  function contactOrdinal(text) {
    const padded = ` ${text} `;
    if (/ (?:third|3|3rd) /.test(padded)) return 2;
    if (/ (?:secondary|alternate|alternative|second|2|2nd|backup|additional|other|another|specialists?) /.test(padded)) return 1;
    if (/ (?:primary|first|1|1st|main) /.test(padded)) return 0;
    return -1;
  }

  function contactFieldInfo(entry) {
    if (!entry || typeof entry !== "object") return null;
    const own = contactOwnText(entry);
    if (!own) return null;
    const padded = ` ${own} `;
    if (CONTACT_EXCLUDED_RE.test(padded) && !/ (?:phone|fax|contact) number /.test(padded)) return null;
    let category = EMERGENCY_OWN_RE.test(padded) ? "emergencyContact" : DOCTOR_OWN_RE.test(padded) ? "doctor" : "";
    let fromContext = false;
    if (!category) {
      if (CONTACT_SELF_RE.test(padded)) return null;
      const context = normalize(contextText(entry));
      category = EMERGENCY_CONTEXT_RE.test(context) ? "emergencyContact" : DOCTOR_CONTEXT_RE.test(context) ? "doctor" : "";
      fromContext = true;
    }
    if (!category) return null;
    const part = contactPartIn(own, category, fromContext);
    if (!part) return null;
    const text = normalize(`${own} ${contextText(entry)}`);
    const specialty = category === "doctor" ? specialtyIndex(text) : -1;
    const ordinalText = category === "doctor" ? stripMatches(text, /(?:^| )primary (?:care|physician|doctor|provider)(?= |$)/) : text;
    return { category, part, specialty, ordinal: contactOrdinal(ordinalText), text };
  }

  function contactObject(saved) {
    const contact = saved?.value;
    return contact && typeof contact === "object" && !Array.isArray(contact) ? contact : null;
  }

  function contactCategory(saved) {
    return typeof contactObject(saved)?.category === "string" ? contactObject(saved).category : "";
  }

  function contactRole(saved) {
    return typeof contactObject(saved)?.role === "string" ? contactObject(saved).role : "";
  }

  function contactValue(saved, field) {
    const contact = contactObject(saved);
    if (!contact) return "";
    const part = typeof field === "string" ? field : contactFieldInfo(field)?.part;
    if (!part) return "";
    if (part === "givenName" || part === "familyName") {
      const words = String(contact.name || "").trim()
        .replace(/^(?:dr|doctor|mr|mrs|ms|miss|mx|prof)\.?\s+/i, "")
        .replace(/,.*$/, "")
        .split(/\s+/).filter(Boolean);
      if (words.length < 2) return part === "familyName" ? (words[0] || "") : "";
      return part === "givenName" ? words.slice(0, -1).join(" ") : words[words.length - 1];
    }
    return typeof contact[part] === "string" ? contact[part].trim() : "";
  }

  function pickContact(contacts, info) {
    const withPart = (list) => list.filter((entry) => contactValue(entry, info.part));
    const roleMatches = withPart(contacts.filter((entry) => contactRole(entry) && overlap(contactRole(entry), info.text) > 0));
    if (info.category === "doctor") {
      if (info.specialty >= 0) return withPart(contacts.filter((entry) => specialtyIndex(contactRole(entry)) === info.specialty))[0] || null;
      if (roleMatches.length === 1) return roleMatches[0];
      const primary = contacts.filter((entry) => specialtyIndex(contactRole(entry)) === 0);
      if (info.ordinal >= 1) return withPart(contacts.filter((entry) => specialtyIndex(contactRole(entry)) !== 0))[info.ordinal - 1] || null;
      if (primary.length === 1 && contactValue(primary[0], info.part)) return primary[0];
      const available = withPart(contacts);
      return available.length === 1 ? available[0] : null;
    }
    if (roleMatches.length === 1) return roleMatches[0];
    if (info.ordinal >= 0) return contacts[info.ordinal] && contactValue(contacts[info.ordinal], info.part) ? contacts[info.ordinal] : null;
    return withPart(contacts)[0] || null;
  }

  // The AI sees a contact by its category, role, and number only, never its label,
  // which defaults to the person's name. `number` tells apart two contacts of the
  // same category ("Doctor 2"); pass it only when there is more than one.
  function contactParts(saved, number) {
    const category = contactCategory(saved);
    const heading = `${category === "doctor" ? "Doctor" : "Emergency contact"}${number ? ` ${number}` : ""}`;
    const base = [heading, contactRole(saved)].filter(Boolean).join(", ");
    return CONTACT_PARTS.filter((part) => contactValue(saved, part)).map((part) => {
      const title = part === "role" ? (category === "doctor" ? "specialty" : "relationship") : part;
      const name = `${base} ${title}`;
      return {
        part,
        entry: {
          accessibleName: name,
          label: name,
          kind: "text",
          inputType: part === "phone" || part === "fax" ? "tel" : part === "email" ? "email" : "text",
          value: contactValue(saved, part)
        }
      };
    });
  }

  // A passport is an aggregate answer: its number, issuing country, nationality,
  // and issue and expiration dates ("yyyy-mm-dd") each fill their own field.
  const PASSPORT_CONTEXT_RE = /(?:^| )(?:passports?|international documents?|travel documents?)(?: |$)/;
  const EXPIRATION_RE = /(?:^| )(?:expir(?:y|ation|es?|ing)?|exp|valid (?:to|until|thru|through))(?: |$)/;
  const ISSUE_RE = /(?:^| )(?:issue|issued|issuance|issuing)(?: |$)/;
  const BIRTH_RE = /(?:^| )(?:birth ?day|birth ?date|date of birth|d o b|dob)(?: |$)/;

  function passportFieldPart(entry) {
    if (!entry || typeof entry !== "object" || entry.kind === "checkbox" || entry.kind === "radio") return "";
    const machine = [entry.name, entry.id].filter((value) => value && !looksGenerated(value));
    const names = [entry.userLabel, entry.accessibleName, entry.label, entry.placeholder].map(withoutConfirmation).filter(Boolean);
    const own = names.length ? names.join(" ") : withoutConfirmation(machine.join(" "));
    // Not the form's title: a "Passport application" form has a home address too.
    const context = normalize([entry.group, entry.section, ...(entry.tableHeaders || [])].filter(Boolean).join(" "));
    const ownPassport = PASSPORT_CONTEXT_RE.test(own) || /(?:^| )passport/.test(normalize(machine.join(" ")));
    const inPassport = ownPassport || PASSPORT_CONTEXT_RE.test(context);
    if (!inPassport) {
      // Nationality is the same anywhere; everything else needs a passport nearby.
      return /(?:^| )(?:nationality|citizenship|country of citizenship|citizen of)(?: |$)/.test(own) ? "nationality" : "";
    }
    if (/(?:^| )(?:nationality|citizenship|citizen of)(?: |$)/.test(own)) return "nationality";
    if (/(?:^| )(?:issuing (?:country|state|nation)|country (?:of issue|of issuance|issued|issuing)|issued (?:by|in)(?: country)?|passport country|country of passport)(?: |$)/.test(own)
        || (!ownPassport && /^(?:country|country region|country of issue)$/.test(own))) return "issuingCountry";
    // A document date reads as one from its own words or the label over its run
    // ("Expiration date" above "month", "day", "year"). A birth date never does;
    // American's "day of birth month" is a day, whatever date it's under.
    const dateText = normalize(`${own} ${entry.group || ""}`);
    const isDate = semanticCategory(entry) === "document-date" || /(?:^| )(?:date|month|day|year|mm|dd|yyyy|yy)(?: |$)/.test(dateText);
    if (isDate) {
      if (BIRTH_RE.test(own.replace(/(?:^| )day of birth month(?= |$)/, " "))) return "";
      if (EXPIRATION_RE.test(dateText)) return "expirationDate";
      if (ISSUE_RE.test(dateText)) return "issueDate";
      return "";
    }
    if (entry.kind === "select") return "";
    if (/(?:^| )(?:passport (?:number|no|num|nr|#)|passport|document (?:number|no)|number|no)(?: |$)/.test(own)
        && !/(?:^| )(?:phone|telephone|mobile|fax|frequent|loyalty|member|redress|known traveler|ktn|visa|card|license|licence)(?: |$)/.test(own)) return "number";
    return "";
  }

  function passportObject(saved) {
    const passport = saved?.value;
    return passport && typeof passport === "object" && !Array.isArray(passport) ? passport : null;
  }

  function passportValue(saved, field) {
    const passport = passportObject(saved);
    if (!passport) return "";
    const part = typeof field === "string" ? field : passportFieldPart(field);
    const text = (key) => typeof passport[key] === "string" ? passport[key].trim() : "";
    if (part === "issuingCountry") return text("issuingCountryName") || text("issuingCountryCode");
    if (part === "nationality") return text("nationalityName") || text("nationalityCode");
    if (["number", "issueDate", "expirationDate"].includes(part)) return text(part);
    return "";
  }

  // The country code and name for a passport's country part, for menus that
  // list either.
  function passportCountry(saved, part) {
    const passport = passportObject(saved);
    if (!passport) return null;
    const prefix = part === "issuingCountry" ? "issuingCountry" : part === "nationality" ? "nationality" : "";
    if (!prefix) return null;
    const code = typeof passport[`${prefix}Code`] === "string" ? passport[`${prefix}Code`].trim() : "";
    const name = typeof passport[`${prefix}Name`] === "string" ? passport[`${prefix}Name`].trim() : "";
    return code || name ? { code, name } : null;
  }

  // "Owner of Phone", "Phone holder", "Name of phone owner": these ask for a
  // person, not a number. Only the field's own label is checked, because the
  // surrounding group (often "Phone No.") would otherwise look like a number.
  function isPhoneOwnerField(entry) {
    const own = ` ${normalize([nameText(entry), entry?.label, entry?.placeholder].filter(Boolean).join(" "))} `;
    if (!/ (?:phone|telephone|tel|mobile|cell) /.test(own)) return false;
    if (!/ (?:owner|holder|subscriber|user|name|owner s) /.test(own)) return false;
    return !/ (?:number|no|num|nr|#|digits) /.test(own);
  }

  function semanticCategory(entry) {
    const text = semanticText(entry);
    if (addressFieldPart(entry)) return "address";
    // Only the field's own name counts here: a "Contact phone and email" heading
    // shouldn't make every field under it an email field.
    const own = normalize([nameText(entry), entry?.label, entry?.name, entry?.id, entry?.autocomplete, entry?.placeholder].filter(Boolean).join(" "));
    if (entry?.inputType === "email" || /(?:^| )(?:email|e mail)(?: |$)/.test(own)) return "email";
    if (/(?:^| )(?:country (?:phone )?code|phone country|calling code|dial code|international code|country dialing)(?: |$)/.test(text)) return "phone";
    if (/(?:^| )(?:ext|extension)(?: |$)/.test(own)) return "phone-extension";
    if (isPhoneOwnerField(entry)) return "phone-owner";
    // Numbered boxes count too ("dayPhone1"), as does an area code box.
    if (/(?:^| )(?:phone|telephone|tel|mobile|cell)\d?(?: |$)|(?:^| )area code(?: |$)/.test(text)) return "phone";
    if (/(?:^| )(?:gender|sex)(?: |$)/.test(text)) return "gender";
    if (/(?:^| )(?:expir(?:y|ation)|expires?|valid (?:to|until)|issue date|issued (?:on|date))(?= |$)/.test(text)) return "document-date";
    if (/(?:^| )(?:birth ?day|birth ?date|date of birth|d o b)(?: |$)/.test(text) || /^bday(?:-(?:month|day|year))?$/.test(entry?.autocomplete || "")) return "date";
    if (/(?:^| )(?:month|mm|day|dd|year|yyyy|yy)(?: |$)/.test(text) && (entry?.inputType === "date" || entry?.inputType === "number" || entry?.kind === "select") && !/(?:^| )(?:documents?|passport|visa)(?: |$)/.test(text)) return "date";
    if (/(?:^| )(?:documents?|doc|frequent flyer|mileage|loyalty|member(?:ship)?|account|redress|known traveler|ktn|pass id|passport|license|identification|traveler number)(?: |$)/.test(text)) return "identifier";
    return "";
  }

  const VALID_TYPES = new Set(["address", "contact", "date", "gender", "passport", "phone"]);
  const FIELD_CATEGORIES = { date: "date", gender: "gender", phone: "phone" };

  function answerType(entry) {
    const explicit = typeof entry?.answerType === "string" ? entry.answerType : "";
    if (VALID_TYPES.has(explicit)) return explicit;
    const detected = semanticCategory(entry);
    return FIELD_CATEGORIES[detected] || "";
  }

  function compatible(saved, field) {
    if (!saved || !field) return false;
    const savedType = answerType(saved);
    const fieldCategory = semanticCategory(field);
    const fieldContact = contactFieldInfo(field);
    if (savedType === "contact") {
      return Boolean(fieldContact) && field.kind !== "checkbox" && fieldContact.category === contactCategory(saved) && Boolean(contactValue(saved, fieldContact.part));
    }
    if ((fieldContact?.category || "") !== (contactFieldInfo(saved)?.category || "")) return false;
    if (savedType === "passport") return Boolean(passportValue(saved, field));
    if (savedType === "address") return fieldCategory === "address" && Boolean(addressValue(saved, field));
    // A remembered street line never fills line 2, and so on.
    const savedPart = addressFieldPart(saved);
    const fieldPart = fieldCategory === "address" ? addressFieldPart(field) : "";
    if (savedPart && fieldPart && !sameAddressPart(savedPart, fieldPart)) return false;
    // A remembered ZIP code only fills a field that asks for one: sharing the word
    // "code" doesn't make a coupon, captcha, or verification code a ZIP code.
    if (savedPart === "postalCode" && !fieldPart) return false;
    // A kana reading only fills the same reading's box, and a reading box only
    // takes that reading: never the name in kanji, nor another answer.
    const savedNamePart = nameFieldPart(saved);
    const fieldNamePart = nameFieldPart(field);
    if ((isReadingPart(savedNamePart) || isReadingPart(fieldNamePart)) && savedNamePart !== fieldNamePart) return false;
    // A romanized name box (ローマ字, 英字, 영문) never takes kanji or Hangul.
    if (fieldNamePart && wantedNameScript(field) === "romaji" && CJK_TEXT_RE.test(String(saved.value ?? ""))) return false;
    // A person's name never goes into a field for a company, business, username,
    // or login: "Company Name" shares "name" with "First name" but isn't one.
    if (["given", "family", "middle", "full"].includes(nameFieldPart(saved))
        && /(?:^| )(?:company|business|organi[sz]ation|user ?name|login|display name|file name)(?: |$)/.test(normalize([nameText(field), field.label, field.placeholder].filter(Boolean).join(" ")))) return false;
    // An email address never goes into a field asking for a street address.
    if (fieldCategory !== "email" && semanticCategory(saved) === "email"
        && /(?:^| )address(?: |$)/.test(normalize([nameText(field), field.label, field.placeholder].filter(Boolean).join(" ")))) return false;
    if (savedType && field.kind === "radio") {
      if (savedType === "gender") {
        const text = normalize([field.accessibleName, field.label, field.group, field.name, field.value].filter(Boolean).join(" "));
        return /(?:^| )(?:female|male|woman|man|non ?binary|gender|sex|mr|mrs|ms|miss|mx)(?: |$)/.test(text);
      }
      return false;
    }
    if (saved.kind !== field.kind) {
      const fieldText = semanticText(field);
      const callingCode = /(?:^| )(?:country (?:phone )?code|phone country|calling code|dial code|international code|country dialing)(?: |$)/.test(fieldText);
      const datePart = /(?:^| )(?:month|mm|day|dd|year|yyyy|yy)(?: |$)/.test(fieldText);
      const crossKind = (savedType === "gender")
        || sameAddressPartInTextOrMenu(saved, field)
        || (savedType === "address" && fieldCategory === "address")
        || (savedType === "date" && (fieldCategory === "date" || datePart))
        || (savedType === "phone" && callingCode);
      if (!crossKind) return false;
    }
    if (savedType) {
      if (fieldCategory === "identifier" || fieldCategory === "document-date") return false;
      if (!fieldCategory) return false;
      return savedType === fieldCategory;
    }
    const savedCategory = semanticCategory(saved);
    return !(savedCategory && fieldCategory && savedCategory !== fieldCategory);
  }

  // The same part of an address fills a menu or a text box alike: a state
  // remembered from a menu ("California") goes into a State text box too.
  function sameAddressPartInTextOrMenu(saved, field) {
    const savedPart = addressFieldPart(saved);
    const fieldPart = semanticCategory(field) === "address" ? addressFieldPart(field) : "";
    return Boolean(savedPart && fieldPart && sameAddressPart(savedPart, fieldPart))
      && [saved.kind, field.kind].every((kind) => kind === "text" || kind === "select");
  }

  function sameAddressPart(left, right) {
    if (left === right) return true;
    const street = new Set(["addressLine1", "streetAddress"]);
    return street.has(left) && street.has(right);
  }

  function score(saved, field) {
    const savedType = answerType(saved);
    if (savedType === "contact" || savedType === "passport" || !compatible(saved, field)) return -Infinity;
    if (saved.inputType && field.inputType && saved.inputType !== field.inputType) {
      const compatibleTextTypes = new Set(["", "email", "search", "tel", "text", "url"]);
      const compatibleTextInput = compatibleTextTypes.has(saved.inputType) && compatibleTextTypes.has(field.inputType);
      if (!savedType && !compatibleTextInput && !sameAddressPartInTextOrMenu(saved, field)) return -Infinity;
    }

    let total = 0;
    if (saved.autocomplete && saved.autocomplete === field.autocomplete) total += 100;
    if (savedType && savedType === semanticCategory(field)) total += 45;
    const savedAddressPart = savedType ? "" : addressFieldPart(saved);
    if (savedAddressPart && savedAddressPart === addressFieldPart(field)) total += 45;
    if (saved.name && !looksGenerated(saved.name) && !looksGenerated(field.name) && normalize(saved.name) === normalize(field.name)) total += 50;
    if (saved.id && !looksGenerated(saved.id) && !looksGenerated(field.id) && normalize(saved.id) === normalize(field.id)) total += 30;
    total += overlap(nameText(saved), nameText(field)) * 70;
    const fieldConfirmationName = withoutConfirmation(nameText(field));
    if (fieldConfirmationName && fieldConfirmationName !== normalize(nameText(field))) {
      total += overlap(nameText(saved), fieldConfirmationName) * 70;
    }
    total += overlap(saved.label, field.label) * 45;
    const fieldConfirmationLabel = withoutConfirmation(field.label);
    if (fieldConfirmationLabel && fieldConfirmationLabel !== normalize(field.label)) {
      total += overlap(saved.label, fieldConfirmationLabel) * 45;
    }
    total += overlap(saved.name, field.name) * (looksGenerated(saved.name) || looksGenerated(field.name) ? 3 : 22);
    total += overlap(saved.placeholder, field.placeholder) * 12;
    total += overlap(saved.accessibleDescription, field.accessibleDescription) * 12;

    const savedContext = contextText(saved);
    const fieldContext = contextText(field);
    const contextOverlap = overlap(savedContext, fieldContext);
    // Being on the same form backs up another clue. Alone it would put a name
    // in "備考" just because both sit under one heading.
    if (total > 0) total += contextOverlap * 40;
    if (savedContext && fieldContext && contextOverlap === 0 && overlap(nameText(saved), nameText(field)) >= 0.8) total -= 30;
    return total;
  }

  function scoredBestMatch(savedEntries, field, minimumScore) {
    const threshold = minimumScore == null ? 35 : minimumScore;
    let best = null;
    let bestScore = threshold;
    let tied = false;

    for (const entry of savedEntries || []) {
      const candidateScore = score(entry, field);
      if (candidateScore > bestScore) {
        best = entry;
        bestScore = candidateScore;
        tied = false;
      } else if (candidateScore === bestScore && candidateScore >= threshold) {
        tied = true;
      }
    }

    return tied && answerType(field) !== "date" ? null : best;
  }

  function bestMatch(savedEntries, field, minimumScore) {
    const contactInfo = field?.kind === "checkbox" ? null : contactFieldInfo(field);
    if (contactInfo) {
      const contacts = (savedEntries || []).filter((entry) => answerType(entry) === "contact" && contactCategory(entry) === contactInfo.category);
      if (contacts.length) return pickContact(contacts, contactInfo);
    }

    // A saved passport fills its parts. Nationality alone is asked outside
    // passports too, where an answer remembered for it comes first.
    const passportPart = passportFieldPart(field);
    if (passportPart) {
      const passports = (savedEntries || []).filter((entry) => answerType(entry) === "passport" && passportValue(entry, passportPart));
      if (passports.length) {
        const passport = passports.length === 1 ? passports[0] : null;
        if (passportPart !== "nationality" || PASSPORT_CONTEXT_RE.test(semanticText(field))) return passport;
        return scoredBestMatch(savedEntries, field, minimumScore) || passport;
      }
    }

    const addressPart = addressFieldPart(field);
    if (addressPart) {
      const addresses = (savedEntries || []).filter((entry) => answerType(entry) === "address" && addressValue(entry, addressPart));
      if (addresses.length) return addresses.length === 1 ? addresses[0] : null;
    }

    // A first, middle, or last name box takes that part of the person's name,
    // whatever its label's wording ("Surname" for a saved "Last name").
    const namePart = contactInfo ? "" : nameFieldPart(field);
    if (namePart && namePart !== "full" && namePart !== "fullReading") {
      const part = pickNamePart(savedEntries, field, namePart);
      if (part) return isReadingPart(namePart) ? withReadingForField(part, field) : part;
    }
    if (namePart === "fullReading") {
      const explicit = (savedEntries || []).filter((entry) => nameFieldPart(entry) === "fullReading" && namePartValue(entry));
      const saved = scoredBestMatch(explicit, field, minimumScore);
      return saved ? withReadingForField(saved, field) : composedFullName(savedEntries, field);
    }

    if (nameFieldPart(field) === "full" && !contactInfo) {
      const explicit = (savedEntries || []).filter((entry) => nameFieldPart(entry) === "full" && namePartValue(entry));
      return scoredBestMatch(explicit, field, minimumScore) || composedFullName(savedEntries, field);
    }

    return scoredBestMatch(savedEntries, field, minimumScore);
  }

  // An address, contact, or passport keeps its parts in an object. A field read
  // from a page holds one string, so merging it in would replace the whole
  // answer with that string (and the app then refuses to save it).
  function isStructured(entry) {
    return Boolean(entry?.value) && typeof entry.value === "object" && !Array.isArray(entry.value);
  }

  // Fields that are plainly different things, however alike their labels and
  // surroundings: "First name" and "Last name" in one "Your details" box.
  function differentFields(saved, next) {
    const savedName = nameFieldPart(saved);
    const nextName = nameFieldPart(next);
    if (savedName && nextName && savedName !== nextName) return true;
    const savedTokens = String(saved?.autocomplete || "").toLowerCase().trim();
    const nextTokens = String(next?.autocomplete || "").toLowerCase().trim();
    return Boolean(savedTokens && nextTokens && savedTokens !== nextTokens);
  }

  // Merges a page's fields into the saved answers. A field updates the saved
  // answer it matches best; each saved answer takes at most one field, and
  // fields from the same page never merge with each other (they're different
  // fields, even when "First name" and "Last name" look alike).
  function mergeEntries(existing, incoming) {
    const result = [...(existing || [])];
    const pairs = [];
    (incoming || []).forEach((next, nextIndex) => {
      if (isStructured(next)) return;
      result.forEach((saved, savedIndex) => {
        if (isStructured(saved) || differentFields(saved, next)) return;
        const pairScore = score(saved, next);
        if (pairScore >= 85) pairs.push({ nextIndex, savedIndex, pairScore });
      });
    });
    pairs.sort((left, right) => right.pairScore - left.pairScore || left.nextIndex - right.nextIndex);
    const targetOf = new Map();
    const taken = new Set();
    for (const { nextIndex, savedIndex } of pairs) {
      if (targetOf.has(nextIndex) || taken.has(savedIndex)) continue;
      targetOf.set(nextIndex, savedIndex);
      taken.add(savedIndex);
    }
    (incoming || []).forEach((next, nextIndex) => {
      if (targetOf.has(nextIndex)) {
        const savedIndex = targetOf.get(nextIndex);
        const existing = result[savedIndex];
        result[savedIndex] = {
          ...existing,
          ...next,
          ...(existing.answerID ? { answerID: existing.answerID } : {}),
          ...(existing.userLabel ? { userLabel: existing.userLabel } : {})
        };
      } else {
        result.push({ answerID: next.answerID || crypto.randomUUID(), ...next });
      }
    });
    return result;
  }

  // --- Remember my answers: a page's address and passport fields become (or
  // update) one structured answer each, instead of a loose answer per field.

  // The app's limits (Stores.swift); a longer part is left out rather than
  // making the whole save fail.
  const ADDRESS_LIMITS = { addressLine1: 240, addressLine2: 240, locality: 120, administrativeArea: 120, postalCode: 32, countryName: 120 };
  const PASSPORT_LIMITS = { number: 32, issuingCountryName: 120, nationalityName: 120 };
  const COUNTRY_ALIASES = {
    "usa": "US", "u s a": "US", "united states of america": "US", "us": "US", "america": "US", "米国": "US", "アメリカ": "US",
    "uk": "GB", "u k": "GB", "great britain": "GB", "britain": "GB", "england": "GB",
    "south korea": "KR", "korea republic of": "KR", "republic of korea": "KR", "korea south": "KR",
    "viet nam": "VN", "russian federation": "RU", "czech republic": "CZ", "holland": "NL"
  };

  function userLanguage() {
    return typeof navigator !== "undefined" && navigator.language ? navigator.language : "en";
  }

  let regionIndex = null;

  // Every region code, and its English and local names, built once.
  function regions() {
    if (regionIndex) return regionIndex;
    const codes = new Set();
    const byName = new Map(Object.entries(COUNTRY_ALIASES));
    let displays = [];
    try {
      // The app's languages, and the person's own.
      displays = [...new Set(["en", "ja", "ko", userLanguage()])].map((language) => new Intl.DisplayNames([language], { type: "region", fallback: "none" }));
    } catch (_error) {
      displays = [];
    }
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    for (const first of letters) {
      for (const second of letters) {
        const code = first + second;
        if (code === "ZZ") continue;
        for (const display of displays) {
          let name;
          try { name = display.of(code); } catch (_error) { name = undefined; }
          if (!name || name === code) continue;
          codes.add(code);
          // Names in other scripts ("日本") normalize to nothing; they're kept as written.
          const key = normalize(name) || name.trim().toLowerCase();
          if (!byName.has(key)) byName.set(key, code);
        }
      }
    }
    regionIndex = { codes, byName };
    return regionIndex;
  }

  function regionName(code) {
    try {
      return new Intl.DisplayNames([userLanguage()], { type: "region", fallback: "none" }).of(code) || code;
    } catch (_error) {
      return code;
    }
  }

  // A country from a menu's option value ("JP"), or its text ("Japan",
  // "Japan +81", "United States of America"). Nationalities written as
  // demonyms ("Japanese") aren't recognized and are left out.
  function countryFromField(entry) {
    const { codes, byName } = regions();
    for (const raw of [entry?.optionValue, entry?.value]) {
      const text = String(raw ?? "").trim();
      if (/^[A-Za-z]{2}$/.test(text) && codes.has(text.toUpperCase())) return text.toUpperCase();
    }
    const name = normalize(entry?.value);
    const written = String(entry?.value ?? "").trim().toLowerCase();
    const candidates = name
      ? [name, name.replace(/ \d{1,4}$/, ""), name.replace(/ [a-z]{2,3}$/, "")]
      : [written, written.replace(/\s*[(（]?\+?\d{1,4}[)）]?$/, "")];
    for (const candidate of candidates) {
      if (candidate && byName.has(candidate)) return byName.get(candidate);
    }
    return "";
  }

  // The regions a calling code menu's option stands for: "AS +1", "United States
  // (+1)", "1|US", or "United States/Canada +1", which is two.
  function callingCodeOptionRegions(option) {
    const { codes, byName } = regions();
    for (const token of String(option?.value ?? "").split(/[^A-Za-z]+/)) {
      if (/^[A-Za-z]{2}$/.test(token) && String(option.value).trim().length <= 8 && codes.has(token.toUpperCase())) return [token.toUpperCase()];
    }
    const name = String(option?.text ?? "").replace(/[(（]?\+?\d[\d\s-]*[)）]?/g, " ").replace(/\s+/g, " ").trim();
    const found = new Set();
    for (const part of [name, ...name.split(/\s*[/&,]\s*|\s+(?:and|or)\s+/)]) {
      for (const candidate of [part, part.replace(/\s*[([（].*$/, "")]) {
        const region = /^[A-Z]{2}$/.test(candidate) && codes.has(candidate)
          ? candidate
          : byName.get(normalize(candidate)) || byName.get(candidate.trim().toLowerCase());
        if (region) found.add(region);
      }
    }
    return [...found];
  }

  function twoDigitYear(year) {
    return year.length === 2 ? `20${year}` : year;
  }

  // "yyyy-mm-dd" from year, month, and day, if they make a real date.
  function isoDate(year, month, day) {
    const y = Number(year);
    const m = Number(month);
    const d = Number(day);
    if (!(y >= 1900 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return "";
    const date = new Date(Date.UTC(y, m - 1, d));
    if (date.getUTCMonth() !== m - 1) return "";
    return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }

  const MONTH_WORDS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

  function monthNumber(text) {
    const normalized = normalize(text);
    const digits = normalized.match(/^0?(\d{1,2})(?: |$)/) || normalized.match(/(?:^| )(\d{1,2})(?: |$)/);
    if (digits) return digits[1];
    const index = MONTH_WORDS.findIndex((word) => normalized.split(" ").some((token) => token.startsWith(word)));
    return index >= 0 ? String(index + 1) : "";
  }

  // A whole date typed in one box. Day and month written as two numbers of 12
  // or less could be either way round, so that date is left out.
  function wholeDate(text) {
    const value = String(text ?? "").trim();
    let match = value.match(/^(\d{4})\D(\d{1,2})\D(\d{1,2})$/);
    if (match) return isoDate(match[1], match[2], match[3]);
    match = value.match(/^(\d{1,2})\D(\d{1,2})\D(\d{2}|\d{4})$/);
    if (match) {
      const [first, second] = [Number(match[1]), Number(match[2])];
      const year = twoDigitYear(match[3]);
      if (first > 12 && second <= 12) return isoDate(year, second, first);
      if (second > 12 && first <= 12) return isoDate(year, first, second);
      return first === second ? isoDate(year, first, second) : "";
    }
    match = normalize(value).match(/^(?:(\d{1,2}) ([a-z]+)|([a-z]+) (\d{1,2})) (\d{4})$/);
    if (match) {
      const month = monthNumber(match[2] || match[3]);
      return month && !/^\d/.test(match[2] || match[3]) ? isoDate(match[5], month, match[1] || match[4]) : "";
    }
    return "";
  }

  function fitsLimit(value, limit) {
    return value && (!limit || value.length <= limit);
  }

  // Collects one part's values; two different values make the part unknown
  // (billing and shipping addresses that differ, two travelers' passports).
  function partCollector() {
    const values = {};
    const conflicts = new Set();
    return {
      add(part, value) {
        if (!value) return;
        if (values[part] !== undefined && normalize(values[part]) !== normalize(value)) conflicts.add(part);
        else if (values[part] === undefined) values[part] = value;
      },
      result() {
        const clean = {};
        for (const [part, value] of Object.entries(values)) if (!conflicts.has(part)) clean[part] = value;
        return { values: clean, conflicts };
      }
    };
  }

  function isLooseField(entry) {
    return entry && !isStructured(entry) && typeof entry.value === "string" && entry.kind !== "checkbox" && entry.kind !== "radio"
      && !contactFieldInfo(entry);
  }

  function addressFromFields(incoming) {
    const parts = partCollector();
    const fields = [];
    for (const entry of incoming || []) {
      if (!isLooseField(entry)) continue;
      const part = addressFieldPart(entry);
      if (!part || part === "postalCodeSuffix") continue;
      const value = entry.value.trim();
      if (!value) continue;
      fields.push(entry);
      if (part === "country") {
        const code = countryFromField(entry);
        if (code) parts.add("countryCode", code);
      } else if (part === "streetAddress") {
        const [line1, ...rest] = value.split(/\n+/).map((line) => line.trim()).filter(Boolean);
        parts.add("addressLine1", line1);
        if (rest.length) parts.add("addressLine2", rest.join(", "));
      } else if (part === "addressLine3") {
        parts.add("addressLine3", value);
      } else {
        parts.add(part, value);
      }
    }
    const { values, conflicts } = parts.result();
    // Two different street lines are two addresses; which is the person's?
    if (conflicts.has("addressLine1") || !fields.length) return null;
    if (values.addressLine3) {
      values.addressLine2 = [values.addressLine2, values.addressLine3].filter(Boolean).join(", ");
      delete values.addressLine3;
    }
    const address = {};
    for (const [part, value] of Object.entries(values)) {
      if (part === "countryCode" || fitsLimit(value, ADDRESS_LIMITS[part])) address[part] = value;
    }
    if (address.countryCode) address.countryName = regionName(address.countryCode);
    return Object.keys(address).length ? { value: address, fields } : null;
  }

  function passportFromFields(incoming) {
    const parts = partCollector();
    const dateParts = { issueDate: partCollector(), expirationDate: partCollector() };
    const fields = [];
    for (const entry of incoming || []) {
      if (!isLooseField(entry)) continue;
      const part = passportFieldPart(entry);
      if (!part) continue;
      const value = entry.value.trim();
      if (!value) continue;
      fields.push(entry);
      if (part === "number") {
        parts.add("number", value.replace(/\s+/g, ""));
      } else if (part === "issuingCountry" || part === "nationality") {
        const code = countryFromField(entry);
        if (code) parts.add(`${part}Code`, code);
      } else if (["month", "day", "year"].includes(entry.datePart)) {
        const text = entry.datePart === "month" ? monthNumber(value) : (value.match(/\d+/) || [""])[0];
        dateParts[part].add(entry.datePart, entry.datePart === "year" ? twoDigitYear(text) : String(Number(text) || ""));
      } else {
        parts.add(part, wholeDate(value));
      }
    }
    for (const part of ["issueDate", "expirationDate"]) {
      const { values } = dateParts[part].result();
      parts.add(part, isoDate(values.year, values.month, values.day));
    }
    const { values, conflicts } = parts.result();
    // Two passport numbers: two travelers, and no telling which is the person.
    if (conflicts.has("number") || !fields.length) return null;
    const passport = {};
    for (const [part, value] of Object.entries(values)) {
      if (fitsLimit(value, PASSPORT_LIMITS[part])) passport[part] = value;
    }
    if (values.number && !passport.number) return null;
    for (const key of ["issuingCountry", "nationality"]) {
      if (passport[`${key}Code`]) passport[`${key}Name`] = regionName(passport[`${key}Code`]);
    }
    return Object.keys(passport).length ? { value: passport, fields } : null;
  }

  function sameText(left, right) {
    return Boolean(left) && Boolean(right) && normalize(left).replace(/ /g, "") === normalize(right).replace(/ /g, "");
  }

  // The saved answer a page's parts update: the only one of that type, or
  // the one with the same street line or passport number. Null when there's
  // none, or no telling which.
  function structuredTarget(saved, type, parts) {
    const candidates = saved.filter((entry) => answerType(entry) === type && isStructured(entry));
    if (candidates.length <= 1) return { target: candidates[0] || null, ambiguous: false };
    const key = type === "address" ? "addressLine1" : "number";
    const same = candidates.filter((entry) => sameText(entry.value[key], parts[key]));
    return same.length === 1 ? { target: same[0], ambiguous: false } : { target: null, ambiguous: true };
  }

  // A new street line or passport number is a new address or passport: its
  // other parts start over, except the country (and for a passport, its
  // countries), which a page often doesn't ask again.
  function foldedValue(type, old, parts) {
    const key = type === "address" ? "addressLine1" : "number";
    const kept = type === "address" ? ["countryCode", "countryName"] : ["issuingCountryCode", "issuingCountryName", "nationalityCode", "nationalityName"];
    const replaced = parts[key] && !sameText(parts[key], old[key]);
    const base = replaced ? Object.fromEntries(kept.filter((part) => old[part]).map((part) => [part, old[part]])) : { ...old };
    return { ...base, ...parts, version: 1 };
  }

  function isComplete(type, value) {
    return type === "address" ? Boolean(value.addressLine1 && value.countryCode) : Boolean(value.number);
  }

  // Remember my answers: merges a page's fields into the saved answers, with
  // its address and passport fields going into one structured answer each.
  // Returns the answers and which structured types were updated or added.
  // `labels` names new ones ({ address: "Address", passport: "Passport" }).
  // --- Remember my answers: a field whose label says nothing ("Required", a
  // made-up id) is saved under a name no other form will ever match. When its
  // value is plainly an email address or a phone number, and none is saved
  // yet, it's saved as that instead, so it can fill other forms.
  //
  // Only those two: a date's shape doesn't say which date it is, and a run of
  // digits could be a ZIP code, a year, or a membership number.

  // What a site shows in place of a label, in the languages Umete is in.
  const FILLER_LABELS = new Set([
    "required", "optional", "answer", "your answer", "enter your answer", "type your answer", "enter here", "type here",
    "enter", "please enter", "enter text", "enter value", "text", "input", "field", "value", "untitled", "n a",
    "必須", "任意", "入力", "入力してください", "ご入力ください", "回答", "回答を入力", "テキスト",
    "필수", "선택", "입력", "입력하세요", "입력해 주세요", "답변", "내 답변"
  ].map(normalize));
  // "field", "input_3", "question12": a name a form builder gave it.
  const FILLER_NAME_RE = /^(?:field|input|text|textbox|textfield|control|element|answer|value|item|q|question)[\s_-]*\d*$/i;

  function saysNothing(text) {
    const words = normalize(text);
    return !words || /^\d+$/.test(words) || FILLER_LABELS.has(words);
  }

  function isPoorlyLabeled(entry) {
    if (entry?.kind !== "text" || typeof entry.value !== "string" || entry.userLabel) return false;
    const madeUp = (value) => !value || looksGenerated(value) || FILLER_NAME_RE.test(String(value).trim()) || saysNothing(value);
    return [entry.accessibleName, entry.label, entry.placeholder, entry.group, entry.accessibleDescription, ...(entry.tableHeaders || [])].every(saysNothing)
      && madeUp(entry.name) && madeUp(entry.id);
  }

  const EMAIL_VALUE_RE = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;

  // Written as people write phone numbers, since digits alone could be anything:
  // "+81 90 1234 5678", "090-1234-5678", "(415) 555-0142". `expected` is for a
  // field the page itself marks as a phone number.
  function looksLikePhone(value, expected = false) {
    const text = String(value).normalize("NFKC").trim();
    if (!/^\+?[\d\s().-]+$/.test(text)) return false;
    const digits = text.replace(/\D/g, "");
    if (expected) return digits.length >= 7 && digits.length <= 15;
    // A ZIP+4 ("02139-4307") has a phone number's digits and dash.
    if (/^\d{5}-\d{4}$/.test(text)) return false;
    if (text.startsWith("+")) return digits.length >= 8 && digits.length <= 15;
    // A national number with its leading 0, in groups.
    if (/^\(?0/.test(text) && /[\s().-]/.test(text) && digits.length >= 9 && digits.length <= 11) return true;
    // North American: three, three, and four digits.
    return /^(?:1[\s.-]?)?(?:\(\d{3}\)\s?|\d{3}[\s.-])\d{3}[\s.-]\d{4}$/.test(text);
  }

  // "email" or "phone" for a poorly labeled field whose value is plainly one.
  function kindFromValue(entry) {
    if (!isPoorlyLabeled(entry) || isSensitiveField(entry) || contactFieldInfo(entry)) return "";
    const token = String(entry.autocomplete || "").toLowerCase().trim().split(/\s+/).pop();
    const hint = ["", "on", "off", "nope", "false", "none"].includes(token) ? "" : token;
    // What surrounds the field may still say it's something else (an extension, a document number).
    const category = semanticCategory(entry);
    const value = entry.value.trim();
    if (EMAIL_VALUE_RE.test(value) && (!hint || hint === "email") && (!category || category === "email")) return "email";
    if (looksLikePhone(value, hint === "tel" || hint === "tel-national") && (!hint || hint.startsWith("tel")) && (!category || category === "phone")) return "phone";
    return "";
  }

  // The same address or number, however it's written.
  function sameValue(kind, left, right) {
    if (kind === "email") return String(left).trim().toLowerCase() === String(right).trim().toLowerCase();
    const digits = (value) => String(value).normalize("NFKC").replace(/\D/g, "").replace(/^0+/, "");
    const [short, long] = [digits(left), digits(right)].sort((first, second) => first.length - second.length);
    return short.length >= 7 && long.endsWith(short);
  }

  // Names the poorly labeled fields among `incoming` that can be. Returns the
  // fields to save: one already saved under that name is left out, and one
  // that can't be told from another (two different unlabeled emails, or an
  // email when another is saved) stays as it was.
  function nameByValue(existing, incoming, labels) {
    const names = { email: labels.email || "Email address", phone: labels.phone || "Phone number" };
    const kinds = new Map(incoming.map((entry) => [entry, kindFromValue(entry)]));
    const isKind = (kind, entry) => !isStructured(entry) && typeof entry.value === "string" && entry.value.trim()
      && (kind === "email" ? semanticCategory(entry) === "email" || EMAIL_VALUE_RE.test(entry.value.trim()) : answerType(entry) === "phone");
    const result = [];
    const named = {};
    for (const entry of incoming) {
      const kind = kinds.get(entry);
      if (!kind) { result.push(entry); continue; }
      // The person's own, saved before or labeled properly on this page.
      // (An unlabeled one saved before Umete named them doesn't count.)
      const known = [...existing.filter((other) => !kindFromValue(other)), ...incoming.filter((other) => !kinds.get(other))].filter((other) => isKind(kind, other));
      if (known.some((other) => sameValue(kind, other.value, entry.value))) continue;
      const rivals = incoming.filter((other) => kinds.get(other) === kind && !sameValue(kind, other.value, entry.value));
      if (known.length || rivals.length) { result.push(entry); continue; }
      // Typed twice on the page ("confirm your email"): saved once.
      if (named[kind]) continue;
      named[kind] = true;
      // Saved as a field that says so would have been: its name and the
      // made-up ones' place taken by what such fields are usually called.
      result.push({
        ...entry, accessibleName: names[kind], label: names[kind], placeholder: "", id: "",
        ...(kind === "email"
          ? { name: "email", autocomplete: "email", inputType: "email" }
          : { name: "phone", autocomplete: "tel", inputType: "tel", answerType: "phone" })
      });
    }
    return result;
  }

  function rememberAnswers(existing, incoming, labels = {}) {
    let result = [...(existing || [])];
    const folded = new Set();
    const structured = [];
    for (const [type, found] of [["address", addressFromFields(incoming)], ["passport", passportFromFields(incoming)]]) {
      if (!found) continue;
      const { target, ambiguous } = structuredTarget(result, type, found.value);
      if (ambiguous) continue;
      const value = target ? foldedValue(type, target.value, found.value) : { ...found.value, version: 1 };
      if (!isComplete(type, value)) continue;
      if (target) {
        result = result.map((entry) => entry === target ? { ...target, value } : entry);
      } else {
        const label = labels[type] || (type === "address" ? "Address" : "Passport");
        result.push({
          answerID: crypto.randomUUID(), answerType: type, userLabel: label, accessibleName: label, label,
          kind: "aggregate", inputType: "", value
        });
      }
      found.fields.forEach((field) => folded.add(field));
      structured.push(type);
    }
    const loose = (incoming || []).filter((entry) => !folded.has(entry)).map((entry) => {
      const { optionValue, datePart, ...rest } = entry;
      return rest;
    });
    return { answers: mergeEntries(result, nameByValue(result, loose, labels)), structured };
  }

  // Takes back one Remember. `before` and `after` are the saved answers around
  // it, and `current` is what's saved now: the answers Remember added go, and
  // the ones it updated return to how they were. Everything else in `current`
  // stays, so a change made since (in the app, or on another device) is kept.
  function undoRemember(before, after, current) {
    const original = new Map((before || []).map((answer) => [answer.answerID, answer]));
    // Remember builds a new object for each answer it adds or updates.
    const touched = new Map((after || [])
      .filter((answer) => original.get(answer.answerID) !== answer)
      .map((answer) => [answer.answerID, original.get(answer.answerID)]));
    return (current || []).flatMap((answer) => {
      if (!touched.has(answer.answerID)) return [answer];
      const was = touched.get(answer.answerID);
      return was ? [was] : [];
    });
  }

  return { addressFieldPart, addressParts, addressValue, answerType, bestMatch, callingCodeOptionRegions, composedFullName, compatible, contactCategory, contactFieldInfo, contactParts, contactValue, genderValue, isSearchField, isSensitiveField, looksGenerated, mergeEntries, nameFieldPart, normalize, overlap, passportCountry, passportFieldPart, passportValue, rememberAnswers, score, selectOptionIndex, undoRemember };
});
