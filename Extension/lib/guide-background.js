// "Guide me", the background half. Guiding belongs to one tab at a time and ends by
// itself. While it's on, lib/guide.js runs on each page Safari lets Umete on; a page
// in any other tab is told so and shows nothing. Everything needed is in session
// storage: iOS stops this script whenever it likes, and Safari numbers its tabs afresh
// when it restarts, so a number kept longer could be another tab's.
(function () {
  "use strict";
  const api = browser;
  const STATE_KEY = "ume-guide";
  const SCRIPT_ID = "ume-guide";
  const DEBUG_LOG_KEY = "ume-extension-debug-log";
  const DEBUG_LOG_LIMIT = 64_000;
  const LASTS_MS = 30 * 60_000;
  const TRAIL_LENGTH = 8;
  const BAR_WAIT_MS = 2500;
  const PAGE_SCRIPTS = ["lib/date.js", "lib/drive.js", "lib/guide.js"];
  const FILL_SCRIPTS = ["lib/matcher.js", "lib/dom.js", "lib/date.js", "lib/phone.js", "content.js"];

  const nativeAppIdentifier = api.runtime.getPlatformInfo().then(({ os }) =>
    os === "ios" ? "com.justin.henry.ume.ios" : "com.justin.henry.ume"
  );

  async function sendNative(message) {
    return api.runtime.sendNativeMessage(await nativeAppIdentifier, message);
  }

  // What happened and how long it took, by host: never an address, what a page says,
  // or what was typed.
  let logging = Promise.resolve();
  function log(event) {
    logging = logging.then(async () => {
      const stored = await api.storage.local.get(DEBUG_LOG_KEY);
      const entry = `[${new Date().toISOString()}] GUIDE ${event}\n`;
      await api.storage.local.set({ [DEBUG_LOG_KEY]: ((stored[DEBUG_LOG_KEY] || "") + entry).slice(-DEBUG_LOG_LIMIT) });
    }).catch(() => {});
    return logging;
  }

  async function currentState() {
    const state = await UmeSession.get(STATE_KEY);
    if (!state) return null;
    if (state.until > Date.now()) return state;
    await stop("time ran out");
    return null;
  }

  async function register() {
    const registered = await api.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] }).catch(() => []);
    if (registered.length) return;
    await api.scripting.registerContentScripts([{
      id: SCRIPT_ID,
      js: PAGE_SCRIPTS,
      matches: ["<all_urls>"],
      runAt: "document_idle",
      persistAcrossSessions: false
    }]).catch((error) => log(`could not register: ${error.message}`));
  }

  // Runs the bar in the page in front, which was open before the script was registered.
  // A page can refuse it without an error: that's only in the results.
  async function inject(tabId) {
    const results = await api.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: PAGE_SCRIPTS })
      .catch((error) => [{ error }]);
    const errors = (results || []).map((result) => result?.error).filter(Boolean).map((error) => error.message || String(error));
    if (errors.length || !results?.length) await log(`could not run in the page: ${errors.join("; ") || "no page answered"}`);
  }

  // What the page has of Umete, for the log, when the bar doesn't come.
  async function inspect(tabId) {
    const [result] = await api.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: () => [
        `scripts ${Boolean(globalThis.UmeDrive)}/${Boolean(globalThis.__umeGuide)}`, `messages ${typeof globalThis.browser?.runtime?.sendMessage}`,
        document.readyState, document.visibilityState, location.protocol
      ].join(", ")
    }).catch((error) => [{ error }]) || [];
    await log(`the page: ${result?.result || result?.error?.message || result?.error || "no answer"}`);
  }

  // Who waits for a tab's bar, by tab.
  const waiting = new Map();
  function barShown(tabId) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => { waiting.delete(tabId); resolve(false); }, BAR_WAIT_MS);
      waiting.set(tabId, () => { clearTimeout(timer); waiting.delete(tabId); resolve(true); });
    });
  }

  async function start({ tabId, goal, driving }) {
    await stop("started again");
    await UmeSession.set(STATE_KEY, {
      tabs: [tabId], goal: String(goal || "").slice(0, 300), until: Date.now() + LASTS_MS, trail: [],
      driving: Boolean(driving && goal), pressed: [], fill: {}, words: {}
    });
    await log(driving ? "started driving" : "started");
    await register();
    for (const attempt of [1, 2]) {
      const shown = barShown(tabId);
      await inject(tabId);
      if (await shown) return { ok: true };
      await log(`no bar after try ${attempt}`);
      await inspect(tabId);
      // Stopped, or started again, while waiting.
      if (!(await currentState())?.tabs.includes(tabId)) return { ok: true };
    }
    await stop("the bar never came up");
    return { ok: false, noBar: true };
  }

  async function stop(reason) {
    const state = await UmeSession.get(STATE_KEY);
    await UmeSession.remove(STATE_KEY);
    await api.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] }).catch(() => {});
    if (state) await log(`stopped: ${reason}`);
    for (const tabId of state?.tabs || []) {
      api.tabs.sendMessage(tabId, { type: "UME_GUIDE_STOPPED" }, { frameId: 0 }).catch(() => {});
    }
    return { ok: true };
  }

  // Whether this tab is the one being guided. A page it opened in a new tab is too.
  async function hello(message, tab) {
    const state = await currentState();
    if (!state) return { active: false };
    if (!state.tabs.includes(tab.id)) {
      const opened = tab.openerTabId != null ? state.tabs.includes(tab.openerTabId) : UmeDrive.opened(state.opens, {
        host: message.host, referrer: message.referrer, now: Date.now()
      });
      if (!opened) {
        log(`page ${message.host}: tab ${tab.id} isn't the one being guided (${state.tabs.join(", ")})`);
        return { active: false };
      }
      state.tabs.push(tab.id);
      delete state.opens;
      await UmeSession.set(STATE_KEY, state);
    }
    // The page it was started on, by when that page came to be: each answer may be missed.
    if (state.first == null) {
      state.first = Number(message.page) || 0;
      await UmeSession.set(STATE_KEY, state);
    }
    log(`page ${message.host}: bar shown, background answered on try ${message.attempt}`);
    waiting.get(tab.id)?.();
    return {
      active: true, first: state.first === message.page, driving: state.driving, goal: state.goal, own: UmeDrive.ownWords(state.goal, state.words), pressed: state.pressed, rounds: state.rounds || 0, fillAnswer: state.fill[hostOf(tab)]
    };
  }

  function hostOf(tab) {
    try { return new URL(tab.url).host; } catch (_error) { return ""; }
  }

  async function change(tab, edit) {
    const state = await currentState();
    if (!state?.tabs.includes(tab.id)) return { ok: false, stopped: true };
    if (edit(state) === false) return { ok: false };
    await UmeSession.set(STATE_KEY, state);
    return { ok: true };
  }

  // They're opening a link in a new tab: the page that comes of it is guided too (hello).
  function opens(message, tab) {
    return change(tab, (state) => { state.opens = { to: String(message.host), from: hostOf(tab), at: Date.now() }; });
  }

  function drive(message, tab) {
    log(message.on ? "driving" : "driving paused");
    return change(tab, (state) => {
      if (message.on && !state.goal) return false;
      state.driving = Boolean(message.on);
    });
  }

  // Counted before the press, since the page may be gone right after it.
  function pressed(message, tab) {
    log(`page ${hostOf(tab)}: ${message.typed ? "typed" : message.enter ? "pressed Enter" : "pressed"}`);
    return change(tab, (state) => {
      if (!state.driving || state.pressed.length >= UmeDrive.MAX_PRESSES) return false;
      state.pressed.push(message.key);
      if (message.failed) state.tried = [...(state.tried || []), String(message.failed)];
      // What a page of results is about, if this was typed into a box to search with.
      if (message.typed) state.searched = message.search ? { text: String(message.typed), label: String(message.label) } : null;
      // Nothing after a filter is the filter's doing, not the word's.
      if (message.narrows) state.searched = null;
      const label = `"${String(message.label).slice(0, 60)}"`;
      const text = `"${String(message.typed).slice(0, 60)}"`;
      const done = message.typed ? (message.chosen ? `${text} was chosen in ${label}` : `${text} was typed into ${label}`)
        : message.enter ? `Enter was pressed in ${label}` : `${label} was pressed`;
      if (state.trail.length) state.trail[state.trail.length - 1] += ` Then ${done}.`;
    });
  }

  // So that the model takes another way.
  function nothing(tab) {
    log(`page ${hostOf(tab)}: nothing happened`);
    return change(tab, (state) => {
      if (state.trail.length) state.trail[state.trail.length - 1] += " Nothing happened, so that one leads nowhere.";
    });
  }

  // It was about to press something it had pressed on this same page before.
  function around(message, tab) {
    log(`page ${hostOf(tab)}: came round to the same place`);
    return change(tab, (state) => {
      state.rounds = (state.rounds || 0) + 1;
      const label = `"${String(message.label).slice(0, 60)}"`;
      if (state.trail.length) state.trail[state.trail.length - 1] += ` ${label} was pressed here before and led back to this page, so it leads nowhere. Take another way, such as this site's own search.`;
    });
  }

  function fillAnswer(message, tab) {
    return change(tab, (state) => { state.fill[hostOf(tab)] = message.answer === "yes" ? "yes" : "no"; });
  }

  // What they asked for in the page's language, once per language. Only the request and
  // a language code go into it, so a website has no say in what counts as their words.
  async function translate(state, page, theirs, tab) {
    const language = UmeDrive.pageLanguage(page?.language, page?.text);
    if (!state.driving || state.words[language] || !UmeDrive.needsWords(state.goal, language, theirs)) return state;
    const began = Date.now();
    const result = await sendNative({ type: "UME_GUIDE_WORDS", goal: state.goal, language })
      .catch((error) => ({ ok: false, error: error.message }));
    const words = result?.ok ? result.words : null;
    log(`their words in ${language}: ${words ? words.length : result?.error || "nothing came back"}, ${((Date.now() - began) / 1000).toFixed(1)} s`);
    // Without them it goes on in their own words, and tries again on the next page.
    if (!words) return state;
    const saved = await change(tab, (now) => { now.words = { ...now.words, [language]: words }; });
    return saved.stopped ? null : { ...state, words: { ...state.words, [language]: words } };
  }

  // Their short forms in full, such as New York for NYC, asked for only once the model has
  // wanted to type something they didn't write. Like a translation, it's made from the
  // request alone. Kept apart, as nothing they wrote needs replacing. Returns all the
  // words so far, or null if guiding was stopped.
  async function spellOut(state, language, tab) {
    const kept = `${language} in full`;
    if (!language || state.words[kept] || state.words[language]) return state.words;
    const result = await sendNative({ type: "UME_GUIDE_WORDS", goal: state.goal, language })
      .catch((error) => ({ ok: false, error: error.message }));
    const words = result?.ok ? result.words : null;
    log(`their words in full: ${words ? words.length : result?.error || "nothing came back"}`);
    if (!words) return state.words;
    const all = { ...state.words, [kept]: words };
    const saved = await change(tab, (now) => { now.words = { ...now.words, [kept]: words }; });
    return saved.stopped ? null : all;
  }

  async function ask(message, tab) {
    const before = await currentState();
    if (!before?.tabs.includes(tab.id)) return { ok: false, stopped: true };
    const state = await translate(before, message.page, message.language, tab);
    if (!state) return { ok: false, stopped: true };
    let own = UmeDrive.ownWords(state.goal, state.words);
    const pageLanguage = UmeDrive.pageLanguage(message.page?.language, message.page?.text);
    const words = state.words[pageLanguage] || [];
    const tried = state.tried || [];
    const began = Date.now();
    const host = message.page?.host || "";
    const result = await sendNative({
      type: "UME_GUIDE_ASK",
      page: message.page,
      language: message.language,
      goal: state.goal,
      trail: state.trail,
      driving: state.driving,
      words: UmeDrive.untried(words, tried)
    }).catch((error) => ({ ok: false, error: error.message }));
    const seconds = ((Date.now() - began) / 1000).toFixed(1);
    if (!result?.ok) {
      log(`page ${host}: no answer after ${seconds} s: ${result?.error || "nothing came back"}`);
      return { ok: false, error: result?.error || "", refusal: result?.refusal || "" };
    }
    result.guide.steps = UmeDrive.joinEnter(result.guide.steps);
    const kindOf = (step) => message.page.controls[step.control]?.kind;
    if (state.driving && result.guide.steps.some((step) => step.type !== undefined && UmeDrive.takesWords(kindOf(step)) && !UmeDrive.typing(own, kindOf(step), step.type))) {
      const spelled = await spellOut(state, pageLanguage || String(message.language || "").split("-")[0], tab);
      if (!spelled) return { ok: false, stopped: true };
      own = UmeDrive.ownWords(state.goal, spelled);
    }
    for (const step of result.guide.steps) {
      if (step.type === undefined) continue;
      step.type = UmeDrive.typing(own, kindOf(step), step.type);
      if (!step.type) {
        delete step.type;
        if (UmeDrive.takesWords(kindOf(step))) step.left = true;
        log(`page ${host}: left out text that isn't in what they asked for`);
        continue;
      }
      const type = UmeDrive.pageWords(step.type, words, pageLanguage, tried);
      if (type === step.type) continue;
      log(`page ${host}: typing their words in ${pageLanguage}`);
      step.say = String(step.say ?? "").replaceAll(step.type, type);
      step.type = type;
    }
    if (result.guide.nothing) searchAgain(result.guide, state, message.page, words, pageLanguage, tried);
    log(`page ${host}: ${result.guide.steps.length} steps in ${seconds} s, ${message.page.controls.length} controls`);
    // Read again: guiding may have been stopped while the model thought.
    const now = await currentState();
    if (now) {
      now.trail = [...now.trail, `${host}: ${result.guide.page}`].slice(-TRAIL_LENGTH);
      // Only the trail: not worth losing the answer over.
      await UmeSession.set(STATE_KEY, now).catch((error) => log(`could not save the trail: ${error.message}`));
    }
    return { ok: true, guide: result.guide, own };
  }

  // A search that found nothing is tried again with another way sites write their words.
  // Which one, and that it's done at all, isn't left to the model: it's the page's step.
  function searchAgain(guide, state, page, words, language, tried) {
    const next = state.driving && state.searched && UmeDrive.another(state.searched.text, words, language, tried);
    log(`page ${page.host}: found nothing${next ? ", another word next" : ""}`);
    if (!next) return;
    const boxes = page.controls.map((control, index) => ({ ...control, index })).filter((control) => control.searches && !control.disabled);
    const box = boxes.find((control) => control.label === state.searched.label) || boxes[0];
    if (box) guide.steps = [{ say: "", control: box.index, careful: false, type: next.text, enter: true, failed: next.failed }];
  }

  // Umete's own Fill, from the bar: matched on this device only.
  async function fill(tab) {
    const state = await currentState();
    if (!state?.tabs.includes(tab.id)) return { ok: false };
    const result = await sendNative({ type: "UME_GET_ANSWERS" });
    if (!result?.ok) return { ok: false, error: result?.error };
    await api.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, files: FILL_SCRIPTS });
    const filled = await api.tabs.sendMessage(tab.id, { type: "UME_FILL", answers: result.answers || [], keepTheirs: true }, { frameId: 0 });
    return { ok: true, filled: filled?.filled || 0 };
  }

  api.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const tab = sender?.tab;
    let work;
    if (message?.type === "UME_GUIDE_START") work = start(message);
    else if (message?.type === "UME_GUIDE_STOP") work = stop(message.reason || "by hand");
    else if (message?.type === "UME_GUIDE_LOG" && !tab) work = log(message.event);
    else if (message?.type === "UME_GUIDE_HELLO" && tab) work = hello(message, tab);
    else if (message?.type === "UME_GUIDE_ASK" && tab) work = ask(message, tab);
    else if (message?.type === "UME_GUIDE_FILL" && tab) work = fill(tab);
    else if (message?.type === "UME_GUIDE_OPENS" && tab) work = opens(message, tab);
    else if (message?.type === "UME_GUIDE_DRIVE" && tab) work = drive(message, tab);
    else if (message?.type === "UME_GUIDE_PRESSED" && tab) work = pressed(message, tab);
    else if (message?.type === "UME_GUIDE_NOTHING" && tab) work = nothing(tab);
    else if (message?.type === "UME_GUIDE_AROUND" && tab) work = around(message, tab);
    else if (message?.type === "UME_GUIDE_FILL_ANSWER" && tab) work = fillAnswer(message, tab);
    else if (message?.type === "UME_GUIDE_NOTE" && tab) work = log(`page ${hostOf(tab)}: ${message.event}`);
    else return false;
    work.then(sendResponse, (error) => {
      log(`error in ${message.type}: ${error.message}`);
      sendResponse({ ok: false, error: error.message });
    });
    return true;
  });
})();
