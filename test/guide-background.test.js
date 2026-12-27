const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const UmeDrive = require("../Extension/lib/drive.js");

// Session storage as Safari counts it: what's there in characters, but the old value taken
// off, and the new one put on, in bytes. Less than nothing comes out as far too much.
function safariSession(store = {}) {
  const bytes = (text) => text.length * (/[^\x00-\xff]/.test(text) ? 2 : 1);
  return {
    store,
    get: async (key) => key in store ? { [key]: JSON.parse(store[key]) } : {},
    set: async (values) => {
      let total = Object.entries(store).reduce((sum, [key, text]) => sum + key.length + text.length, 0);
      for (const [key, value] of Object.entries(values)) total += bytes(JSON.stringify(value)) + key.length - (key in store ? key.length + bytes(store[key]) : 0);
      if (total < 0 || total > 10 * 1024 * 1024) throw new Error("Invalid call to browser.storage.session.set(). Exceeded storage quota.");
      for (const [key, value] of Object.entries(values)) store[key] = JSON.stringify(value);
    },
    remove: async (key) => { delete store[key]; }
  };
}

// The background script itself, with Safari and the app stood in for.
async function guiding(goal, native, { driving = true, page } = {}) {
  const sent = [];
  let listener;
  const tab = { id: 7, url: "https://yado.example/search" };
  const event = { addListener() {} };
  const browser = {
    runtime: {
      getPlatformInfo: async () => ({ os: "ios" }),
      sendNativeMessage: async (_app, message) => { sent.push(message); return native(message, send); },
      onMessage: { addListener: (added) => { listener = added; } }
    },
    storage: {
      session: safariSession(),
      local: { get: async () => ({}), set: async () => {} }
    },
    scripting: {
      getRegisteredContentScripts: async () => [], registerContentScripts: async () => {}, unregisterContentScripts: async () => {},
      executeScript: async () => { send({ type: "UME_GUIDE_HELLO", host: "yado.example", attempt: 1, page }); return [{}]; }
    },
    tabs: { sendMessage: async () => {}, onRemoved: event, onUpdated: event }
  };
  function send(message, sender = { tab }) {
    return new Promise((resolve) => { if (!listener(message, sender, resolve)) resolve(undefined); });
  }
  const source = ["session.js", "guide-background.js"].map((file) => fs.readFileSync(path.join(__dirname, "../Extension/lib", file), "utf8")).join("\n");
  vm.runInNewContext(source, { browser, UmeDrive, URL, setTimeout, clearTimeout, Date, Map, console });
  assert.ok((await send({ type: "UME_GUIDE_START", tabId: 7, goal, driving }, {})).ok);
  return { send, sent, of: (type) => sent.filter((message) => message.type === type) };
}

const JAPANESE = {
  host: "yado.example", language: "ja", title: "宿の予約", text: "全国のホテルと旅館をさがす。大阪と入力してください。",
  controls: [{ kind: "search", label: "目的地" }, { kind: "checkbox", label: "温泉 (31)", checked: false }]
};
const ask = { type: "UME_GUIDE_ASK", page: JAPANESE, language: "en-US" };
const typing = (type) => ({ ok: true, guide: { page: "A search page.", steps: [{ say: "Type it", control: 0, type }] } });
const WORDS = [["Kyoto", "京都"], ["onsen", "温泉"]];

test("translates what they want once, without showing the page, and lets it be typed", async () => {
  const guide = await guiding("hotel in Kyoto with onsen", (message) => message.type === "UME_GUIDE_WORDS" ? { ok: true, words: WORDS } : typing("京都"));
  const reply = await guide.send(ask);
  assert.equal(reply.guide.steps[0].type, "京都");
  assert.ok(UmeDrive.namedBox(reply.own, "温泉 (31)"));
  assert.deepEqual({ ...guide.of("UME_GUIDE_WORDS")[0] }, { type: "UME_GUIDE_WORDS", goal: "hotel in Kyoto with onsen", language: "ja" });
  assert.deepEqual(structuredClone(guide.of("UME_GUIDE_ASK")[0].words), WORDS);
  await guide.send(ask);
  assert.equal(guide.of("UME_GUIDE_WORDS").length, 1);
  assert.ok((await guide.send({ type: "UME_GUIDE_HELLO", host: "yado.example", attempt: 1 })).own.includes("京都"));
});

test("still drops what a page got the model to type", async () => {
  const guide = await guiding("hotel in Kyoto", (message) => message.type === "UME_GUIDE_WORDS" ? { ok: true, words: WORDS } : typing("大阪"));
  assert.equal("type" in (await guide.send(ask)).guide.steps[0], false);
});

test("goes on in their own words when the translation fails, and tries again", async () => {
  const guide = await guiding("hotel in Kyoto", (message) => message.type === "UME_GUIDE_WORDS" ? { ok: false, error: "no" } : typing("Kyoto"));
  assert.equal((await guide.send(ask)).guide.steps[0].type, "Kyoto");
  await guide.send(ask);
  assert.equal(guide.of("UME_GUIDE_WORDS").length, 2);
});

