// "Guide me", the half that runs in the page: a bar along the bottom that says what
// the page wants and what to press next. It comes with each new page for as long as
// guiding is on in this tab (lib/guide-background.js says whether it is), so nothing
// has to stay running between pages. It reads what the page shows, never what was
// typed: a field is only "filled" or not.
//
// When it's only guiding, it presses nothing. When it drives, it does the steps itself
// as far as lib/drive.js lets it, and otherwise waits for the person: for an OK, or to
// do that step themselves.
(function () {
  "use strict";
  if (globalThis.__umeGuide) {
    globalThis.__umeGuide.wake();
    return;
  }

  const api = browser;
  const { decide, fromGoal, looksUp, namedBox, searchBox } = globalThis.UmeDrive;
  const { dateLike, dateOrder, isDateBox } = globalThis.UmeDate;
  const t = (key, ...values) => api.i18n.getMessage(key, values.map(String)) || key;
  const CONTROLS = "a[href], button, input, select, textarea, summary, [role=button], [role=link], [role=tab], [role=checkbox], [role=radio], [role=combobox], [role=menuitem], [role=menuitemradio], [role=option], [data-date], [onclick]";
  const NOT_FILLABLE = new Set(["button", "submit", "reset", "image", "checkbox", "radio", "password", "file", "range", "color", "search"]);
  const TEXT_BOXES = "textarea, input:not([type=checkbox], [type=radio], [type=button], [type=submit], [type=reset], [type=image], [type=file], [type=range], [type=color])";
  const MAX_TEXT = 6000;
  const MAX_LABEL = 90;
  // iOS can take a moment to start the background script again, or miss a message.
  const HELLO_DELAYS = [0, 700, 1500, 3000];
  const SETTLE_MS = 700;
  const CHANGE_MS = 1500;
  const SLOW_MS = 3500;
  // Some pages never hold still: an offer that turns over, a clock.
  const LONGEST_CHANGE_MS = 4000;
  // Without a tap: a page that never settles mustn't ask forever.
  const MAX_AUTOMATIC_ASKS = 6;
  // An iPhone or iPad, whose keyboard takes part of the screen.
  const TOUCH = navigator.maxTouchPoints > 0;
  const MAX_CONTROLS = TOUCH ? 140 : 200;

  // Controls that hold several others, by what they hold, and those a full page had no room for.
  let holders = new WeakMap();
  const leftOut = new WeakSet();
  // More than this many with the same name, such as each result's "Ask about this one", say
  // no more than the first few do.
  const MAX_ALIKE = 3;
  let ui = null;
  let guide = null;
  let index = 0;
  let elements = [];
  let asking = false;
  let askedSignature = "";
  let automaticAsks = 0;
  // How many answers in a row had no steps, and since when a page has been changing.
  let empties = 0;
  let changingSince = 0;
  // Where it finished.
  let finishedAt = "";
  let changeTimer = null;
  let observer = null;
  let ringed = null;
  // What the bar last told screen readers, and when to say it's still reading.
  let spoken = "";
  let slowTimer = null;
  // Driving: `turn` is what the bar is doing or waiting for about the current step.
  let driving = false;
  let goal = "";
  // What they asked for, with its words in the languages of the sites so far.
  let own = "";
  let turn = null;
  let described = [];
  let pressed = [];
  // How often it came back to something it had pressed already.
  let rounds = 0;
  // The last page's reading, once Umete got them to what they wanted.
  let finished = null;
  let fillAnswer;
  let driveTimer = null;
  let acting = false;
  // It stopped driving by itself, for want of an answer or a page that holds still.
  let stalled = false;
  // When it last typed something, which a page may take seconds to answer.
  let typedAt = 0;
  const typedHere = new WeakSet();
  // Boxes answered by hand, or chosen for what they want. Umete's Fill, which
  // runs beside this script (content.js), leaves them alone.
  const answered = globalThis.__umeAnsweredByHand = new WeakSet();
  let filledSignature = "";

  // MARK: Reading the page

  function squash(value, maximum) {
    const text = String(value || "").replace(/\s+/g, " ").trim();
    return text.length > maximum ? `${text.slice(0, maximum)}…` : text;
  }

  // In a part that can't be used now, such as a closed pop-up a site keeps ready: marked
  // so (inert), or held see-through over the page. See-through alone isn't enough, since
  // some pages fade in each part as it's scrolled to.
  function putAway(element) {
    for (let part = element; part; part = part.getRootNode().host) if (part.closest("[inert]")) return true;
    if (element.checkVisibility?.({ opacityProperty: true })) return false;
    for (let part = element; (part = part.assignedSlot || part.parentElement || part.getRootNode().host);) {
      const style = getComputedStyle(part);
      if (style.opacity === "0" && style.position === "fixed") return true;
    }
    return false;
  }

  function visible(element) {
    if (!element.getClientRects().length) return false;
    const style = getComputedStyle(element);
    if (style.visibility !== "visible") return false;
    if (putAway(element)) return false;
    // Kept for the page's own use, behind the button that opens the real one.
    if (element.matches(TEXT_BOXES) && (element.closest("[aria-hidden=true]") || element.getBoundingClientRect().height < 8 || Number(style.opacity) < 0.1)) return false;
    if (style.opacity !== "0") return true;
    // A box a site draws itself, with the real one see-through on top.
    return element.matches("input[type=checkbox], input[type=radio]") && [...(element.labels || [])].some(visible);
  }

  // Like querySelectorAll, but also into the parts some sites keep to themselves (open
  // shadow roots), each in the place of what holds it.
  function all(scope, selector) {
    const into = (part) => part !== ui?.host && part.shadowRoot;
    const parts = [...scope.querySelectorAll("*")];
    const own = scope instanceof Element && into(scope) ? all(scope.shadowRoot, selector) : [];
    if (!parts.some(into)) return [...own, ...scope.querySelectorAll(selector)];
    return own.concat(parts.flatMap((part) => [...(part.matches(selector) ? [part] : []), ...(into(part) ? all(part.shadowRoot, selector) : [])]));
  }

  function byID(element, id) {
    return element.getRootNode().getElementById?.(id) || document.getElementById(id);
  }

  function focused() {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active;
  }

  // What's in front at a point, and whether that's in something, through shadow roots.
  function inFront(holder, x, y) {
    let hit = document.elementFromPoint(x, y);
    for (let inner = hit; inner?.shadowRoot && (inner = inner.shadowRoot.elementFromPoint(x, y)) && inner !== hit;) hit = inner;
    while (hit && hit !== holder) hit = hit.assignedSlot || hit.parentNode || hit.host;
    return Boolean(hit);
  }

  // A box without a name that another control lies on: that one is what's pressed.
  function covered(element) {
    if (!element.matches(TEXT_BOXES) || labelOf(element)) return false;
    const box = element.getBoundingClientRect();
    const over = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest(CONTROLS);
    return Boolean(over) && over !== element && !over.contains(element);
  }

  // Numbers that could be a card or an account, and email addresses, aren't needed.
  function masked(text) {
    return text
      .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]")
      .replace(/\d(?:[ -]?\d){11,}/g, "[number]");
  }

  // A label's text without that of a control inside it, such as a list's options.
  function ownText(node) {
    if (!node) return "";
    const copy = node.cloneNode(true);
    copy.querySelectorAll?.("input, select, textarea, script, style").forEach((inner) => inner.remove());
    return copy.textContent;
  }

  // MARK: Counters: a − and a + with a number between, often with no name but their icon.

  const LESS = /^\W*(?:decrease|decrement|fewer|less|minus|reduce|remove one|subtract|減|少な|マイナス|감소|줄이|빼기|weniger|verringern|减)|^\s*[-−–‐－]\s*$/i;
  const MORE = /^\W*(?:increase|increment|more|plus|add one|増|追加|プラス|증가|늘리|더하기|mehr|erhöhen|增)|^\s*[+＋]\s*$/i;
  const BUTTONS = "button, [role=button]";
  // The element around each one's buttons, to the parts of it.
  let counters = new WeakMap();

  function plainName(element) {
    return squash(element.getAttribute("aria-label") || element.innerText || element.getAttribute("title")
      || element.querySelector("[aria-label]")?.getAttribute("aria-label") || element.querySelector("svg title")?.textContent, MAX_LABEL);
  }

  function textWithout(node, ...parts) {
    const texts = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const kept = [];
    while (texts.nextNode()) {
      const text = texts.currentNode;
      if (!parts.some((part) => part.contains(text)) && !text.parentElement.closest("select, textarea, script, style")) kept.push(text.data);
    }
    return squash(kept.join(" "), 200);
  }

  function counterFrom(button) {
    const name = plainName(button);
    if (name && !LESS.test(name)) return null;
    let group = button.parentElement;
    for (let depth = 0; group && depth < 3; depth += 1, group = group.parentElement) {
      const inside = [...group.querySelectorAll(BUTTONS)].filter(visible);
      if (inside.length < 2) continue;
      if (inside.length > 2) return null;
      const other = inside.find((one) => one !== button);
      const otherName = plainName(other);
      if (name ? !MORE.test(otherName) : otherName || inside[0] !== button) return null;
      const input = [...group.querySelectorAll("input, [role=spinbutton]")].find((field) =>
        /^\d{1,3}$/.test(field.value ?? field.getAttribute("aria-valuenow") ?? ""));
      const counter = { group, less: button, more: other, input };
      if (countOf(counter) === null) return null;
      counter.name = counterName(counter, otherName);
      return counter.name ? counter : null;
    }
    return null;
  }

  function countOf({ group, less, more, input }) {
    if (input) return Number(input.value ?? input.getAttribute("aria-valuenow"));
    const numbers = textWithout(group, less, more).match(/\d+/g) || [];
    return numbers.length === 1 && numbers[0].length <= 3 ? Number(numbers[0]) : null;
  }

  function counterName({ group, less, more, input }, otherName) {
    const words = (text) => squash(text.replace(/[\d+＋−-]+/g, " "), 60);
    const named = [input, group].map((part) => (part?.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean)
      .map((id) => ownText(byID(part, id))).join(" ")).join(" ").trim();
    const own = squash([...(input?.labels || [])].map(ownText).join(" "), 60) || input?.getAttribute("aria-label") || squash(named, 60)
      || group.getAttribute("aria-label") || words(textWithout(group, less, more));
    if (own) return own;
    let around = group.parentElement;
    for (let depth = 0; around && depth < 4; depth += 1, around = around.parentElement) {
      // Another one's buttons in there: its name could be the other's.
      if ([...around.querySelectorAll(BUTTONS)].filter(visible).length > 2) break;
      const text = words(textWithout(around, group));
      if (text) return text;
    }
    return otherName;
  }

  // A day in a calendar, which sites build from all sorts of elements.
  function isDay(element) {
    return !element.matches("input, select, textarea, a[href]") && /^\s*\d{1,2}\s*$/.test(element.innerText || "")
      && (/^\d{4}-\d{2}-\d{2}/.test(element.dataset.date || "") || Boolean(element.closest("[role=gridcell], [role=grid]")));
  }

  // Something to type or choose in. A box that can't be typed in opens something instead,
  // as a hotel site's destination does.
  function isField(element) {
    return Boolean(element?.matches("input, select, textarea")) && !element.readOnly;
  }

  // The heading of the row a box to fill in is in, where a site gives it no label of its own.
  function headingOf(element) {
    if (!isField(element) || element.matches("input[type=checkbox], input[type=radio], input[type=button], input[type=submit], input[type=reset], input[type=image]")) return "";
    const cell = element.closest("dd, td");
    let heading = cell?.previousElementSibling;
    while (heading && !heading.matches("dt, th")) heading = heading.previousElementSibling;
    return heading ? squash(ownText(heading), 40) : "";
  }

  function labelOf(element) {
    if (counters.has(element)) return counters.get(element).name;
    if (holders.has(element)) {
      const copy = element.cloneNode(true);
      for (const control of copy.querySelectorAll(CONTROLS)) control.remove();
      const name = squash(element.getAttribute("aria-label") || copy.textContent, MAX_LABEL);
      if (name) return name;
    }
    if (isDay(element)) return squash(element.getAttribute("aria-label") || element.closest("[role=gridcell]")?.getAttribute("aria-label")
      || element.dataset.date || element.innerText, MAX_LABEL);
    // A calendar's 16 whose whole date is only on something inside it.
    if (!isField(element) && /^\s*\d{1,2}\s*$/.test(element.innerText || "") && !element.hasAttribute("aria-label") && !element.hasAttribute("aria-labelledby")) {
      const whole = element.querySelector("[aria-label]")?.getAttribute("aria-label") || "";
      if (whole.length > 5 && new RegExp(`(?<!\\d)${Number(element.innerText)}(?!\\d)`).test(whole.normalize("NFKC"))) return squash(whole, MAX_LABEL);
    }
    const named = (element.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean)
      .map((id) => ownText(byID(element, id))).join(" ");
    const field = element.matches("input, select, textarea");
    const button = element.matches("input[type=button], input[type=submit], input[type=reset], input[type=image]");
    const candidates = [
      named,
      element.getAttribute("aria-label"),
      button ? element.value || element.alt : "",
      field ? [...(element.labels || [])].map(ownText).join(" ") : element.innerText,
      [headingOf(element), element.getAttribute("placeholder")].filter(Boolean).join(" "),
      element.getAttribute("title"),
      element.querySelector?.("img[alt]")?.alt,
      element.querySelector?.("[aria-label]")?.getAttribute("aria-label"),
      element.querySelector?.("svg title")?.textContent,
      field ? ownText(element.closest("tr, dl, li, p, div")) : "",
      field ? element.name : ""
    ];
    return squash(candidates.find((text) => squash(text, 1)), MAX_LABEL);
  }

  // Text boxes that take a date, with the date each held at first, whose form a new one
  // takes. Told once, or a box would seem another one as soon as it's typed in.
  const dates = new WeakMap();
  function dateBox(element) {
    if (!element.matches("input:not([type]), input[type=text], input[type=tel]") || element.readOnly) return null;
    if (!dates.has(element)) {
      const shown = element.value || "";
      const hint = element.placeholder || "";
      dates.set(element, isDateBox(shown, hint) ? { shown, hint } : null);
    }
    return dates.get(element);
  }

  // What to put in a box for what the step says to type.
  function written(element, text) {
    const box = dateBox(element);
    return box ? dateLike(text, box.shown, box.hint, dateOrder(document.documentElement.lang, navigator.language)) : text;
  }

  function kindOf(element) {
    if (counters.has(element)) return "counter";
    if (isDay(element)) return "day";
    if (element.matches("select")) return "list";
    if (element.matches("textarea")) return "text box";
    if (element.matches("input")) {
      const type = (element.type || "text").toLowerCase();
      if (element.readOnly && !["checkbox", "radio", "password"].includes(type)) return "button";
      return ["button", "submit", "reset", "image"].includes(type) ? "button" : dateBox(element) ? "date" : type;
    }
    if (element.matches("a[href], [role=link]")) return "link";
    const role = element.getAttribute("role") || "button";
    return role === "menuitemradio" ? "radio" : role;
  }

  const MAX_CHOICES = 60;
  let choicesLeft = 0;
  function describe(element) {
    const kind = kindOf(element);
    const entry = { kind, label: masked(labelOf(element)) };
    if (kind === "counter") return { ...entry, value: countOf(counters.get(element)) };
    if (element.disabled || element.getAttribute("aria-disabled") === "true") entry.disabled = true;
    if (element.required || element.getAttribute("aria-required") === "true") entry.required = true;
    if (kind === "checkbox" || kind === "radio") entry.checked = Boolean(element.checked ?? element.getAttribute("aria-checked") === "true");
    else if (kind === "day") entry.checked = [element, element.closest("[role=gridcell]")].some((part) =>
      part?.getAttribute("aria-checked") === "true" || part?.getAttribute("aria-selected") === "true" || part?.getAttribute("aria-pressed") === "true");
    else if (element.matches("input, select, textarea") && (kind !== "button" || element.readOnly)) entry.filled = Boolean(element.value);
    // Some lists give even their "Please choose" a value.
    if (kind === "list" && element.selectedIndex <= 0 && /^\W*$|選択|選んで|お選び|select|choose|선택|wählen|选择|選擇/i.test(element.selectedOptions?.[0]?.text || "")) entry.filled = false;
    if (kind === "list" && element.options) {
      const texts = [...element.options].map((option) => squash(option.text, 30)).filter(Boolean);
      // A long one, such as every prefecture, whole only where there's room for it.
      const whole = texts.length <= MAX_CHOICES && choicesLeft >= texts.length;
      if (whole) choicesLeft -= texts.length;
      entry.options = whole ? texts : texts.filter((text, at) => at < 12 || fromGoal(own, text)).slice(0, MAX_CHOICES);
    }
    return entry;
  }

  // What covers the page and has to be dealt with first: nothing behind it can be used.
  function modal() {
    return all(document, "[aria-modal=true], dialog[open]").reverse().find((dialog) => {
      if (!visible(dialog)) return false;
      const box = dialog.getBoundingClientRect();
      const [left, right] = [Math.max(0, box.left), Math.min(innerWidth, box.right)];
      const [top, bottom] = [Math.max(0, box.top), Math.min(innerHeight, box.bottom)];
      if (right - left < 40 || bottom - top < 40) return false;
      return inFront(dialog, (left + right) / 2, top + (bottom - top) / 4);
    }) || null;
  }

  // Links are the ones to leave out when a page has too many controls, those of its
  // header and footer first.
  function visibleControls() {
    const dialog = modal();
    // A dialog drawn in a shadow root shows what the element around that holds.
    const scope = dialog?.getRootNode().host || dialog || document;
    const found = all(scope, BUTTONS).filter(visible).map(counterFrom).filter(Boolean);
    counters = new WeakMap(found.map((counter) => [counter.group, counter]));
    const groups = new Set(found.map(({ group }) => group));
    const shown = all(scope, groups.size ? `${CONTROLS}, div, span, li, fieldset, section, p, td` : CONTROLS).filter((element) =>
      groups.has(element) || element.matches(CONTROLS) && ![...groups].some((group) => group.contains(element)) && element !== ui?.host && element.type !== "hidden" && visible(element)
      // Pages put dates on other things too, such as articles.
      && (isDay(element) || !element.matches("[data-date]") || element.matches(CONTROLS.replace(" [data-date],", ""))));
    // A link around a button, or the other way round, is one control. What holds several,
    // such as a menu's name with its links, is one of them, by its own words.
    const known = new Set(shown);
    const inside = new Map();
    for (const element of shown) {
      const holder = element.parentElement?.closest(CONTROLS);
      if (known.has(holder)) inside.set(holder, [...(inside.get(holder) || []), element]);
    }
    holders = new WeakMap([...inside].filter(([, held]) => held.length > 1));
    const outer = shown.filter((element) => {
      if (groups.has(element)) return true;
      if (covered(element)) return false;
      const holder = element.parentElement?.closest(CONTROLS);
      return !known.has(holder) || holders.has(holder);
    });
    if (outer.length <= MAX_CONTROLS) return outer;
    const before = new Set(elements);
    const alike = new Map();
    const rank = (element) => {
      const label = labelOf(element);
      const name = `${kindOf(element)}|${label}`;
      alike.set(name, (alike.get(name) || 0) + 1);
      if (!isDay(element) && alike.get(name) > MAX_ALIKE) return 4;
      // What starts the search or puts the filters to use, often at the very end.
      if (looksUp(label)) return 0;
      // What a press just brought up, such as a menu, is what it was pressed for. The days of
      // a calendar come after the rest of it: there can be months of them before its Done.
      const day = isDay(element) || (!isField(element) && /^\s*\d{1,2}\s*$/.test(element.innerText || ""));
      if (day && (element.disabled || element.getAttribute("aria-disabled") === "true")) return 3;
      if (before.size && !before.has(element) && !leftOut.has(element)) return day ? 0.5 : 0;
      if (day) return 1;
      if (!element.matches("a[href], [role=link]")) return 0;
      return element.closest("header, footer, nav, aside") ? 2 : 1;
    };
    const kept = new Set(outer.map((element, position) => ({ element, position, rank: rank(element) }))
      .sort((a, b) => a.rank - b.rank || a.position - b.position)
      .slice(0, MAX_CONTROLS).map(({ element }) => element));
    for (const element of outer) if (!kept.has(element)) leftOut.add(element);
    return outer.filter((element) => kept.has(element));
  }

  // An open dialog is what the person sees, so its text comes first.
  function pageText() {
    const dialogs = [...document.querySelectorAll("dialog[open], [role=dialog], [role=alertdialog], [aria-modal=true]")].filter(visible);
    const main = document.querySelector("main, [role=main]")?.innerText || "";
    // Some sites mark only a scrap of the page as its main part.
    const parts = [...dialogs.map((dialog) => `[Dialog] ${dialog.innerText}`), main.trim().length >= 80 ? main : document.body?.innerText];
    const text = parts.filter(Boolean).join("\n---\n").replace(/[ \t\u3000]+/g, " ").replace(/\s*\n\s*/g, "\n");
    return masked(text.slice(0, MAX_TEXT));
  }

  function readPage() {
    elements = visibleControls();
    choicesLeft = 200;
    described = elements.map(describe);
    elements.forEach((element, at) => { if (canSearch(element)) described[at].searches = true; });
    return {
      host: location.host,
      language: document.documentElement.lang,
      title: masked(squash(document.title, 120)),
      text: pageText(),
      controls: described
    };
  }

  // What tells one state of a page from another: where it is and what can be pressed.
  function signature() {
    return JSON.stringify([location.pathname, visibleControls().filter((element) => !element.matches("a[href]"))
      .map((element) => `${kindOf(element)}:${labelOf(element)}`)]);
  }

  // MARK: The bar

  const STYLE = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .bar, .pill { position: fixed; z-index: 2147483647; right: 8px; bottom: calc(8px + env(safe-area-inset-bottom));
      font: 15px/1.4 -apple-system, BlinkMacSystemFont, sans-serif; color: #2d2521; background: #fffaf6; border: 1px solid #e4d2ca;
      box-shadow: 0 6px 24px rgb(0 0 0 / 28%); -webkit-text-size-adjust: 100%; }
    .bar { left: 8px; max-width: 520px; margin: 0 auto; border-radius: 18px; padding: 12px 12px 10px; }
    /* A window with room beside the page: out of the way of its middle. */
    @media (min-width: 800px) { .bar { left: auto; right: 16px; bottom: 16px; width: 400px; } .pill { right: 16px; bottom: 16px; } }
    .bar.typing { top: calc(8px + var(--top, 0px)); bottom: auto; left: calc(8px + var(--left, 0px)); right: auto; width: calc(var(--width, 100vw) - 16px); box-sizing: border-box; padding: 8px 12px; pointer-events: none; }
    .bar.typing > :not(.talk), .bar.typing .talk > :not(.say) { display: none; }
    .bar.typing .say { font-size: 14px; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
    .bar.away { visibility: hidden; }
    .bar.zoomed, .pill.zoomed { right: auto; bottom: auto; margin: 0; transform-origin: 0 0; top: calc(var(--bottom) - env(safe-area-inset-bottom) / var(--scale)); }
    .bar.zoomed { left: var(--start); width: var(--wide); transform: scale(calc(1 / var(--scale))) translateY(-100%); }
    .pill.zoomed { left: var(--end); transform: scale(calc(1 / var(--scale))) translate(-100%, -100%); }
    .pill { border-radius: 22px; min-height: 44px; padding: 0 16px; font-weight: 600; }
    .page { margin: 0 34px 2px 2px; color: #766963; font-size: 13px; }
    .say { margin: 0 2px; font-size: 16px; font-weight: 600; max-height: 30vh; overflow: auto; }
    .careful { margin: 4px 2px 0; color: #a01f35; font-size: 13px; font-weight: 600; }
    .note { margin: 4px 2px 0; color: #766963; font-size: 13px; }
    /* Only a place for a screen reader to land: there's nothing in it to press. */
    .talk { outline: none; }
    /* Only for screen readers. */
    .voice { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    .row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
    button { font: 600 14px -apple-system, BlinkMacSystemFont, sans-serif; min-height: 40px; min-width: 40px; padding: 0 12px; border-radius: 11px;
      border: 1px solid #d8c8c0; background: #fff; color: #3b302b; cursor: pointer; -webkit-tap-highlight-color: transparent; }
    button.primary { flex: 1 0 auto; background: #b72c46; border-color: #a8253e; color: #fff; }
    button.small { position: absolute; top: 4px; right: 4px; border: 0; background: none; color: #766963; }
    .ring { position: fixed; z-index: 2147483646; pointer-events: none; border: 3px solid #b72c46; border-radius: 10px;
      box-shadow: 0 0 0 4px rgb(183 44 70 / 25%); animation: pulse 1.2s ease-in-out infinite alternate; }
    /* An iPhone or iPad: as large as they've set text to be, up to where the bar would
       leave no room for the page. Then its text scrolls, and its buttons, Stop with them, stay. */
    @media (hover: none) and (pointer: coarse) {
      .bar, .pill { font: -apple-system-body; line-height: 1.35; }
      .bar { display: flex; flex-direction: column; max-height: 60vh; }
      .page, .row { flex: none; }
      .talk { flex: 0 1 auto; min-height: 3em; overflow: auto; }
      .bar.typing .talk { min-height: 0; }
      .say { font-size: min(.94em, 30px); max-height: none; }
      .page, .careful, .note { font-size: min(.8em, 26px); }
      .page { margin-right: 44px; }
      .bar.typing .say { font-size: min(.82em, 22px); }
      button { font-size: min(.84em, 26px); padding: 6px 12px; max-width: 100%; }
      .pill { font-size: min(.9em, 26px); }
    }
    @keyframes pulse { to { box-shadow: 0 0 0 9px rgb(183 44 70 / 12%); } }
    @media (prefers-reduced-motion: reduce) { .ring { animation: none; } }
    [hidden] { display: none !important; }
    @media (prefers-color-scheme: dark) {
      .bar, .pill { background: #2c2522; color: #f7efeb; border-color: #594943; }
      .page, .note, button.small { color: #bdaea7; }
      .careful { color: #ff9aa9; }
      button { background: #342b28; border-color: #594943; color: #f7efeb; }
    }`;

  function make(tag, className, text, action) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    if (action) {
      element.type = "button";
      element.addEventListener("click", action);
    }
    return element;
  }

  function buildUI() {
    const host = document.createElement("ume-guide");
    // Closed, so the page's own scripts can't read or press it.
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = STYLE;
    const parts = {
      host,
      bar: make("div", "bar"),
      pill: make("button", "pill", "Umete", () => { minimize(false); ui.talk.focus({ preventScroll: true }); }),
      ring: make("div", "ring"),
      page: make("p", "page"),
      say: make("p", "say"),
      careful: make("p", "careful", t("guideCareful")),
      note: make("p", "note"),
      talk: make("div", "talk"),
      voice: make("div", "voice"),
      ok: make("button", "primary", "", (event) => { if (event.isTrusted) allow(true); }),
      no: make("button", "", t("driveNo"), () => allow(false)),
      show: make("button", "primary", t("guideShow"), showMe),
      carry: make("button", "", t("driveCarryOn"), carryOn),
      drive: make("button", "", "", (event) => { if (event.isTrusted) setDriving(!driving); }),
      fill: make("button", "", t("guideFill"), fill),
      back: make("button", "", "‹", () => go(index - 1)),
      next: make("button", "", "›", () => go(index + 1)),
      again: make("button", "", "↻", () => void again()),
      stop: make("button", "", t("guideStop"), stop)
    };
    parts.back.setAttribute("aria-label", t("guideBack"));
    parts.next.setAttribute("aria-label", t("guideNext"));
    parts.again.setAttribute("aria-label", t("guideAgain"));
    parts.bar.setAttribute("role", "region");
    parts.bar.setAttribute("aria-label", "Umete");
    parts.pill.setAttribute("aria-expanded", "false");
    // What the page's language is says nothing about the bar's: without this an English
    // step on a Japanese site is read out as if it were Japanese.
    host.lang = navigator.language;
    // All it has to say as one thing to land on, and one to find among the headings.
    parts.talk.setAttribute("role", "heading");
    parts.talk.setAttribute("aria-level", "2");
    parts.talk.tabIndex = -1;
    parts.talk.append(parts.say, parts.careful, parts.note);
    parts.voice.setAttribute("aria-live", "polite");
    const small = make("button", "small", "–", () => { minimize(true); ui.pill.focus({ preventScroll: true }); });
    small.setAttribute("aria-label", t("guideMinimize"));
    const row = make("div", "row");
    row.append(parts.ok, parts.no, parts.show, parts.carry, parts.drive, parts.fill, parts.back, parts.next, parts.again, parts.stop);
    parts.bar.append(parts.page, parts.talk, row, small, parts.voice);
    parts.pill.hidden = parts.ring.hidden = true;
    root.append(style, parts.ring, parts.bar, parts.pill);
    return parts;
  }

  function minimize(on) {
    ui.bar.hidden = on;
    ui.pill.hidden = !on;
  }

  function render(message = "", note = "") {
    if (!ui) return;
    const step = guide?.steps[index];
    // Without a step it looks once more, while a page still loads, before it says it's done.
    const reading = !guide || (driving && !step && !turn && finished !== guide);
    ui.page.textContent = reading ? "" : guide.page || "";
    ui.say.textContent = message || step?.say || (!reading ? t(guide.circles ? "driveCircles" : guide.nothing ? "driveNoResults" : finished === guide ? "driveFinished" : "guideNothing") : t("guideReading"));
    if (!message && guide?.steps.length > 1) ui.say.textContent = `${index + 1}/${guide.steps.length}  ${ui.say.textContent}`;
    ui.careful.hidden = Boolean(message) || !step?.careful;
    note = note || turn?.note || "";
    ui.note.textContent = note;
    ui.note.hidden = !note;
    const asks = driving && (turn?.act === "ask" || turn?.act === "ask-fill");
    ui.ok.hidden = ui.no.hidden = !asks;
    ui.ok.textContent = t(turn?.act === "ask-fill" ? "driveFillIn" : "drivePress");
    ui.carry.hidden = !driving || turn?.act !== "yours";
    ui.drive.hidden = !driving && (!goal || !guide?.steps.length);
    ui.drive.textContent = t(driving ? "drivePause" : "driveStart");
    ui.show.hidden = Boolean(message) || !elementOf(step) || (driving && turn?.act !== "yours");
    ui.fill.hidden = driving || Boolean(message) || !elements.some((element) =>
      element.matches("input, select, textarea") && !NOT_FILLABLE.has((element.type || "").toLowerCase()) && element.isConnected);
    ui.back.hidden = driving || Boolean(message) || index === 0;
    ui.next.hidden = driving || Boolean(message) || !guide || index >= guide.steps.length - 1;
    ui.again.hidden = asking || driving;
    speak(reading && !message && !note);
  }

  // For screen readers: what the bar says, once each time it changes, and only what's new
  // in it. When it needs them, they're taken to it, or they'd have to find it at the end
  // of the page.
  function speak(reading, again = false) {
    clearTimeout(slowTimer);
    // Not the count of steps while it does them, nor that it's doing what it just said.
    const say = driving ? ui.say.textContent.replace(/^\d+\/\d+\s+/, "") : ui.say.textContent;
    const waiting = ui.note.textContent === t("driveWaiting");
    const note = waiting || ui.note.textContent === t("driveDoing") ? "" : ui.note.textContent;
    const words = [say, ui.careful.hidden ? "" : ui.careful.textContent, note].filter(Boolean)
      .map((part) => part.trim().replace(/([^.!?。！？…])$/u, "$1.")).join(" ");
    ui.talk.setAttribute("aria-label", words);
    // Only when it takes long enough to sound stuck.
    if (reading) ui.voice.textContent = spoken = "";
    if (reading || waiting) slowTimer = setTimeout(() => { if (ui) ui.voice.textContent = reading ? words : t("driveWaiting"); }, SLOW_MS);
    if (reading || spoken.startsWith(words)) return;
    // It's about to say what it'll do about this step, which may be to ask.
    if (driving && !turn && !again) return void (slowTimer = setTimeout(() => { if (ui) speak(false, true); }, 800));
    const more = spoken && words.startsWith(spoken) ? words.slice(spoken.length).trim() : words;
    spoken = words;
    if (driving && turn && turn.act !== "press" && !ui.bar.hidden && mayTakeFocus()) {
      ui.voice.textContent = "";
      // Never a button: Return or Space, meant for the page, would press it.
      ui.talk.focus({ preventScroll: true });
    } else ui.voice.textContent = more;
  }

  // Not from a box they're in, nor from a list or pop-up that would close without it.
  function mayTakeFocus() {
    const active = document.activeElement;
    if (!active || active === document.body || active === document.documentElement || active === ui.host) return true;
    return !focused().matches("input, select, textarea, [contenteditable]:not([contenteditable=false]), [aria-expanded=true], [role=option], [role=menuitem]")
      && !active.closest("dialog[open], [aria-modal=true], [role=dialog], [role=listbox], [role=menu], [role=grid]");
  }

  function elementOf(step) {
    const element = step?.control == null ? null : elements[step.control];
    return element?.isConnected && visible(element) ? element : null;
  }

  function go(next) {
    if (!guide || next < 0 || next >= guide.steps.length) return;
    index = next;
    turn = null;
    ring(null);
    render();
  }

  // Follows its control while the page scrolls or moves under it.
  function ring(element) {
    const start = !ringed && element;
    ringed = element;
    if (ui) ui.ring.hidden = !element;
    if (start) requestAnimationFrame(followRing);
  }

  function followRing() {
    if (!ringed || !ui) return;
    if (!ringed.isConnected) return ring(null);
    const box = ringTarget(ringed).getBoundingClientRect();
    Object.assign(ui.ring.style, {
      left: `${box.left - 5}px`, top: `${box.top - 5}px`, width: `${box.width + 10}px`, height: `${box.height + 10}px`
    });
    requestAnimationFrame(followRing);
  }

  // Many sites draw their own checkbox and keep the real one tiny: its label, then.
  function ringTarget(element) {
    const box = element.getBoundingClientRect();
    return box.width < 12 && element.labels?.[0] ? element.labels[0] : element;
  }

  const gentle = () => matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";

  function showMe() {
    const element = elementOf(guide?.steps[index]);
    if (!element) return render("", t("guideGone"));
    ringTarget(element).scrollIntoView({ block: "center", behavior: gentle() });
    ring(element);
    // In the tap itself, so iOS brings up the keyboard, with Passwords above it.
    // Anything else as well, since a ring is nothing to someone who can't see it. Not a
    // list, which iOS would open, nor a button that picks a file.
    if (!element.matches("select, input[type=file]")) focusOn(element);
  }

  function focusOn(element) {
    element.focus({ preventScroll: true });
    if (focused() === element || element.hasAttribute("tabindex")) return;
    // A plain element made to act as a button can't have it otherwise.
    element.tabIndex = -1;
    element.addEventListener("blur", () => element.removeAttribute("tabindex"), { once: true });
    element.focus({ preventScroll: true });
    if (focused() !== element) element.removeAttribute("tabindex");
  }

  async function fill() {
    ui.fill.disabled = true;
    const result = await api.runtime.sendMessage({ type: "UME_GUIDE_FILL" }).catch(() => null);
    if (!ui) return;
    ui.fill.disabled = false;
    render("", result?.ok ? (result.filled ? t("guideFilled", result.filled) : t("guideFilledNone")) : result?.error || t("errFill"));
  }

  // The keyboard leaves room for little more than the field, so meanwhile the bar is
  // only its step, at the top, and out of the way of a field that's up there.
  let full = { width: 0, height: 0 };
  function makeRoom() {
    const view = window.visualViewport;
    if (!ui || !view) return;
    // Not against innerHeight, which iOS shrinks too once the page scrolls under the
    // keyboard; and in unzoomed points, since iOS zooms in on fields with small text.
    const width = Math.round(view.width * view.scale);
    const height = view.height * view.scale;
    if (width !== full.width) full = { width, height: 0 };
    full.height = Math.max(full.height, height);
    const typing = TOUCH && full.height - height > 150;
    ui.bar.classList.toggle("typing", typing);
    // iOS stays zoomed in after a field with small text, and fixed things then hang off the
    // screen. The bar, and Stop with it, goes where the screen is, at its usual size.
    const zoomed = view.scale > 1.01;
    ui.bar.classList.toggle("zoomed", zoomed && !typing);
    ui.pill.classList.toggle("zoomed", zoomed);
    if (zoomed) {
      const roomy = innerWidth >= 800;
      const wide = roomy ? 400 : Math.min(520, width - 16);
      const place = {
        scale: view.scale,
        wide: `${wide}px`,
        start: `${view.offsetLeft + (roomy ? view.width - (wide + 16) / view.scale : (view.width - wide / view.scale) / 2)}px`,
        end: `${view.offsetLeft + view.width - 8 / view.scale}px`,
        bottom: `${view.offsetTop + view.height - 8 / view.scale}px`
      };
      for (const [name, value] of Object.entries(place)) ui.host.style.setProperty(`--${name}`, value);
    }
    if (!typing) return ui.bar.classList.remove("away");
    ui.host.style.setProperty("--top", `${Math.round(view.offsetTop)}px`);
    ui.host.style.setProperty("--left", `${Math.round(view.offsetLeft)}px`);
    ui.host.style.setProperty("--width", `${Math.round(view.width)}px`);
    const field = document.activeElement?.getBoundingClientRect();
    const bar = ui.bar.getBoundingClientRect();
    ui.bar.classList.toggle("away", Boolean(field) && field.top < bar.bottom + 4 && field.bottom > bar.top - 4);
  }

  // MARK: Asking

  // ↻ goes on as before: driving, if that's what it was doing.
  async function again() {
    if (stalled) await setDriving(true);
    ask(true);
  }

  async function stall() {
    await setDriving(false);
    stalled = true;
  }

  async function ask(byHand) {
    if (asking || !ui) return;
    if (byHand) automaticAsks = 0;
    else if (++automaticAsks > MAX_AUTOMATIC_ASKS) {
      if (driving) await stall();
      return render("", t("guideChanged"));
    }
    clearTimeout(driveTimer);
    asking = true;
    guide = null;
    turn = null;
    index = 0;
    ring(null);
    render();
    askedSignature = signature();
    const reply = await api.runtime.sendMessage({ type: "UME_GUIDE_ASK", page: readPage(), language: navigator.language })
      .catch((error) => ({ ok: false, error: error.message }));
    asking = false;
    if (!ui) return;
    if (reply?.stopped) return remove();
    if (!reply?.ok && driving) await stall();
    if (!ui) return;
    if (!reply?.ok) {
      const known = {
        daily_limit_reached: "guideLimit", service_busy: "guideBusy", verification_required: TOUCH ? "guideVerifyHere" : "guideVerifyMac"
      }[reply?.refusal];
      return render(t(known || "guideFailed"), known ? "" : reply?.error || "");
    }
    guide = reply.guide;
    for (const step of guide.steps) if (step.failed) step.say = t("driveAgain", step.type);
    own = reply.own;
    empties = guide.steps.length ? 0 : empties + 1;
    render();
    // It may have moved on while the model read it. Told twice that there's nothing left
    // to do, it believes it.
    if (signature() !== askedSignature && !(driving && empties > 1)) return pageChanged();
    driveSoon();
  }

  function pageChanged() {
    clearTimeout(changeTimer);
    changingSince = changingSince || Date.now();
    changeTimer = setTimeout(() => {
      changingSince = 0;
      if (!ui || asking || document.hidden) return;
      if (guide && finished === guide && location.href === finishedAt) return;
      const waiting = driving && guide && !turn;
      // Not under their fingers: a form often changes while it's being filled in.
      if (driving && focused()?.matches("input, select, textarea") && !turnIsOver()) return waiting ? pageChanged() : undefined;
      if (signature() !== askedSignature) ask(false);
      // Back as it was when it was read, so what the model said still holds.
      else if (waiting) driveSoon();
    }, Math.min(CHANGE_MS, Math.max(0, changingSince + LONGEST_CHANGE_MS - Date.now())));
  }

  // MARK: Driving

  function driveSoon(delay = 400) {
    clearTimeout(driveTimer);
    if (driving) driveTimer = setTimeout(drive, delay);
  }

  async function setDriving(on) {
    clearTimeout(driveTimer);
    driving = on;
    stalled = false;
    turn = null;
    ring(null);
    const reply = await api.runtime.sendMessage({ type: "UME_GUIDE_DRIVE", on }).catch(() => null);
    if (!reply?.ok) driving = false;
    render();
    if (driving && guide) drive();
  }

  function wait(act, note) {
    turn = { act, note };
    const element = elementOf(guide?.steps[index]);
    if (element) {
      ringTarget(element).scrollIntoView({ block: "center", behavior: gentle() });
      ring(element);
    }
    minimize(false);
    render();
  }

  function drive() {
    clearTimeout(driveTimer);
    if (!ui || !driving || asking || !guide || document.hidden || turn) return;
    const step = guide.steps[index];
    if (!step) return finish();
    const element = elementOf(step);
    if (step.control == null) {
      // Something to know, such as an error, before the steps that do something.
      const last = index >= guide.steps.length - 1;
      // It isn't to be had here: there's nothing to carry on with.
      if (guide.nothing && last) return finish();
      if (step.careful || (last && !index && Date.now() - typedAt > 10_000)) return wait("yours", t("driveReady"));
      turn = { act: "press", note: "" };
      return awaitPage(last ? 6000 : 3500, last ? () => wait("yours", t("driveReady")) : advance);
    }
    if (!element || describe(element).label !== described[step.control].label) return ask(false);
    const { control, page } = facts(element);
    if (step.choice) {
      // As the model was shown them, if they're still there.
      const texts = [...(element.options || [])].map((option) => squash(option.text, 30));
      control.options = (described[step.control].options || []).filter((text) => texts.includes(text));
      control.holds = squash(element.selectedOptions?.[0]?.text, 30) === step.choice;
      control.byHand = answered.has(element);
    }
    const text = step.type ? written(element, step.type) : "";
    if (text) {
      const [has, wanted] = [element.value || "", text].map((text) => text.normalize("NFKC").toLowerCase().trim());
      control.holds = Boolean(has) && has.startsWith(wanted);
      control.byHand = answered.has(element);
    } else if (step.enter) control.holds = fromGoal(own, element.value);
    if (step.left) Object.assign(control, { theirs: fromGoal(own, element.value), byHand: answered.has(element) });
    if (control.kind === "checkbox" || control.kind === "radio") control.named = namedBox(own, control.label);
    control.searches = Boolean(step.enter) && canSearch(element);
    const repeated = pressed.includes(keyOf(control, step.set ?? (control.kind === "list" ? step.choice : step.failed ? step.type : undefined)));
    const box = control.disabled ? searchBoxOf(element) : null;
    control.typedIn = Boolean(box);
    const entered = pressed.includes(keyOf(box ? facts(box).control : control, ENTER));
    const { act, why, enter } = decide(step, control, page, { presses: pressed.length, repeated, entered, rounds, fill: fillAnswer });
    log(`${act}: ${why}`);
    if (act === "skip") return advance();
    if (act === "press") {
      wait("press", t("driveDoing"));
      return void (driveTimer = setTimeout(() => press(element, control), 1300));
    }
    if (act === "search") {
      wait("press", t("driveDoing"));
      return void (driveTimer = setTimeout(() => pressEnter(box, facts(box).control), 1000));
    }
    if (act === "around") return void goAround(control);
    if (act === "stuck") {
      guide = { ...guide, steps: [], circles: true };
      return finish();
    }
    if (act === "type") {
      wait("press", t("driveTyping", text));
      return void (driveTimer = setTimeout(() => type(element, control, text, enter, step.failed), 1000));
    }
    if (act === "enter") {
      wait("press", t("driveDoing"));
      return void (driveTimer = setTimeout(() => pressEnter(element, control), 1000));
    }
    if (act === "count") {
      wait("press", t("driveCounting", control.label, step.set));
      return void (driveTimer = setTimeout(() => count(element, control, step.set), 1000));
    }
    if (act === "ask") return wait("ask", control.label ? t("driveAsk", control.label) : t("driveAskUnnamed"));
    if (act === "ask-fill") return wait("ask-fill", t("driveAskFill", location.hostname));
    if (act === "fill") return fillAndGoOn(element);
    if (act === "choose") return void choose(element, control, step.choice);
    wait("yours", t(why === "repeated" ? "driveRepeated" : why === "captcha" ? "driveCaptcha" : why === "secret" ? "driveSecret" : "driveYours"));
  }

  // Once more with the model told so: the way back here isn't the way to it.
  async function goAround(control) {
    rounds += 1;
    turn = { act: "press", note: t("driveWaiting") };
    render();
    await api.runtime.sendMessage({ type: "UME_GUIDE_AROUND", label: control.label }).catch(() => null);
    if (ui && driving && !asking) ask(true);
  }

  // What it says to do next may still be on its way, such as a suggestion to pick.
  function awaitPage(longest, otherwise) {
    const began = Date.now();
    const look = () => {
      if (!ui || !driving || asking) return;
      if (signature() !== askedSignature) return void (driveTimer = setTimeout(() => ask(false), 600));
      if (Date.now() - began >= longest) return otherwise();
      driveTimer = setTimeout(look, 400);
    };
    driveTimer = setTimeout(look, 400);
  }

  // After something to read, or a box they'd rather leave, the next step;
  // otherwise the page as they've left it.
  function carryOn() {
    const step = guide?.steps[index];
    const more = index < (guide?.steps.length || 0) - 1;
    if (step && more && (step.control == null || isField(elementOf(step)))) return advance();
    ask(true);
  }

  // Their answer to "Press it?" or "Fill in?", a real tap in the bar.
  function allow(yes) {
    const act = turn?.act;
    const element = elementOf(guide?.steps[index]);
    if (!driving || !["ask", "ask-fill"].includes(act)) return;
    if (!element) return ask(true);
    if (act === "ask-fill") {
      fillAnswer = yes ? "yes" : "no";
      api.runtime.sendMessage({ type: "UME_GUIDE_FILL_ANSWER", answer: fillAnswer }).catch(() => {});
      if (yes) return fillAndGoOn(element);
    } else if (yes) return press(element, facts(element).control);
    wait("yours", t("driveYours"));
  }

  async function fillAndGoOn(element) {
    // Once a page: what's still empty after that has nothing saved for it.
    if (filledSignature && filledSignature === askedSignature) return wait("yours", t("driveYours"));
    filledSignature = askedSignature;
    turn = { act: "press", note: t("driveDoing") };
    render();
    await api.runtime.sendMessage({ type: "UME_GUIDE_FILL" }).catch(() => null);
    if (!ui || !driving) return;
    // Nothing saved that fits this one.
    if (!element.value) return wait("yours", t("driveYours"));
    advance();
  }

  // Presses − or + until the number is the one they want.
  async function count(element, control, wanted) {
    clearTimeout(driveTimer);
    if (!ui || !driving) return;
    const key = keyOf(control, wanted);
    const reply = await api.runtime.sendMessage({ type: "UME_GUIDE_PRESSED", key, label: control.label, typed: String(wanted) }).catch(() => null);
    if (!ui || !driving) return;
    if (!reply?.ok) return wait("yours", t("driveYours"));
    pressed.push(key);
    ring(null);
    // Found again each time, since a press can make the page draw it anew.
    const now = () => {
      const counter = visibleControls().map((one) => counters.get(one)).find((one) => one && masked(one.name) === control.label);
      return counter ? { counter, value: countOf(counter) } : null;
    };
    let at = now();
    while (at && at.value !== wanted) {
      const button = at.value < wanted ? at.counter.more : at.counter.less;
      if (button.disabled || button.getAttribute("aria-disabled") === "true") break;
      tap(button);
      const before = at;
      const began = Date.now();
      do {
        await new Promise((resolve) => setTimeout(resolve, 150));
        if (!ui || !driving || asking) return;
        at = now();
      } while ((!at || at.value === before.value) && Date.now() - began < 3000);
      if (!at || Math.abs(wanted - at.value) >= Math.abs(wanted - before.value)) break;
    }
    if (at?.value !== wanted) return wait("yours", t("driveYours"));
    driveTimer = setTimeout(advance, 700);
  }

  async function choose(element, control, choice) {
    const key = keyOf(control, choice);
    const reply = await api.runtime.sendMessage({ type: "UME_GUIDE_PRESSED", key, label: control.label, typed: choice, chosen: true }).catch(() => null);
    if (!ui || !driving) return;
    if (!reply?.ok) return wait("yours", t("driveYours"));
    pressed.push(key);
    const before = signature();
    acting = true;
    answered.add(element);
    const value = [...element.options].find((option) => squash(option.text, 30) === choice).value;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(element, value);
    for (const type of ["input", "change"]) element.dispatchEvent(new Event(type, { bubbles: true }));
    acting = false;
    // Many lists put themselves to use at once.
    settle(before, advance);
  }

  // Goes on once the page has answered what was just typed or chosen, or doesn't.
  function settle(before, otherwise) {
    const began = Date.now();
    const look = () => {
      if (!ui || !driving || asking) return;
      const changed = signature() !== before;
      if (!changed && Date.now() - began < 2500) return void (driveTimer = setTimeout(look, 300));
      // Suggestions, or a button that can be used now: the page is read again.
      if (changed) return void (driveTimer = setTimeout(() => ask(true), 600));
      otherwise();
    };
    clearTimeout(driveTimer);
    driveTimer = setTimeout(look, 700);
  }

  // Stands for Enter among the presses so far.
  const ENTER = "\n";

  // A box to search with, in a form that asks for no more than a search does.
  function canSearch(element) {
    if (!element.matches("input")) return false;
    const form = element.form;
    return searchBox({
      type: element.type, role: element.getAttribute("role"), label: labelOf(element), names: [element.name, element.id, form?.getAttribute("action")],
      inSearch: Boolean(element.closest("[role=search], search")),
      others: Boolean(form) && [...form.querySelectorAll("textarea, input[type=password], input[type=email], input[type=tel], input[type=file]")].some((field) => field !== element && visible(field))
    });
  }

  // The box a search button is for, once it has their words in it.
  function searchBoxOf(button) {
    if (!button.form || !button.matches("button:not([type=button], [type=reset]), input[type=submit], input[type=image]")) return null;
    return [...button.form.elements].find((field) => field.matches("input") && visible(field) && canSearch(field) && field.value && fromGoal(own, field.value)) || null;
  }

  // For a search with no button to press.
  async function pressEnter(element, control) {
    clearTimeout(driveTimer);
    if (!ui || !driving) return;
    if (!element.isConnected || !visible(element) || !canSearch(element)) return ask(true);
    const key = keyOf(control, ENTER);
    const reply = await api.runtime.sendMessage({ type: "UME_GUIDE_PRESSED", key, label: control.label, enter: true }).catch(() => null);
    if (!ui || !driving) return;
    if (!reply?.ok) return wait("yours", t("driveYours"));
    pressed.push(key);
    const before = look();
    ring(null);
    turn = { act: "press", note: t("driveWaiting") };
    render();
    acting = true;
    try {
      element.focus({ preventScroll: true });
      const options = { bubbles: true, cancelable: true, composed: true, key: "Enter", code: "Enter", keyCode: 13, which: 13 };
      const form = element.form;
      // A key pressed by a script doesn't send a form by itself.
      if (element.dispatchEvent(new KeyboardEvent("keydown", options)) && element.dispatchEvent(new KeyboardEvent("keypress", { ...options, charCode: 13 })) && form) {
        const target = form.getAttribute("target");
        if (target) form.setAttribute("target", "_self");
        form.requestSubmit();
        if (target) form.setAttribute("target", target);
      }
      element.dispatchEvent(new KeyboardEvent("keyup", options));
    } finally {
      acting = false;
    }
    expectChange(before);
  }

  // Words from what they asked for, as if typed: many pages answer with suggestions.
  async function type(element, control, text, enter, failed) {
    clearTimeout(driveTimer);
    if (!ui || !driving) return;
    if (!element.isConnected || !visible(element) || describe(element).label !== control.label) return ask(true);
    const key = keyOf(control, failed ? text : undefined);
    const reply = await api.runtime.sendMessage({
      type: "UME_GUIDE_PRESSED", key, label: control.label, typed: text, search: canSearch(element), failed
    }).catch(() => null);
    if (!ui || !driving) return;
    if (!reply?.ok) return wait("yours", t("driveYours"));
    pressed.push(key);
    ring(null);
    turn = { act: "press", note: t("driveWaiting") };
    render();
    const before = signature();
    typedAt = Date.now();
    const date = control.kind === "date";
    acting = true;
    try {
      // A date box would bring up its calendar, over the page.
      if (!date) element.focus({ preventScroll: true });
      // Past any setter the page's framework put on the field, or it won't notice.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(element, text);
      element.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text }));
      element.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, composed: true, key: text.slice(-1) }));
      if (date) element.dispatchEvent(new Event("change", { bubbles: true }));
    } finally {
      acting = false;
    }
    // Long enough for the page to take in what was typed.
    if (enter) return void (driveTimer = setTimeout(() => pressEnter(element, control), 700));
    settle(before, () => {
      acting = true;
      if (!date) element.dispatchEvent(new Event("change", { bubbles: true }));
      element.blur();
      acting = false;
      advance();
    });
  }

  function advance() {
    clearTimeout(driveTimer);
    if (!ui || !guide) return;
    if (index >= guide.steps.length - 1) return ask(false);
    go(index + 1);
    driveSoon();
  }

  function finish() {
    const note = t("driveDone");
    // Only once it has done something: the page may have been right, or no use, from the start.
    if (pressed.length) finished = guide;
    finishedAt = location.href;
    setDriving(false).then(() => render("", note));
  }

  // What the rules need to know about a control that the model needn't.
  function facts(element) {
    const control = describe(element);
    if (isField(element)) names.set(control, element.name);
    const plainLink = element.matches("a[href]") && /^https?:$/.test(element.protocol) && !element.hasAttribute("onclick");
    control.external = element.matches("a[href]") && (element.hasAttribute("download") || !/^(?:https?|javascript):$/.test(element.protocol));
    control.secret = element.type === "password" || /one-time-code|password|\bcc-/.test(element.autocomplete || "");
    const form = element.form || element.closest("form");
    const fields = [...(form ? form.querySelectorAll("input, select, textarea") : all(document, "input, select, textarea"))]
      .filter((field) => visible(field) && !["search", "button", "submit", "reset", "image", "hidden"].includes(field.type));
    // Not what they told Umete to look for, or what the site had ticked already.
    const saved = Boolean(filledSignature) || fillAnswer === "yes";
    const search = !saved && onlySearches(form);
    const hasData = fields.some((field) => !saved && onlySearches(field.form) ? false : field.type === "checkbox" || field.type === "radio"
      ? field.checked && !namedBox(own, labelOf(field)) && (!field.defaultChecked || answered.has(field))
      : field.value && (answered.has(field) || !fromGoal(own, field.value.split(/[,、，]/)[0])));
    // These send nothing when pressed, whatever the site had filled in: a box to type in, a
    // suggestion or a day to pick, and a button that says it opens something.
    const opens = element.matches("input:not([type=submit], [type=image], [type=button], [type=reset]), textarea, select")
      || control.kind === "option" || control.kind === "day"
      || (element.type !== "submit" && element.matches("[aria-expanded], [aria-haspopup]:not([aria-haspopup=false])"));
    control.sends = !plainLink && !opens && (Boolean(form) || hasData);
    const passwords = fields.filter((field) => field.type === "password");
    const signIn = passwords.length === 1 && fields.length <= 4;
    const login = signIn && Boolean(passwords[0].value) && typedHere.has(passwords[0]);
    return { control, page: { hasData, signIn, login, saved, search, captcha: captcha() } };
  }

  // A form that looks something up and asks nothing about the person: where, when and how
  // many, with a Search button. What the site had filled in, such as tonight, isn't theirs.
  function onlySearches(form) {
    if (!form || form.method !== "get") return false;
    const parts = [...form.elements];
    if (parts.some((part) => part.matches("textarea, input[type=password], input[type=email], input[type=tel], input[type=file]")
      || /name|email|tel|address|postal|street|bday|\bcc-|password|one-time/.test(part.autocomplete || ""))) return false;
    return parts.some((part) => part.type === "submit" && looksUp(labelOf(part)));
  }

  // One that's shown and that they haven't solved. Umete never touches it.
  function captcha() {
    const shown = [...document.querySelectorAll("iframe")].some((frame) =>
      /captcha|turnstile|challenges\.cloudflare/i.test(frame.src) && !frame.closest(".grecaptcha-badge") && visible(frame) && frame.offsetHeight > 40);
    const solved = [...document.querySelectorAll("[name=g-recaptcha-response], [name=h-captcha-response], [name=cf-turnstile-response]")].some((field) => field.value);
    return shown && !solved;
  }

  // This control on this state of this page, as a number that says nothing about either.
  // Two boxes can look alike, such as where from and where to, so the site's own name for one counts.
  const names = new WeakMap();
  function keyOf(control, wanted = "") {
    let hash = 0;
    for (const character of `${location.host}${signature()}|${control.kind}|${control.label}|${names.get(control) || ""}${wanted === "" ? "" : `|${wanted}`}`) hash = (hash * 31 + character.codePointAt(0)) | 0;
    return hash;
  }

  // Kept here only, to tell whether a press did anything.
  function look() {
    const chosen = [...document.querySelectorAll("[aria-selected], [aria-checked], [aria-expanded], [aria-pressed]")]
      .map((element) => ["selected", "checked", "expanded", "pressed"].map((state) => element.getAttribute(`aria-${state}`) === "true" ? 1 : 0).join("")).join("") + document.querySelectorAll("input:checked").length;
    return `${location.href}|${visibleControls().length}|${document.body?.innerText}|${chosen}`;
  }

  // Suggestions and calendar days often listen on something inside them.
  function pressTarget(element) {
    if (element.matches("a, button, input, select, summary, label")) return element;
    const box = element.getBoundingClientRect();
    const inner = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return inner && element.contains(inner) ? inner : element;
  }

  async function press(element, control) {
    clearTimeout(driveTimer);
    if (!ui || !driving) return;
    // Still the button it was when it was chosen, or allowed.
    if (!element.isConnected || !visible(element) || describe(element).label !== control.label) return ask(true);
    const key = keyOf(control);
    const reply = await api.runtime.sendMessage({ type: "UME_GUIDE_PRESSED", key, label: control.label, narrows: control.kind === "checkbox" || control.kind === "radio" }).catch(() => null);
    if (!ui || !driving) return;
    if (!reply?.ok) return wait("yours", t("driveYours"));
    pressed.push(key);
    const before = look();
    ring(null);
    turn = { act: "press", note: t("driveWaiting") };
    render();
    // Safari blocks a new tab that no finger opened, so the page opens in this one.
    const link = element.closest("a[target], form[target]");
    const target = link?.getAttribute("target");
    if (link) link.setAttribute("target", "_self");
    tap(pressTarget(element));
    if (link) link.setAttribute("target", target);
    expectChange(before);
  }

  function tap(hit) {
    acting = true;
    try {
      const options = { bubbles: true, cancelable: true, composed: true, view: window };
      // Menus on wide pages open when a pointer comes over them.
      if (!TOUCH) {
        hit.dispatchEvent(new PointerEvent("pointerover", options));
        hit.dispatchEvent(new PointerEvent("pointerenter", { ...options, bubbles: false }));
        hit.dispatchEvent(new MouseEvent("mouseover", options));
        hit.dispatchEvent(new MouseEvent("mouseenter", { ...options, bubbles: false }));
      }
      hit.dispatchEvent(new PointerEvent("pointerdown", options));
      hit.dispatchEvent(new MouseEvent("mousedown", options));
      hit.dispatchEvent(new PointerEvent("pointerup", options));
      hit.dispatchEvent(new MouseEvent("mouseup", options));
      // An SVG has no click().
      if (hit.click) hit.click();
      else hit.dispatchEvent(new MouseEvent("click", options));
    } finally {
      acting = false;
    }
  }

  // A new page starts by itself. This is for a page that changes in place, or doesn't.
  let nothings = 0;
  function expectChange(before) {
    const began = Date.now();
    const check = () => {
      if (!ui || !driving || asking) return;
      if (look() !== before) {
        automaticAsks = 0;
        return void (driveTimer = setTimeout(() => ask(true), 700));
      }
      if (Date.now() - began > 10_000) {
        // Once a page, another way is looked for before it's theirs.
        nothings += 1;
        const told = api.runtime.sendMessage({ type: "UME_GUIDE_NOTHING" }).catch(() => null);
        if (nothings > 1) return wait("yours", t("driveNothing"));
        return void told.then(() => { if (ui && driving && !asking) ask(true); });
      }
      driveTimer = setTimeout(check, 400);
    };
    clearTimeout(driveTimer);
    driveTimer = setTimeout(check, 600);
  }

  function turnIsOver() {
    const element = elementOf(guide?.steps[index]);
    return !element || focused() !== element;
  }

  function log(event) {
    api.runtime.sendMessage({ type: "UME_GUIDE_NOTE", event }).catch(() => {});
  }

  // A link they opened in a new tab themselves: guiding goes on there too. Safari
  // doesn't always say which tab opened another, so the background script is told.
  function noteNewTab(event) {
    if (!event.isTrusted || event.type !== "click") return;
    const link = event.composedPath().find((node) => node.matches?.("a[href]"));
    if (!link || !/^https?:$/.test(link.protocol)) return;
    const named = (link.target || document.querySelector("base[target]")?.target || "").toLowerCase();
    if (!event.metaKey && ["", "_self", "_top", "_parent"].includes(named)) return;
    api.runtime.sendMessage({ type: "UME_GUIDE_OPENS", host: link.host }).catch(() => {});
  }

  // The person did this step: on to the next one, without asking again.
  function noteAction(event) {
    if (acting || event.target === ui?.host) return;
    noteNewTab(event);
    if (event.isTrusted && event.type !== "click") answered.add(event.composedPath()[0]);
    if (event.isTrusted && event.type !== "click" && event.composedPath()[0].type === "password") typedHere.add(event.composedPath()[0]);
    const element = elementOf(guide?.steps[index]);
    if (!element) return;
    const touched = event.composedPath().includes(element) || [...(element.labels || [])].some((label) => event.composedPath().includes(label));
    if (!touched) return;
    const box = ["checkbox", "radio"].includes(element.type);
    const typed = isField(element) && !["button", "submit", "image"].includes(element.type) && !box;
    // A tap in a field only starts the step; leaving it filled finishes it. Filling a
    // saved password comes as one input that no key made.
    if (event.type === "input" && (!typed || (event.inputType && event.inputType !== "insertReplacementText"))) return;
    if (event.type === "click" ? typed || (driving && box) : box ? !element.checked : !element.value) return;
    if (!driving) return go(index + 1);
    clearTimeout(driveTimer);
    if (!typed && !box) {
      turn = { act: "press", note: t("driveWaiting") };
      render();
      return expectChange(look());
    }
    const step = guide.steps[index];
    driveTimer = setTimeout(() => {
      if (!ui || !driving || guide?.steps[index] !== step) return;
      const active = focused();
      // They're already in another field: that one's theirs too, then.
      if (active !== element && active?.matches("input, select, textarea")) return;
      if (typed && !element.value) return;
      // Puts the keyboard away. Safari undoes a list's choice if focus leaves while its menu closes.
      if (!active?.matches("select")) active?.blur?.();
      advance();
    }, 500);
  }

  // They went to another step's field by themselves: that step, then.
  function noteFocus(event) {
    if (acting) return;
    const field = event.composedPath()[0];
    const at = guide ? guide.steps.findIndex((step) => elementOf(step) === field) : -1;
    if (at >= 0 && at !== index && field.matches("input, select, textarea")) {
      clearTimeout(driveTimer);
      go(at);
      if (driving) turn = { act: "yours", note: t("driveYours") };
      render();
    }
    setTimeout(makeRoom, 350);
  }

  function stop() {
    remove();
    api.runtime.sendMessage({ type: "UME_GUIDE_STOP", reason: "from the bar" }).catch(() => {});
  }

  function remove() {
    clearTimeout(changeTimer);
    clearTimeout(driveTimer);
    clearTimeout(slowTimer);
    driving = false;
    turn = null;
    observer?.disconnect();
    observer = null;
    ringed = null;
    guide = null;
    if (ui) document.documentElement.style.removeProperty("padding-bottom");
    ui?.host.remove();
    ui = null;
    document.removeEventListener("click", noteAction, true);
    document.removeEventListener("change", noteAction, true);
    document.removeEventListener("input", noteAction, true);
    document.removeEventListener("focusin", noteFocus, true);
  }

  function show() {
    // One left by a copy of Umete that has since been replaced.
    for (const old of document.querySelectorAll("ume-guide")) old.remove();
    ui = buildUI();
    spoken = "";
    // Started again on the same page, it doesn't go by what came of the last time.
    automaticAsks = empties = nothings = typedAt = 0;
    finished = null;
    document.documentElement.append(ui.host);
    // Room to scroll the page's last button out from under the bar.
    document.documentElement.style.setProperty("padding-bottom", "200px", "important");
    render();
    makeRoom();
    document.addEventListener("click", noteAction, true);
    document.addEventListener("change", noteAction, true);
    document.addEventListener("input", noteAction, true);
    document.addEventListener("focusin", noteFocus, true);
    observer = new MutationObserver(() => {
      // A page that rebuilds its document takes the bar with it.
      if (ui && !ui.host.isConnected) {
        // Another bar is here: this copy of Umete has been replaced.
        if (document.querySelector("ume-guide")) return remove();
        document.documentElement.append(ui.host);
      }
      pageChanged();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden", "open", "disabled"] });
    setTimeout(() => ask(false), SETTLE_MS);
  }

  function hostOf(address) {
    try { return new URL(address).host; } catch (_error) { return ""; }
  }

  let greeting = false;
  async function wake(cameBack = false) {
    if (greeting) return;
    greeting = true;
    try {
      for (const [attempt, delay] of HELLO_DELAYS.entries()) {
        await new Promise((resolve) => setTimeout(resolve, delay));
        const reply = await api.runtime.sendMessage({
          type: "UME_GUIDE_HELLO", host: location.host, referrer: hostOf(document.referrer), attempt: attempt + 1, page: performance.timeOrigin
        }).catch(() => null);
        if (typeof reply?.active !== "boolean") continue;
        if (reply.active) {
          const other = goal !== reply.goal;
          ({ goal, own, pressed, rounds, fillAnswer } = reply);
          driving = reply.driving;
          stalled = false;
          // They went back by themselves, so they've taken over. The page it was started on
          // may be one they had gone back to before that, which says nothing.
          const back = cameBack || (!ui && !reply.first && performance.getEntriesByType("navigation")[0]?.type === "back_forward");
          if (driving && back) await setDriving(false);
          // Started again, or this script was put in twice: the bar that's here goes on.
          else if (ui && !asking && (other || !guide)) ask(true);
          else if (ui) driveSoon();
        }
        if (reply.active && !ui) show();
        else if (!reply.active && ui) remove();
        return;
      }
    } finally {
      greeting = false;
    }
  }

  api.runtime.onMessage.addListener((message) => {
    if (message?.type === "UME_GUIDE_STOPPED") remove();
    return false;
  });
  window.visualViewport?.addEventListener("resize", makeRoom);
  window.visualViewport?.addEventListener("scroll", makeRoom);
  // Back and forward bring a page back as it was, bar and all, even if guiding ended.
  document.addEventListener("visibilitychange", () => { if (!document.hidden && !turn) driveSoon(); });
  window.addEventListener("pageshow", (event) => { if (event.persisted) wake(true); });

  globalThis.__umeGuide = { wake: () => wake() };
  wake();
})();
