// With ?mock, runs the bar without Safari: browser.* is stood in for, and answers come
// from window.mockGuide. In Safari with Umete on, this does nothing.
if (location.search.includes("mock")) (async () => {
  const messages = await (await fetch("/Extension/_locales/en/messages.json")).json();
  window.asked = [];
  window.browser = {
    i18n: { getMessage: (key, values = []) => (messages[key]?.message || "").replace("$COUNT$", values[0]) },
    runtime: {
      onMessage: { addListener() {} },
      async sendMessage(message) {
        window.asked.push(message);
        if (message.type === "UME_GUIDE_HELLO") return { active: true };
        if (message.type === "UME_GUIDE_FILL") return { ok: true, filled: 2 };
        if (message.type === "UME_GUIDE_ASK") {
          const at = (text) => message.page.controls.findIndex(({ label }) => label.includes(text));
          return { ok: true, guide: { page: "This is a made-up page.", steps: [
            { say: "Type your ID in ミドリID, not your email.", control: at("ミドリID") },
            { say: "Tap パスワード (Password) and use your saved password.", control: at("パスワード") },
            { say: "Tap ログイン (Log in).", control: at("ログイン"), careful: true }
          ] } };
        }
        return {};
      }
    }
  };
  const script = document.createElement("script");
  script.src = "/Extension/lib/guide.js";
  document.body.append(script);
})();