test("asks for no translation when there's nothing to translate, or it isn't driving", async () => {
  const answer = () => typing("京都");
  for (const guide of [await guiding("京都のホテル", answer), await guiding("hotel in Kyoto", answer, { driving: false })]) {
    assert.ok((await guide.send(ask)).ok);
    assert.equal(guide.of("UME_GUIDE_WORDS").length, 0);
  }
});

test("stopped while translating, it reads no page", async () => {
  const guide = await guiding("hotel in Kyoto", async (message, send) => {
    if (message.type === "UME_GUIDE_WORDS") await send({ type: "UME_GUIDE_STOP" }, {});
    return { ok: true, words: WORDS };
  });
  assert.equal((await guide.send(ask)).stopped, true);
  assert.equal(guide.of("UME_GUIDE_ASK").length, 0);
});

test("typing with Enter reaches the page as one step, and the model is told of it", async () => {
  const steps = (type) => ({ ok: true, guide: { page: "A search page.", steps: [{ say: "Type it", control: 0, type }, { say: "Press Enter", control: 0, enter: true }] } });
  const guide = await guiding("hotel in Kyoto", (message) => message.type === "UME_GUIDE_WORDS" ? { ok: true, words: WORDS } : steps(message.trail.length ? "大阪" : "京都"));
  assert.deepEqual(structuredClone((await guide.send(ask)).guide.steps), [{ say: "Type it", control: 0, type: "京都", enter: true }]);
  await guide.send({ type: "UME_GUIDE_PRESSED", key: 1, label: "目的地", typed: "京都" });
  await guide.send({ type: "UME_GUIDE_PRESSED", key: 2, label: "目的地", enter: true });
  await guide.send({ type: "UME_GUIDE_PRESSED", key: 3, label: "並び替え", typed: "安い順", chosen: true });
  // Text that isn't theirs still goes, whatever comes with it.
  const [first] = (await guide.send(ask)).guide.steps;
  assert.equal("type" in first, false);
  assert.match(guide.of("UME_GUIDE_ASK")[1].trail.at(-1), /"京都" was typed into "目的地"\. Then Enter was pressed in "目的地"\. Then "安い順" was chosen in "並び替え"\./);
});

test("a search that finds nothing is tried again in other words, twice at most", async () => {
  const shop = { host: "shop.example", language: "en", title: "Results", text: "0 products", controls: [{ kind: "link", label: "Home" }, { kind: "search", label: "Search", searches: true }] };
  const shelf = [["本棚", "bookshelf", "bookcase", "shelving", "shelf"]];
  let nothing = false;
  const guide = await guiding("本棚を探して", (message) => message.type === "UME_GUIDE_WORDS" ? { ok: true, words: shelf }
    : { ok: true, guide: { page: "A shop.", steps: nothing ? [] : [{ say: "Type it", control: 1, type: "本棚" }], ...(nothing && { nothing }) } });
  const next = async () => structuredClone((await guide.send({ type: "UME_GUIDE_ASK", page: shop, language: "ja-JP" })).guide.steps);
  const typed = (step) => guide.send({ type: "UME_GUIDE_PRESSED", key: 1, label: "Search", typed: step.type, search: true, failed: step.failed });
  const [first] = await next();
  assert.equal(first.type, "bookshelf");
  await typed(first);
  nothing = true;
  const [second] = await next();
  assert.deepEqual(second, { say: "", control: 1, careful: false, type: "bookcase", enter: true, failed: "bookshelf" });
  // The page read once more before it's typed: the same word, not the one after it.
  assert.deepEqual(await next(), [second]);
  await typed(second);
  const [third] = await next();
  assert.equal(third.type, "shelving");
  await typed(third);
  assert.deepEqual(await next(), []);
  assert.deepEqual(structuredClone(guide.of("UME_GUIDE_ASK").at(-1).words), [["本棚", "shelving", "shelf"]]);
});

test("nothing after a filter, or a box that isn't for searching, brings no other word", async () => {
  const words = [["本棚", "bookshelf", "bookcase"]];
  const page = { host: "shop.example", language: "en", title: "", text: "0 products", controls: [{ kind: "search", label: "Search", searches: true }] };
  for (const pressed of [{ typed: "bookshelf" }, { typed: "bookshelf", search: true, then: { label: "White", narrows: true } }]) {
    const guide = await guiding("本棚を探して", (message) => message.type === "UME_GUIDE_WORDS" ? { ok: true, words } : { ok: true, guide: { page: "None.", steps: [], nothing: true } });
    const { then, ...first } = pressed;
    await guide.send({ type: "UME_GUIDE_ASK", page, language: "ja-JP" });
    await guide.send({ type: "UME_GUIDE_PRESSED", key: 1, label: "Search", ...first });
    if (then) await guide.send({ type: "UME_GUIDE_PRESSED", key: 2, ...then });
    assert.equal((await guide.send({ type: "UME_GUIDE_ASK", page, language: "ja-JP" })).guide.steps.length, 0);
  }
});

