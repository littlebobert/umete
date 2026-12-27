(() => {
  "use strict";

  const api = browser;
  const learnButton = document.getElementById("learn");
  const fillButton = document.getElementById("fill");
  const undoButton = document.getElementById("undo");
  const status = document.getElementById("status");
  const activity = document.getElementById("activity");
  const activityLabel = document.getElementById("activity-label");
  const getStarted = document.getElementById("get-started");
  const readyContent = document.getElementById("ready-content");
  const openAppButton = document.getElementById("open-app");
  const openSettingsButton = document.getElementById("open-settings");
  const openDebugLogButton = document.getElementById("open-debug-log");
  const closeDebugLogButton = document.getElementById("close-debug-log");
  const deleteDebugLogButton = document.getElementById("delete-debug-log");
  const copyDebugLogButton = document.getElementById("copy-debug-log");
  const emailDebugLogButton = document.getElementById("email-debug-log");
  const debugLogPanel = document.getElementById("debug-log-panel");
  const debugLogText = document.getElementById("debug-log-text");
  const DEBUG_LOG_KEY = "ume-extension-debug-log";
  const DEBUG_LOG_LIMIT = 64_000;
  const { t, plural } = UmeI18n;
  UmeI18n.localizeDocument(document);

  // "Filled 3 fields, including 1 AI match." English pluralizes both counts.
  function filledWithAI(total, aiFilled) {
    const key = total === 1 ? "filledWithAI_one" : `filledWithAI_other_${aiFilled === 1 ? "one" : "other"}`;
    return t(key, total, aiFilled);
  }

  const CONTENT_SCRIPT_FILES = ["lib/matcher.js", "lib/dom.js", "lib/date.js", "lib/phone.js", "content.js"];
  const AI_SCHEMA_KEYS = [
    "accessibleDescription", "accessibleName", "answerType", "autocomplete", "form", "group",
    "groupName", "id", "inputType", "kind", "label", "name", "options", "placeholder",
    "required", "section", "tableHeaders", "userLabel"
  ];
  let debugLoggingEnabled = false;
  let busy = false;
  let cachedAnswers = [];
  // The saved answers before and after the last Remember, while it can be undone.
  let lastRemember = null;

  async function injectContentScript(tabId) {
    if (api.scripting?.executeScript) {
      await api.scripting.executeScript({
        target: { tabId, frameIds: [0] },
        files: CONTENT_SCRIPT_FILES
      });
      return;
    }
    if (api.tabs.executeScript) {
      for (const file of CONTENT_SCRIPT_FILES) {
        await api.tabs.executeScript(tabId, { file, frameId: 0 });
      }
      return;
    }
    throw new Error(t("errNoOnDemand"));
  }

  async function ensureContentScript(tabId) {
    try {
      const response = await api.tabs.sendMessage(tabId, { type: "UME_PING" }, { frameId: 0 });
      if (response?.ready) return;
    } catch (_error) {
      // The script is intentionally absent until the user invokes Umete on this tab.
    }
    await injectContentScript(tabId);
    const response = await api.tabs.sendMessage(tabId, { type: "UME_PING" }, { frameId: 0 });
    if (!response?.ready) throw new Error(t("errCouldNotStart"));
  }

  async function sendMessage(tabId, message) {
    try {
      await ensureContentScript(tabId);
      return await api.tabs.sendMessage(tabId, message, { frameId: 0 });
    } catch (error) {
      throw new Error(t("errCommunicate", error.message || "").trim());
    }
  }

  const nativeAppIdentifier = api.runtime.getPlatformInfo().then(({ os }) =>
    os === "ios" ? "com.justin.henry.ume.ios" : "com.justin.henry.ume"
  );

  async function sendNative(message) {
    return api.runtime.sendNativeMessage(await nativeAppIdentifier, message);
  }

  async function appendDebug(event, details = {}) {
    if (!debugLoggingEnabled) return;
    try {
      const stored = await api.storage.local.get(DEBUG_LOG_KEY);
      const previous = stored[DEBUG_LOG_KEY] || "";
      const entry = `[${new Date().toISOString()}] ${event}\n${JSON.stringify(details, null, 2)}\n\n`;
      await api.storage.local.set({ [DEBUG_LOG_KEY]: (previous + entry).slice(-DEBUG_LOG_LIMIT) });
    } catch (_error) {
      // Diagnostics must never interrupt filling.
    }
  }

  async function refreshDebugLog() {
    const stored = await api.storage.local.get(DEBUG_LOG_KEY);
    const existing = stored[DEBUG_LOG_KEY] || "";
    if (!debugLoggingEnabled) {
      // The switch is under AI Provider in the Mac app and AI Matching on iOS.
      const { os = "" } = await api.runtime.getPlatformInfo();
      const suffix = os === "ios" ? "_ios" : "";
      debugLogText.value = existing
        ? `${existing}\n\n${t(`loggingOffWithEntries${suffix}`)}`
        : t(`loggingOff${suffix}`);
      return;
    }
    debugLogText.value = existing || t("noDebugEntries");
  }

  // Passports are matched locally only. Contacts are split into one sanitized
  // entry per part ("Doctor 2, Cardiologist phone") so the AI can place them
  // without seeing their labels, which are often the person's name. An address
  // is split the same way, each part named only "City", "ZIP or postal code",
  // and so on, for the address fields local matching didn't recognize. As in
  // local matching, that's only with one saved address: with several, there's
  // no telling whose city a field wants.
  function aiSavedEntries(answers) {
    const addressCount = answers.filter((answer) => UmeMatcher.answerType(answer) === "address").length;
    const contacts = answers.filter((answer) => UmeMatcher.answerType(answer) === "contact");
    const totals = {};
    for (const contact of contacts) {
      const category = UmeMatcher.contactCategory(contact);
      totals[category] = (totals[category] || 0) + 1;
    }
    const seen = {};
    return answers.flatMap((answer, index) => {
      const type = UmeMatcher.answerType(answer);
      if (type === "passport") return [];
      if (type === "address") {
        if (addressCount !== 1) return [];
        return UmeMatcher.addressParts(answer).map(({ part, entry }) => ({ key: `saved-${index}-${part}`, ...entry }));
      }
      if (type === "contact") {
        const category = UmeMatcher.contactCategory(answer);
        seen[category] = (seen[category] || 0) + 1;
        const number = totals[category] > 1 ? seen[category] : undefined;
        return UmeMatcher.contactParts(answer, number).map(({ part, entry }) => ({ key: `saved-${index}-${part}`, ...entry }));
      }
      return [{ key: `saved-${index}`, ...answer }];
    });
  }

  // With debug logging on, notes what the phone fields Fill wrote to hold a
  // little later: a site can reformat the number, swap the field for a new
  // one, or load its own number after Fill. Shapes only, never the number.
  const PHONE_RECHECK_DELAY = 1500;
  async function logPhoneFieldsLater(tabId, localResult, filledAt) {
    if (!debugLoggingEnabled || !localResult?.phoneDiagnostics?.length) return;
    try {
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, PHONE_RECHECK_DELAY - (Date.now() - filledAt))));
      const state = await sendMessage(tabId, { type: "UME_PHONE_FIELDS" });
      await appendDebug("PHONE FIELDS LATER", { afterMilliseconds: Date.now() - filledAt, fields: state?.fields || [] });
    } catch (_error) {
      // Diagnostics must never interrupt filling.
    }
  }

  function schemaForAI(source, identityKey, identityValue) {
    const result = { [identityKey]: identityValue };
    for (const key of AI_SCHEMA_KEYS) {
      if (source?.[key] !== undefined) result[key] = source[key];
    }
    return result;
  }

  async function activeTab() {
    const [tab] = await api.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !/^https?:/.test(tab.url || "")) throw new Error(t("errOpenWebPage"));
    return tab;
  }

  // Fill is the main button once there's something to fill with; until then
  // it's off, and Remember is the one to press.
  function updateButtons() {
    const hasAnswers = cachedAnswers.length > 0;
    learnButton.disabled = busy;
    fillButton.disabled = busy || !hasAnswers;
    undoButton.disabled = busy;
    fillButton.classList.toggle("primary", hasAnswers);
    learnButton.classList.toggle("primary", !hasAnswers);
  }

  function setBusy(nextBusy, message = t("working")) {
    busy = nextBusy;
    updateButtons();
    activity.hidden = !nextBusy;
    activityLabel.textContent = message;
  }

  function setActivity(message) {
    activityLabel.textContent = message;
  }

  // A new message replaces the last one, and with it the offer to undo.
  function show(message, isError = false, remember = null) {
    status.textContent = message;
    status.classList.toggle("error", isError);
    lastRemember = remember;
    undoButton.hidden = !remember;
  }

  async function loadOnboardingState() {
    const result = await sendNative({ type: "UME_GET_ONBOARDING_STATE" });
    if (!result?.ok) throw new Error(result?.error || t("errSetupStatus"));
    return Boolean(result.complete);
  }

  async function refreshDebugLoggingState() {
    try {
      const result = await sendNative({ type: "UME_GET_DEBUG_LOGGING_STATE" });
      debugLoggingEnabled = Boolean(result?.ok && result.enabled);
    } catch (_error) {
      debugLoggingEnabled = false;
    }
    openDebugLogButton.hidden = false;
  }

  // Opens the Umete app. On the Mac the native handler launches it. iOS gives a Safari
  // extension's native handler no way to open its app (NSExtensionContext.open always
  // fails there), so on iOS the current tab follows a ume:// link: Safari asks to open
  // Umete and leaves the page as it was. The popup then closes, since Safari's question
  // waits behind it. (Following the link from the popup itself leaves an empty tab.)
  async function openUmeteApp(destination, nativeType) {
    const { os = "" } = await api.runtime.getPlatformInfo();
    if (os !== "ios") return sendNative({ type: nativeType });
    const [tab] = await api.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error(t(destination === "settings" ? "errSettingsOpen" : "errFinishSetup"));
    await api.tabs.update(tab.id, { url: `ume://${destination}` });
    return { ok: true };
  }

  async function openCompanionApp() {
    openAppButton.disabled = true;
    try {
      const result = await openUmeteApp("onboarding", "UME_OPEN_APP");
      if (!result?.ok) throw new Error(result?.error || t("errFinishSetup"));
      window.close();
    } catch (error) {
      openAppButton.disabled = false;
      getStarted.querySelector("p").textContent = error.message || t("errFinishSetup");
    }
  }

  async function openSettings() {
    openSettingsButton.disabled = true;
    try {
      const result = await openUmeteApp("settings", "UME_OPEN_SETTINGS");
      if (!result?.ok) throw new Error(result?.error || t("errSettingsOpen"));
      window.close();
    } catch (error) {
      openSettingsButton.disabled = false;
      show(error.message || t("errSettingsOpen"), true);
    }
  }

  async function loadNativeAnswers() {
    const result = await sendNative({ type: "UME_GET_ANSWERS" });
    if (!result?.ok) throw new Error(result?.error || t("errAnswersUnavailable"));
    return result.answers || [];
  }

  async function migrateLegacyAnswers(answers) {
    const { answers: legacy = [] } = await api.storage.local.get("answers");
    if (!legacy.length) return answers;
    const merged = UmeMatcher.mergeEntries(answers, legacy);
    const result = await sendNative({ type: "UME_SAVE_ANSWERS", answers: merged });
    if (!result?.ok) throw new Error(result?.error || t("errMigrate"));
    await api.storage.local.remove("answers");
    return merged;
  }

  async function refreshAnswers() {
    cachedAnswers = await migrateLegacyAnswers(await loadNativeAnswers());
    updateButtons();
    return cachedAnswers;
  }

  async function saveAnswers(tab, answers, errorKey) {
    const saved = await sendNative({ type: "UME_SAVE_ANSWERS", answers });
    if (!saved?.ok) throw new Error(saved?.error || t(errorKey));
    cachedAnswers = answers;
    api.runtime.sendMessage({ type: "UME_ANSWERS_CHANGED" }).catch(() => {});
    api.tabs.sendMessage(tab.id, { type: "UME_REPORT_FIELDS" }, { frameId: 0 }).catch(() => {});
  }

  async function learn() {
    setBusy(true, t("readingFields"));
    try {
      const tab = await activeTab();
      const result = await sendMessage(tab.id, { type: "UME_COLLECT" });
      const incoming = result?.answers || [];
      if (!incoming.length) throw new Error(t("errNoFields"));
      // A page's address and passport go into one saved answer each.
      const { answers: merged, structured } = UmeMatcher.rememberAnswers(cachedAnswers, incoming, {
        address: t("newAddressLabel"),
        passport: t("newPassportLabel"),
        // For a field that didn't say what it was (UmeMatcher.rememberAnswers).
        email: t("newEmailLabel"),
        phone: t("newPhoneLabel")
      });
      const before = cachedAnswers;
      await saveAnswers(tab, merged, "errSave");
      const note = structured.length === 2 ? t("rememberedAddressAndPassport")
        : structured[0] === "address" ? t("rememberedAddress")
          : structured[0] === "passport" ? t("rememberedPassport") : "";
      show([plural("remembered", incoming.length), note].filter(Boolean).join(" "), false, { before, after: merged });
    } catch (error) {
      show(error.message || t("errRead"), true);
    } finally {
      setBusy(false);
      await refreshAnswers().catch(() => {});
    }
  }

  // Takes back the last Remember, for as long as the popup that did it is open:
  // a slip of the finger otherwise leaves a page's fields among the answers,
  // or a half-typed value over a good one.
  async function undo() {
    const remember = lastRemember;
    if (!remember) return;
    setBusy(true);
    try {
      const tab = await activeTab();
      const restored = UmeMatcher.undoRemember(remember.before, remember.after, await loadNativeAnswers());
      await saveAnswers(tab, restored, "errUndo");
      show(t("undone"));
    } catch (error) {
      // Still there to try again.
      show(error.message || t("errUndo"), true, remember);
    } finally {
      setBusy(false);
      await refreshAnswers().catch(() => {});
    }
  }

  async function fill() {
    setBusy(true, t("matching"));
    let locallyFilled = 0;
    try {
      const tab = await activeTab();
      const answers = await refreshAnswers();
      await refreshDebugLoggingState();
      await appendDebug("FILL START", { url: tab.url, tabId: tab.id, savedAnswerCount: answers.length });
      if (!answers.length) throw new Error(t("errRememberFirst"));

      const localResult = await sendMessage(tab.id, { type: "UME_FILL", answers, diagnostics: debugLoggingEnabled });
      const filledAt = Date.now();
      await appendDebug("LOCAL FILL RESPONSE", localResult || { response: null });
      locallyFilled = localResult?.filled || 0;
      const schemaResult = await sendMessage(tab.id, { type: "UME_SCHEMAS", answers });
      await appendDebug("SCHEMA RESPONSE", {
        fieldCount: schemaResult?.fields?.length || 0,
        fields: (schemaResult?.fields || []).map(({ options, ...field }) => ({ ...field, optionCount: options?.length || 0 }))
      });
      const fields = schemaResult?.fields || [];

      if (!fields.length) {
        show(locallyFilled
          ? plural("filled", locallyFilled)
          : t("noMatchesFillOnce"));
        await logPhoneFieldsLater(tab.id, localResult, filledAt);
        return;
      }

      setActivity(t("askingAI"));
      const aiValues = aiSavedEntries(answers);
      const saved = aiValues.map((answer) => schemaForAI(answer, "key", answer.key));
      const sanitizedFields = fields.map((field) => schemaForAI(field, "field", field.field));
      const nativeResult = await sendNative({ type: "UME_MAP_FIELDS", saved, fields: sanitizedFields });
      await appendDebug("NATIVE AI RESPONSE", {
        ok: nativeResult?.ok,
        error: nativeResult?.error || null,
        mappings: nativeResult?.mappings || []
      });
      if (!nativeResult?.ok) throw new Error(nativeResult?.error || t("errAIMapping"));

      setActivity(t("applying"));
      const aiResult = await sendMessage(tab.id, {
        type: "UME_APPLY_MAPPINGS",
        mappings: nativeResult.mappings || [],
        values: aiValues
      });
      await appendDebug("AI APPLY RESPONSE", aiResult || { response: null });
      const aiFilled = aiResult?.filled || 0;
      const total = locallyFilled + aiFilled;
      await appendDebug("FILL COMPLETE", { locallyFilled, aiFilled, total });
      show(total
        ? (aiFilled ? filledWithAI(total, aiFilled) : plural("filled", total))
        : t("noMatches"));
      await logPhoneFieldsLater(tab.id, localResult, filledAt);
    } catch (error) {
      const message = error.message || t("errFill");
      await appendDebug("FILL ERROR", { message, stack: error.stack || null, locallyFilled });
      show(locallyFilled
        ? plural("filledLocallyAIUnavailable", locallyFilled, message)
        : message, true);
    } finally {
      setBusy(false);
      await refreshAnswers().catch(() => {});
    }
  }

  // Optional toolbar badge. Turning it on asks Safari for access to all websites,
  // then registers detect.js so pages are checked for forms. Off by default.
  const FORM_BADGE_KEY = "ume-form-badge";
  const DETECT_SCRIPT_ID = "ume-detect";
  const formBadgeOption = document.getElementById("form-badge-option");
  const formBadgeToggle = document.getElementById("form-badge");
  const supportsFormBadge = Boolean(api.scripting?.registerContentScripts && api.permissions?.request && api.action?.setBadgeText);

  async function loadFormBadgeState() {
    if (!supportsFormBadge) return;
    const stored = await api.storage.local.get(FORM_BADGE_KEY);
    formBadgeToggle.checked = Boolean(stored[FORM_BADGE_KEY]);
    formBadgeOption.hidden = false;
  }

  async function enableFormBadge(permissionRequest) {
    const granted = await permissionRequest.catch(() => false);
    if (!granted) {
      formBadgeToggle.checked = false;
      show(t("badgeNeedsAccess"), true);
      return;
    }
    try {
      await api.scripting.registerContentScripts([{
        id: DETECT_SCRIPT_ID,
        js: ["detect.js"],
        matches: ["<all_urls>"],
        runAt: "document_idle",
        persistAcrossSessions: true
      }]);
    } catch (error) {
      if (!/already|exist|duplicate/i.test(error.message || "")) throw error;
    }
    await api.storage.local.set({ [FORM_BADGE_KEY]: true });
    const tab = await activeTab().catch(() => null);
    if (tab) await api.tabs.sendMessage(tab.id, { type: "UME_REPORT_FIELDS" }, { frameId: 0 }).catch(() => {});
    show(t("badgeOn"));
  }

  async function disableFormBadge() {
    await api.scripting.unregisterContentScripts({ ids: [DETECT_SCRIPT_ID] }).catch(() => {});
    await api.storage.local.set({ [FORM_BADGE_KEY]: false });
    show(t("badgeOff"));
  }

  formBadgeToggle.addEventListener("change", () => {
    // permissions.request must start synchronously inside the user gesture.
    const request = formBadgeToggle.checked ? api.permissions.request({ origins: ["<all_urls>"] }) : null;
    const change = request ? enableFormBadge(request) : disableFormBadge();
    change.catch((error) => {
      formBadgeToggle.checked = !formBadgeToggle.checked;
      show(error.message || t("errBadge"), true);
    });
  });

  // "Guide me": a bar that says what each page wants, from page
  // to page (lib/guide.js).
  const guideSection = document.getElementById("guide");
  const guideGoal = document.getElementById("guide-goal");
  const guideStart = document.getElementById("guide-start");
  const guideDrive = document.getElementById("guide-drive");
  const GUIDE_STATE_KEY = "ume-guide";
  // What they've typed and not started yet, for the tab they typed it in. Closing the
  // popup throws the page away. Only in memory: it's gone when Safari quits.
  const GUIDE_DRAFT_KEY = "ume-guide-draft";
  let guiding = false;
  let guideTab = null;

  async function loadGuideState() {
    if (!api.scripting?.registerContentScripts) return;
    const state = (await api.storage.session.get(GUIDE_STATE_KEY))[GUIDE_STATE_KEY];
    // Guiding in another tab: here the button moves it to this one.
    const tab = guideTab = await activeTab().catch(() => null);
    guiding = Boolean(state && state.until > Date.now() && state.tabs.includes(tab?.id));
    const draft = (await api.storage.session.get(GUIDE_DRAFT_KEY))[GUIDE_DRAFT_KEY];
    guideGoal.value = draft?.text && draft.tab === tab?.id ? draft.text : guiding ? state.goal : "";
    guideStart.textContent = t(guiding ? "guideStopGuiding" : "guideStart");
    // Once it's done, or only guiding, there may be something else to do for them.
    guideDrive.hidden = guiding && state.driving;
    guideSection.hidden = false;
  }

  // Both requests go out before anything is waited for. Safari's question about access
  // can close the popup, and has to be asked straight from the press. This page can be
  // read whatever the answer, and the pages after it as soon as Safari allows them.
  let starting = false;
  async function startGuide(driving) {
    // A second press while the first is at work would start it over.
    if (starting) return;
    starting = true;
    try { await startOnce(driving); } finally { starting = false; }
  }

  async function startOnce(driving) {
    if (!guideTab) throw new Error(t("errOpenWebPage"));
    const answer = api.runtime.sendMessage({
      type: "UME_GUIDE_START", tabId: guideTab.id, goal: guideGoal.value.trim(), driving
    });
    const asking = api.permissions.request({ origins: ["*://*/*"] }).catch((error) => error.message);
    show(t("guideStarting"));
    const started = await answer;
    if (!started?.ok) {
      await loadGuideState();
      throw new Error(started?.noBar ? t("guideNoBar") : started?.error || t("errCouldNotStart"));
    }
    show("");
    api.storage.session.remove(GUIDE_DRAFT_KEY).catch(() => {});
    const access = await asking;
    await api.runtime.sendMessage({ type: "UME_GUIDE_LOG", event: `access to all websites: ${access}` });
    if (access === true) window.close();
    else show(t("guideNeedsAccess"), true);
    await loadGuideState();
  }

  guideStart.addEventListener("click", () => {
    const change = guiding
      ? api.runtime.sendMessage({ type: "UME_GUIDE_STOP", reason: "from the popup" }).then(() => window.close())
      : startGuide(false);
    change.catch((error) => show(error.message || t("errCouldNotStart"), true));
  });
  guideDrive.addEventListener("click", () => {
    if (!guideGoal.value.trim()) {
      show(t("driveNeedsGoal"), true);
      return guideGoal.focus();
    }
    startGuide(true)
      .catch((error) => show(error.message || t("errCouldNotStart"), true));
  });
  // Return does it for them. keyCode 229 is a Return that only picks what's being written,
  // as in Japanese.
  guideGoal.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    guideDrive.click();
  });
  // At once, since the popup can close at any moment.
  guideGoal.addEventListener("input", () => {
    if (guideTab) api.storage.session.set({ [GUIDE_DRAFT_KEY]: { tab: guideTab.id, text: guideGoal.value } }).catch(() => {});
  });
  loadGuideState().catch(() => {});

  learnButton.addEventListener("click", learn);
  undoButton.addEventListener("click", undo);
  fillButton.addEventListener("click", fill);
  openAppButton.addEventListener("click", openCompanionApp);
  openSettingsButton.addEventListener("click", openSettings);
  openDebugLogButton.addEventListener("click", async () => {
    await refreshDebugLog();
    debugLogPanel.hidden = false;
    debugLogText.focus();
  });
  closeDebugLogButton.addEventListener("click", () => { debugLogPanel.hidden = true; });
  deleteDebugLogButton.addEventListener("click", async () => {
    await api.storage.local.remove(DEBUG_LOG_KEY);
    await refreshDebugLog();
  });
  copyDebugLogButton.addEventListener("click", async () => {
    await navigator.clipboard.writeText(debugLogText.value);
    copyDebugLogButton.textContent = t("copied");
    setTimeout(() => { copyDebugLogButton.textContent = t("copy"); }, 1200);
  });
  emailDebugLogButton.addEventListener("click", async () => {
    emailDebugLogButton.disabled = true;
    try {
      const { os = "" } = await api.runtime.getPlatformInfo();
      const appInfo = await sendNative({ type: "UME_GET_APP_INFO" }).catch(() => null);
      window.location.href = UmeDebugEmail.buildDebugEmail(debugLogText.value, UmeDebugEmail.reportSource(appInfo, os));
    } catch (error) {
      show(error.message || t("errEmail"), true);
      emailDebugLogButton.disabled = false;
    }
  });

  loadFormBadgeState().catch(() => {});
  Promise.all([loadOnboardingState(), refreshDebugLoggingState()])
    .then(([complete]) => {
      getStarted.hidden = complete;
      readyContent.hidden = !complete;
      if (complete) return refreshAnswers();
      return undefined;
    })
    .catch((error) => {
      getStarted.hidden = false;
      readyContent.hidden = true;
      getStarted.querySelector("p").textContent = error.message || "Open the Umete app to finish setup.";
    });
})();
