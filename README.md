# Umete (埋めて)

<img src="Extension/icons/icon-256.png" alt="Umete app icon" width="128">

**Autofill everything, securely.**

Umete is a private Safari form filler for iPhone, iPad, and Mac. Complete a form once, choose **Remember my answers**, then use **Fill this form** on similar forms later.

*Umete* (埋めて) is Japanese for “fill it in,” the thing you say to a form.

## What it does

- Fills text fields, text areas, selects, checkboxes, and radio buttons, and presses Male/Female-style gender buttons.
- Stores structured addresses and contacts, such as doctors and emergency contacts, and fills each part into the matching fields.
- Matches fields locally using labels, names, placeholders, and `autocomplete` hints.
- Skips ambiguous and sensitive fields, including passwords and payment details.
- **Fill this form** never submits a form.
- **Umete Assist** works through a website for you: say what you need, and **Do it for me** presses the buttons in your own Safari while you watch, or **Guide me** points to what to press next. It leaves passwords, codes, and agreements to you, and asks before anything final.
- Checks for signed macOS updates automatically with Sparkle.

## Privacy

Saved answers are encrypted with AES-GCM. The encryption key is stored in your iCloud Keychain so that your own devices can share it, and Apple never sees it. Umete collects no analytics and reads a page only when you ask it to remember or fill a form, or to do something for you.

Saved answers sync between your Mac, iPhone, and iPad through your iCloud account. Each answer is stored in your private CloudKit database already encrypted, so Apple cannot read it. You can turn sync off in Settings → General, after which answers stay on each device.

Optionally, you can turn on a toolbar badge from the extension popup. Umete then checks each page you open for forms it can fill and shows the count on its icon. This check runs entirely on your device, reads field labels but never field values, and requires granting Umete access to all websites in Safari. It is off by default.

Anyone with access to your unlocked device and the Umete app may be able to view saved answers. Avoid using Umete on a shared device.

## Optional AI matching

Local matching always runs first. For fields it does not recognize, Umete can ask an AI which saved answer fits.

By default this uses **Umete (free)**, which needs no API key and has a daily limit. Requests go to Umete's small server at `api.umete.jp`, which forwards them to OpenAI's Decisions API. The server never logs or stores request content; it keeps a daily request count keyed by salted hashes of a random per-install ID and of your IP address, and deletes those counts after three days.

To keep the free service from being abused, the iPhone and iPad app uses Apple's App Attest to show the server that it is a real copy of Umete on a real device. The server answers with a random token for that device and one for your Mac, which travels through iCloud Keychain when iCloud sync is on. Your devices then share their own daily limit instead of the one unverified devices share. The server keeps only salted hashes of the tokens, for up to 180 days, and the tokens say nothing about you. Matching works without one.

You can instead connect your own OpenAI or Anthropic key for unlimited use.

The "OpenAI Decisions (your key)" option calls the same API directly with your own OpenAI key. It asks one multiple-choice question per unmatched field, applies a match only when the model is confident, and costs a fraction of a cent per form because only input tokens are billed.

Only sanitized field descriptions are sent, whichever option you choose. Saved answers and values currently entered in the form never leave your device. Returned mappings are validated and applied locally.

## Umete Assist

Umete Assist has two buttons: **Do it for me** and **Guide me**. While it is on, for up to 30 minutes, Umete sends the text of each page in that tab, the names of its links, buttons, and fields, and what you asked for to an AI model that picks the next step. What you typed into fields, passwords, and saved answers aren't included, and email addresses and long numbers are taken out of the page's text, though other details a page shows about you stay in it.

The model runs in a secure hardware enclave operated by [Tinfoil](https://tinfoil.sh). Your device checks the enclave first, then encrypts each request to it, so neither Umete's server, which passes the requests on, nor Tinfoil can read them. If the check fails, nothing is sent.

Because the server can't see what it passes on, it accepts these requests only from an iPhone or iPad verified with App Attest, and from a Mac that shares its iCloud Keychain. To use it on a Mac, open Umete once on your iPhone or iPad with iCloud sync on. There is a daily limit.

## Using Umete

Enable Umete in Safari’s extension settings and grant website access where needed. On a form, open Umete from Safari and choose **Remember my answers** or **Fill this form**.

Requires iOS or iPadOS 17 or newer, or macOS 14 or newer.

## License

MIT