test("knows the page it was started on from one they went back to later", async () => {
  const guide = await guiding("hotel in Kyoto", () => typing("Kyoto"));
  const hello = (page) => guide.send({ type: "UME_GUIDE_HELLO", host: "yado.example", attempt: 1, page });
  // The page that answered first when it was started had no number, as `guiding` sends none.
  assert.equal((await hello(222)).first, false);
  const fresh = await guiding("hotel in Kyoto", () => typing("Kyoto"), { page: 111 });
  // Asked again, since iOS may lose the answer, it says the same.
  for (const [page, first] of [[111, true], [111, true], [222, false], [111, true]]) {
    assert.equal((await fresh.send({ type: "UME_GUIDE_HELLO", host: "yado.example", attempt: 1, page })).first, first);
  }
});

const ENGLISH = {
  host: "hotels.example", language: "en", title: "Hotels", text: "Where to? Dates, travelers and rooms.", controls: [{ kind: "text", label: "Where to?", filled: true }]
};

test("spells out a short form once, without showing the page, when the model needs it", async () => {
  const guide = await guiding("hotels in nyc", (message) => message.type === "UME_GUIDE_WORDS" ? { ok: true, words: [["nyc", "New York", "New York City"]] } : typing("New York"));
  const english = { ...ask, page: ENGLISH };
  assert.equal((await guide.send(english)).guide.steps[0].type, "New York");
  assert.deepEqual({ ...guide.of("UME_GUIDE_WORDS")[0] }, { type: "UME_GUIDE_WORDS", goal: "hotels in nyc", language: "en" });
  assert.equal((await guide.send(english)).guide.steps[0].type, "New York");
  assert.equal(guide.of("UME_GUIDE_WORDS").length, 1);
});

test("what a page made up is still left out, and said to be", async () => {
  const guide = await guiding("hotels in nyc", (message) => message.type === "UME_GUIDE_WORDS" ? { ok: true, words: [["nyc", "New York"]] } : typing("Las Vegas"));
  const [step] = (await guide.send({ ...ask, page: ENGLISH })).guide.steps;
  assert.equal("type" in step, false);
  assert.equal(step.left, true);
});

test("asks for nothing in full when their own words do", async () => {
  const guide = await guiding("hotels in Kyoto", () => typing("Kyoto"));
  assert.equal((await guide.send({ ...ask, page: ENGLISH })).guide.steps[0].type, "Kyoto");
  assert.equal(guide.of("UME_GUIDE_WORDS").length, 0);
});

test("keeps going when what it remembers gets shorter, whatever letters were in it", async () => {
  const pages = ["Results for January 16–18 in 京都 😀. ".repeat(12), ...Array(12).fill("A list.")];
  const guide = await guiding("hotels in Kyoto", (message) => message.type === "UME_GUIDE_WORDS" ? { ok: true, words: [] }
    : { ok: true, guide: { page: pages.shift(), steps: [{ say: "Press it", control: 0 }] } });
  for (let page = 0; page < 13; page += 1) assert.equal((await guide.send(ask)).ok, true);
  const trail = guide.of("UME_GUIDE_ASK")[1].trail;
  assert.ok(trail[0].includes("16–18 in 京都 😀"));
});

test("Safari's count is what goes wrong with other letters, and not with these", async () => {
  const session = safariSession();
  await session.set({ draft: { text: "京都のホテルを探して" } });
  await assert.rejects(session.set({ draft: { text: "" } }), /quota/);
  globalThis.browser = { storage: { session: safariSession() } };
  const UmeSession = require("../Extension/lib/session.js");
  for (const text of ["京都のホテルを探して 😀 “–”", ""]) {
    await UmeSession.set("draft", { text });
    assert.deepEqual(await UmeSession.get("draft"), { text });
  }
  await UmeSession.remove("draft");
  assert.equal(await UmeSession.get("draft"), undefined);
  delete globalThis.browser;
});

test("coming round to the same button is counted, and the model is told to take another way", async () => {
  const guide = await guiding("Find a daruma case", () => ({ ok: true, guide: { page: "A shop.", steps: [] } }));
  const page = { ...JAPANESE, language: "en", text: "A shop." };
  await guide.send({ ...ask, page });
  await guide.send({ type: "UME_GUIDE_AROUND", label: "Accessories" });
  await guide.send({ ...ask, page });
  assert.match(guide.of("UME_GUIDE_ASK")[1].trail[0], /"Accessories" was pressed here before.*another way/);
  assert.equal((await guide.send({ type: "UME_GUIDE_HELLO", host: "yado.example", attempt: 1 })).rounds, 1);
});
