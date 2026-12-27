// Session storage that Safari can't miscount. Safari (27.3) adds up what's stored in
// characters, but takes the old value off in bytes: one – or 京 in it makes that twice as
// much. Saving something shorter over it then takes the total below nothing, which reads
// as "Exceeded storage quota". Written in ASCII alone, the two are the same.
var UmeSession = (function () {
  "use strict";
  const area = () => (globalThis.browser || globalThis.chrome).storage.session;

  function pack(value) {
    return JSON.stringify(value).replace(/[^\x00-\x7f]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`);
  }

  async function get(key) {
    const stored = (await area().get(key))[key];
    return typeof stored === "string" ? JSON.parse(stored) : stored;
  }

  return { get, pack, set: (key, value) => area().set({ [key]: pack(value) }), remove: (key) => area().remove(key) };
})();
if (typeof module !== "undefined") module.exports = UmeSession;
