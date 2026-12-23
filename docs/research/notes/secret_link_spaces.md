# Capability URLs / secret-link spaces as account-free private spaces

Source labels used below:
- **[P]** = primary source that I fetched and read in this session (official doc, spec, source file, vendor blog, paper abstract).
- **[S]** = secondary commentary that I fetched and read (third-party blog, forum, bug-tracker comment by a non-vendor).
- **[snippet]** = seen only as a search-result summary, page itself NOT opened. Treat as unverified.

Note on reading method: pages were read through a fetch tool that summarises the page, so "quotes" are as returned by that tool; the short code quotes (constants, regex) are the most reliable.

## 1. How do real products implement link-as-access (entropy, path vs query vs fragment)?

### Takeaway
The well-made end-to-end encrypted tools (Excalidraw, PrivateBin, Firefox Send) all use the same shape: a random *identifier* the server sees, plus a random *key of 128–256 bits in the URL fragment* that the server never receives. Tools without encryption (Jitsi, Etherpad, tldraw sync templates) treat the room/pad *name in the path* as the only secret, and their own docs warn that this is exactly as strong as the name is unguessable.

### Cited Findings

**Excalidraw**
- Collaboration link format is `<origin><path>#room=<roomId>,<roomKey>`; the whole secret is in the fragment. Code: ``return `${window.location.origin}${window.location.pathname}#room=${data.roomId},${data.roomKey}`;`` **[P]** — [excalidraw-app/data/index.ts](https://raw.githubusercontent.com/excalidraw/excalidraw/master/excalidraw-app/data/index.ts)
- Room ID is generated with `window.crypto.getRandomValues` over `ROOM_ID_BYTES` bytes and hex-encoded. **[P]** — [excalidraw-app/data/index.ts](https://raw.githubusercontent.com/excalidraw/excalidraw/master/excalidraw-app/data/index.ts)
- `export const ROOM_ID_BYTES = 10;` (i.e. 80 random bits, 20 hex characters). **[P]** — [excalidraw-app/app_constants.ts](https://raw.githubusercontent.com/excalidraw/excalidraw/master/excalidraw-app/app_constants.ts)
- Link parsing regex is `/^#room=([a-zA-Z0-9_-]+),([a-zA-Z0-9_-]+)$/` and the client rejects a key that is not exactly 22 characters long. **[P]** — [excalidraw-app/data/index.ts](https://raw.githubusercontent.com/excalidraw/excalidraw/master/excalidraw-app/data/index.ts)
- For exported/shareable scenes, the key is AES-GCM 128-bit, generated in the browser, exported as JWK and only the `k` field is put after `#`; example `https://excalidraw.com/?scene=1234#key=BQ1moYESmTEXgtA1KozyVw`. The blog states "Anything that's added after the `#` doesn't get sent to the server" and "we don't send the key to the server!"; the server stores only an encrypted blob. **[P]** — [Excalidraw blog: end-to-end encryption](https://plus.excalidraw.com/blog/end-to-end-encryption)
- That blog uses a fixed all-zero 12-byte IV, justified by never reusing a key ("don't reuse key!"). **[P]** — [Excalidraw blog](https://plus.excalidraw.com/blog/end-to-end-encryption)

**PrivateBin**
- `paste_url = privatebin_url + paste_id + "#" + encoded_key`; key is `random(32)` bytes (256 bits), base58-encoded, in the fragment. **[P]** — [PrivateBin wiki: Encryption format](https://github.com/PrivateBin/PrivateBin/wiki/Encryption-format)
- An optional password is mixed into key derivation and is not part of the URL (a second factor carried out-of-band). **[P]** — [PrivateBin wiki](https://github.com/PrivateBin/PrivateBin/wiki/Encryption-format)
- Burn-after-reading is a metadata flag; since PrivateBin 1.7 a `#-` URL variant makes the page ask for confirmation before loading, so that link scanners/previewers do not consume the one-time paste. **[P]** — [PrivateBin wiki](https://github.com/PrivateBin/PrivateBin/wiki/Encryption-format)
- Expiry is chosen client-side at creation (e.g. "5min"), with a server default otherwise. **[P]** — [PrivateBin wiki](https://github.com/PrivateBin/PrivateBin/wiki/Encryption-format)

**Firefox Send (historical, discontinued)**
- Secret key generated with `crypto.getRandomValues` and appended to the share URL as a fragment; HKDF-SHA-256 derives three keys from it (file encryption, metadata encryption, HMAC signing key). **[P]** — [mozilla/send docs/encryption.md](https://github.com/mozilla/send/blob/master/docs/encryption.md)
- The downloader proves knowledge of the fragment secret *without sending it*: the server gives a nonce, the browser signs it with the derived HMAC key. So the server can authorise by link while never learning the link's secret. **[P]** — [mozilla/send docs/encryption.md](https://github.com/mozilla/send/blob/master/docs/encryption.md)
- Optional password: a new signing key is derived with PBKDF2 from password + full URL; wrong password returns 401. **[P]** — [mozilla/send docs/encryption.md](https://github.com/mozilla/send/blob/master/docs/encryption.md)

**Jitsi Meet**
- The room name in the path is the whole credential: "a name is all that one needs to actually access a room"; "the name of a meeting is sensitive and needs to be protected." **[P]** — [jitsi.org/security](https://jitsi.org/security/)
- The built-in random name generator draws from "a set of over a trillion possible combinations" (≈ 2^40) and Jitsi calls picking one "quite safe"; it warns against names like "Test", "Yoga", "FamilyMeeting", and suggests appending a random sequence or using a UUID. **[P]** — [jitsi.org/security](https://jitsi.org/security/)
- Optional meeting password is a second factor; it "will be reset once the last person leaves the room." **[P]** — [jitsi.org/security](https://jitsi.org/security/)

**Etherpad**
- Read-only IDs have the format `r.` + 16 random characters (example `r.s8oes9dhwrvt0zif`). **[snippet]** of a mirror of the official `doc/api/http_api.md` — [mirror](https://git.nolog.cz/NoLog.cz/etherpad/raw/commit/66df0a572f03d1c9cbe7364ea8a81a3c05c17518/doc/api/http_api.md)
- "Anyone who knows this URL can edit the pad". **[snippet]**, secondary — [Wikipedia: Etherpad](https://en.wikipedia.org/wiki/Etherpad)
- CVE-2018-9325: Etherpad 1.5.x/1.6.x before 1.6.4 allowed exporting all pads of an instance *without knowing pad names* — i.e. the name-as-secret model was bypassed by a server bug. **[snippet]** — [OSV CVE-2018-9325](https://osv.dev/vulnerability/CVE-2018-9325)

**tldraw**
- A room is addressed by an ID in the websocket path, e.g. `wss://my-custom-backend.com/connect/${myRoomId}`. **[P]** — [tldraw sync docs](https://tldraw.dev/docs/sync)
- The official self-host template explicitly ships without access control: "There are some features that we have not provided and you might want to add yourself, such as authentication and authorization". **[P]** — [tldraw sync docs](https://tldraw.dev/docs/sync)
- A session can be attached server-side with `isReadonly: true`. **[P]** — [tldraw sync docs](https://tldraw.dev/docs/sync)

**Google Drive / Docs "anyone with the link"**
- Google added a second secret, a *resource key* (`resourcekey=` in the query string), to some existing Drive file/folder links as a "security update" to protect against unintended access; files created in Docs/Sheets/Slides do not get one. Old links without the key stop working for people who had not already opened the file. **[P]** — [Google Workspace admin help](https://knowledge.workspace.google.com/admin/drive/manage-the-link-sharing-security-update-for-files)

### Inferences
- Entropy ladder seen in practice: Jitsi random names ≈ 40 bits (path, online-guessable only against a live server); Excalidraw room ID 80 bits + key; 22 base64url characters ≈ 128 bits (22 × 6 = 132 ≥ 128, consistent with the AES-128 key the blog describes — the 128-bit figure for *room* keys is my inference from the 22-char check plus the blog, not a line I read in the encryption module); PrivateBin 256 bits. OWASP's floor for a bearer session ID is 64 bits, 128 recommended (see Q2). A family-space token of 128 random bits (22 base64url chars) matches the best-in-class projects and costs nothing.
- The "identifier + separate secret" split is the common thread: the server needs *something* to look the space up by, and the fragment part proves possession. For a non-E2EE assistant (the server/LLM must read the documents) the fragment cannot hide content from the server, but it still keeps the secret out of request lines, logs, Referer and server-side link previews until the page's JavaScript deliberately sends it (e.g. in a POST body or Authorization header).
- Google retrofitting a resource key shows that an ID designed as an identifier should not be promoted to a secret later; design the secret in from day one.
- Jitsi and PrivateBin both show the "optional extra word/password not in the link" pattern as a cheap second factor.

### Gaps
- Doodle-style polls (participant link vs admin link): not researched from a primary source in this session; no claim made.
- Excalidraw's `generateEncryptionKey` implementation and the server-side ID generation for `#json=` links were not read.
- Etherpad and tldraw findings on "anyone with the link" for the *hosted* products rest on snippets/secondary text; the official current Etherpad docs page was not opened. tldraw.com's own share-link entropy was not found.
- Firefox Send's exact secret length, download-count and expiry limits are not in the document I read.

## 2. W3C TAG guidance, leak channels, and standard mitigations

### Takeaway
The W3C TAG says capability URLs "should not be the default choice" and are "only secure in tightly controlled circumstances", because "URLs cannot generally be kept secret"; but it accepts them for low-friction, account-free cases if combined with HTTPS, unguessable IDs, expiry, revocation, no third-party content, and hiding the URL with `replaceState()`. Note the TAG document itself does not discuss fragments; the fragment technique comes from the products in Q1.

### Cited Findings

**Status and stance**
- "Good Practices for Capability URLs" is a W3C First Public Working Draft dated 18 February 2014, by the TAG (editor Jeni Tennison), "not expected to become a Recommendation". **[P]** — [W3C TAG: Capability URLs](https://www.w3.org/TR/capability-urls/)
- Legitimate reasons it lists: avoiding logins (forgotten passwords, low-friction, sites without accounts), easy onward sharing, lower auth overhead for API clients. **[P]** — [W3C TAG](https://www.w3.org/TR/capability-urls/)
- "the risk of exposure of capability URLs is very high, particularly when they are accessed through a browser." **[P]** — [W3C TAG](https://www.w3.org/TR/capability-urls/)

**Leak channels named by the TAG** **[P]** — [W3C TAG](https://www.w3.org/TR/capability-urls/)
- Address bar ("URLs appear within URL bars, from which they can be copied easily").
- `Referer` header sent to sites linked from the page.
- Web server logs and browser history.
- Third-party scripts on the page reading the URL.
- Hosted history-sync services and browser toolbars.
- The delivery channel itself (ISP, webmail provider, URL shorteners).
- Search engines/crawlers once a URL is exposed anywhere.
- Detection is hard: "there is nothing to distinguish legitimate access from illegitimate access."
- Revocation hits everybody who shares the same URL; per-recipient URLs allow narrower revocation.

**TAG recommendations** **[P]** — [W3C TAG](https://www.w3.org/TR/capability-urls/)
- HTTPS everywhere the URL is used or displayed.
- Expiry: single-use URLs or expiry "after a week" as examples.
- No links to third-party sites or untrusted scripts on these pages; otherwise `rel="noreferrer"`.
- Let the owner revoke; support multiple URLs so one can be revoked without affecting others.
- Disallow the capability *path prefix* in `robots.txt`, never individual URLs.
- GET on a capability URL must not have side effects.
- Expired URLs answer `410 Gone` or `404`.
- "Capability URLs must be unique, but they should also avoid being guessable" — suggests a UUID; gives no bit count.
- Use `replaceState()` to hide the capability URL in the location bar (trade-off noted: the user can then not bookmark it).
- Tell users who share the URL what wide sharing means.

**OWASP** **[P]** — [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- "Session identifiers must have at least `64 bits` of entropy"; CSPRNG required; 128 bits recommended for self-made IDs.
- Advises against session IDs in URLs (leak via logs, history, Referer; session fixation) and prefers cookies.
- Cookie attributes: `Secure`, `HttpOnly` ("mandatory to prevent session ID stealing through XSS"), and `SameSite=Strict` (preferred) or `Lax`.
- Renew the session ID after any privilege change; invalidate server-side on logout/expiry.

**Referrer handling**
- Browser default policy is `strict-origin-when-cross-origin`: full path+query only to same-origin, origin only cross-origin. `no-referrer` omits the header entirely. MDN's descriptions list only origin, path and query string as possible contents. **[P]** — [MDN: Referrer-Policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Referrer-Policy)

**Link previews / unfurling**
- 2020 research by Mysk/Bakry: iMessage, WhatsApp, Signal (if enabled) and Viber generate previews on the *sender's* device; Discord, Facebook Messenger, Instagram, Google Hangouts, LINE, LinkedIn, Slack, Twitter DMs and Zoom fetch the link from *their servers*; Threema, TikTok, WeChat generate none. Telegram is not covered in that article. **[S]** (independent security researchers' own blog) — [Mysk: link previews](https://www.mysk.blog/2020/10/25/link-previews/)
- Server-side previewers may copy private content; Slack said it caches previews ~30 minutes; LinkedIn and Instagram servers executed the linked page's JavaScript (≥20 s observed). **[S]** — [Mysk](https://www.mysk.blog/2020/10/25/link-previews/)
- PrivateBin had to add a confirm-before-load URL variant because scanners were triggering burn-after-reading. **[P]** — [PrivateBin wiki](https://github.com/PrivateBin/PrivateBin/wiki/Encryption-format)

### Inferences
- Standard mitigation set for a hobby family-space app, all free: (a) 128-bit CSPRNG token; (b) token in the fragment; (c) on first open, JS POSTs the token, server sets an `HttpOnly; Secure; SameSite` cookie (or the page stores a device token), then `history.replaceState` strips the fragment — this is the TAG's replaceState advice combined with OWASP's "cookies, not URLs" advice; (d) `Referrer-Policy: no-referrer`, no third-party scripts, `robots.txt` disallow + `noindex`; (e) invite links that expire / are single-use, with the long-lived credential being the per-device cookie; (f) a "reset link" button and a device list for the owner.
- Preview bots that fetch the link server-side (and bots that run JS, per Mysk) mean the *landing page for an invite link must not reveal anything or consume a single-use invite on GET*; require a tap ("Join family space") that does the POST. This is the same lesson as PrivateBin's `#-` and the TAG's "GET must have no side effects".
- A fragment secret is not sent to a server-side previewer's HTTP request at all, so a previewer that only fetches HTML sees nothing; a previewer that executes JS would only leak if the page auto-submits the token — another reason for the explicit tap.
- The TAG's hard-to-detect/all-or-nothing revocation weakness is addressed by exchanging the shared link for *per-device* credentials: then "list active devices" and per-device revoke become possible without accounts.
- What the link cannot fix: forwarding and shoulder-surfing. Anyone a family member forwards the invite to gets in. Short expiry + device list is the only countermeasure short of real identity.

### Gaps
- No primary source read stating explicitly that fragments are never included in `Referer` (MDN lists only origin/path/query; the tool noted the Referrer Policy spec strips fragments but I did not open the spec).
- Telegram's and current (2026) WhatsApp's preview behaviour not verified; the Mysk data is from October 2020.
- The TAG draft is from 2014; a "latest published version" exists that I did not compare.
- Browser history *sync* of fragment URLs: no source read on whether synced history includes the fragment (it generally stores the full URL; unverified).

## 3. Separating an admin capability from a member capability

### Takeaway
The recurring pattern is two different secrets for one resource: a weaker one that can be shared (view / join) and a stronger one that stays with the creator (edit / owner token), with the stronger secret usually stored on the creator's device rather than in any shared link.

### Cited Findings
- Firefox Send: at upload the server returns an *owner token* alongside the share URL; the browser keeps it in local storage and it authorises owner-only actions (e.g. setting a password). Recipients of the link never get it. **[P]** — [mozilla/send docs/encryption.md](https://github.com/mozilla/send/blob/master/docs/encryption.md)
- Etherpad: a separate read-only ID (`r.` + 16 random chars) maps to a pad so the read-only link does not reveal the editable pad name. **[snippet]** — [Etherpad http_api.md mirror](https://git.nolog.cz/NoLog.cz/etherpad/raw/commit/66df0a572f03d1c9cbe7364ea8a81a3c05c17518/doc/api/http_api.md)
- Etherpad changelog reportedly fixed a bug where a read-only link holder could delete a pad under a specific setting — a privilege-separation failure between the two capabilities. **[snippet]**, not verified — surfaced via search on Etherpad
- tldraw (2023 product notes): a regular link lets anyone with it see and edit, plus a separate read-only link. **[snippet]** — [tldraw release notes Feb 2023](https://tldraw.dev/blog/release-notes-20230223)
- tldraw sync enforces read-only on the server per session (`isReadonly: true`), i.e. the server maps the presented capability to a permission. **[P]** — [tldraw sync docs](https://tldraw.dev/docs/sync)
- Jitsi: for stronger control, self-host and configure authentication "so only authorized users become moderators" — moderator rights are separated from room-name knowledge. **[P]** — [jitsi.org/security](https://jitsi.org/security/)
- W3C TAG: allow multiple capability URLs per resource so one can be revoked without affecting others. **[P]** — [W3C TAG](https://www.w3.org/TR/capability-urls/)

### Inferences
- For a family space: an *owner secret* created on the parent's device at space creation (kept as that device's credential, optionally shown once as a recovery code to write down), and *member invites* minted by the owner that are short-lived and exchange into per-device member credentials. Admin actions (reset invite, remove device, delete space, export) require the owner credential.
- The read-only token must be an independent random value mapped server-side, not derived reversibly from the admin one (the Etherpad design; a third-party note in search results claimed an early tldraw read-only link could be mapped back to the original board — unverified, but it illustrates the failure).
- Because there is no email, losing the owner device = losing admin unless a recovery code was saved or a second device was promoted to owner. This is the real cost of "no accounts" and should be designed for explicitly.

### Gaps
- Doodle's admin-link vs participant-link scheme: no primary source read.
- No primary source read on "owner secret shown once" UX in a specific product (the pattern is common knowledge, e.g. recovery codes, but uncited here).

## 4. How installed PWAs complicate link-based access

### Takeaway
On iOS a home-screen web app is a separate container from Safari: a cookie obtained by opening an invite link in Safari is not present in the installed app. So a link alone is not enough on iPhone; the installed app needs a way to receive the secret from inside itself — typically a short typed code or a QR/paste step.

### Cited Findings
- Apple/WebKit engineer Brent Fulgham (2022-02-01): "The current behavior (on Apple platforms) is by design." "Home Screen apps are created as isolated entities without shared state with the browser." Bug still open/NEW. **[P]** (vendor engineer comment in WebKit Bugzilla) — [WebKit bug 181849](https://bugs.webkit.org/show_bug.cgi?id=181849)
- In the same bug, Thomas Steiner (2018-02-27, not Apple) noted the only workaround he knew to move session data from Safari into the home-screen app was passing it through the URL query string (i.e. of the URL that gets installed). **[S]** — [WebKit bug 181849](https://bugs.webkit.org/show_bug.cgi?id=181849)
- WebKit blog (2020): Safari deletes "all of a website's script-writable storage after seven days of Safari use without user interaction on the site" (IndexedDB, LocalStorage, SessionStorage, Service Worker data), but "Web applications added to the home screen are not part of Safari and thus have their own counter of days of use." **[P]** — [WebKit blog: Full third-party cookie blocking and more](https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/)
- Third-party write-up says cookies, local storage, session data and even service-worker instances are not shared between Safari and the standalone app. **[snippet]** — [Netguru article](https://www.netguru.com/blog/how-to-share-session-cookie-or-state-between-pwa-in-standalone-mode-and-safari-on-ios)

### Inferences
- Consequences for a family-space design on iPhone: (1) user taps invite in WhatsApp → opens in Safari (or an in-app browser) → joins → then "Add to Home Screen" → the installed app starts empty and logged out. (2) A credential kept only in script-writable storage inside *Safari* (not installed) may be wiped after 7 days of non-use; a server-set `HttpOnly` cookie or the installed app avoids relying on that.
- Patterns that work without accounts or paid services:
  - **Short join code typed inside the installed app** (e.g. 8–10 characters, valid 10–15 minutes, single-use, server rate-limited), generated by an already-joined device. This is the device-pairing pattern and is the most robust across the Safari/PWA split.
  - **QR code** shown by a joined device; useful between two people in the same room, but on iOS scanning with the Camera opens Safari, not the installed app — so it has the same split unless the PWA has its own in-app scanner (camera via getUserMedia) or the code is typed.
  - **Carry the token in the installed URL**: if the user installs from the page while the token is still in the URL, the home-screen app may start at that URL (the Steiner workaround). This conflicts with stripping the token via `replaceState` and puts a long-lived secret in `start_url`; a compromise is to keep a short-lived *transfer* token in the URL only on a dedicated "install me" screen.
  - **Paste**: "Copy my family code" in Safari → open installed app → paste.
- Short codes have low entropy (8 chars from a 32-symbol alphabet = 40 bits), so they are only safe as *short-lived, single-use, rate-limited* exchanges for a long random device credential — never as the permanent space identity. (Arithmetic is mine; the rate-limit need follows from OWASP's 64-bit floor for anything long-lived.)
- Android/Chromium installed PWAs share storage with the browser profile and can capture in-scope links, so the problem is mostly iOS-specific — this is general platform knowledge, not sourced in this session.

### Gaps
- No primary source read confirming exactly what iOS does today (iOS 17/18/26) when a link to the PWA's own origin is tapped in WhatsApp — widely reported to open the browser, not the installed app, but uncited here.
- Whether recent iOS versions copy Safari cookies into the web app at "Add to Home Screen" time: not confirmed by any source I read (the WebKit bug says nothing about it). Needs a real-device test.
- Whether iOS honours manifest `start_url` vs the URL currently displayed when adding to home screen: not verified; test on device before relying on the "token in installed URL" pattern.
- Behaviour of Safari's 7-day cap against server-set cookies was not quoted from the WebKit post in this session.

## 5. Known incidents and studies of capability-link leakage

### Takeaway
Documented failures fall into two classes: tokens that were too short and got brute-forced (the "Gone in Six Characters" study), and long tokens that were fine cryptographically but leaked because people posted them where crawlers or other people could see them (indexed "anyone with the link" documents and shared AI chats).

### Cited Findings
- Georgiev & Shmatikov, "Gone in Six Characters: Short URLs Considered Harmful for Cloud Services" (arXiv 1604.02734): 5- and 6-character short-URL tokens form a space "so small that it can be scanned using brute-force search"; enumeration exposed OneDrive shared content, including files for which the user never generated a short URL; 7% of exposed OneDrive accounts allowed anyone to write into them (malware-injection vector); Google Maps short URLs revealed shared directions, exposing home addresses and sensitive destinations. **[P]** (abstract page only; full paper not read) — [arXiv 1604.02734](https://arxiv.org/abs/1604.02734)
- Google retrofitted resource keys onto existing Drive links to protect against unintended access, breaking old links for people who had not opened the file before. **[P]** — [Google Workspace admin help](https://knowledge.workspace.google.com/admin/drive/manage-the-link-sharing-security-update-for-files)
- Etherpad CVE-2018-9325: export of all pads without knowing their names (server-side bypass of name-as-secret). **[snippet]** — [OSV](https://osv.dev/vulnerability/CVE-2018-9325)
- Malwarebytes article "Be careful what you put in 'anyone with the link' Google Docs" reportedly describes a credentials document with that setting appearing in Google Search, and a Japanese game developer whose Drive, set to anyone-with-link from 2017 to 2023, exposed 1,369 files and data of 935,779 people; Google's position is that such files are not indexed unless the link is posted somewhere crawlable. **[snippet]** — not opened, treat as unverified — [Malwarebytes](https://www.malwarebytes.com/blog/news/2026/08/be-careful-what-you-put-in-anyone-with-the-link-google-docs)
- TechCrunch (31 July 2025) reported shared ChatGPT conversation links being indexed by Google and other search engines; OpenAI removed the discoverability feature. **[snippet]** — [TechCrunch](https://techcrunch.com/2025/07/31/your-public-chatgpt-queries-are-getting-indexed-by-google-and-other-search-engines)
- A VentureBeat piece reportedly covers shared Claude conversations/artifacts appearing in Google search via `site:claude.ai/share`, with the vendor saying share links appear in search only when posted somewhere crawlers can see. **[snippet]** — not opened, date and details unverified — [VentureBeat](https://venturebeat.com/technology/uh-oh-some-claude-shared-conversations-and-artifacts-appear-to-be-indexed-and-publicly-accessible-on-google-search)
- Mysk 2020: chat-app servers fetching and (for some) retaining copies of privately shared links. **[S]** — [Mysk](https://www.mysk.blog/2020/10/25/link-previews/)

### Inferences
- Lesson 1 (entropy): never let a short code be the standing identity of a space; 5–6 character tokens were enumerated at scale. Short codes only as rate-limited, expiring exchange tokens.
- Lesson 2 (exposure, not guessing, is the realistic threat): for a few families the risk is not brute force of a 128-bit token but a parent pasting the link into a class WhatsApp group or a public page. Mitigations that actually address this: token in fragment (crawlers and server-side previewers do not receive it), `noindex` + robots disallow, invite expiry, link exchanged for per-device credential, reset button.
- Lesson 3 (server bugs bypass the model): Etherpad's CVE shows every server endpoint (export, list, search, backups) must be scoped by the space credential; in a multi-family bot, the equivalent bug is a retrieval/LLM query that is not filtered by family ID. Tenant isolation must be enforced server-side on every read, independent of the link scheme.
- Given the data is about children (pickup times, medicine), the link-only model is defensible for a hobby tool among a handful of trusting families only with the mitigations above, and families should be told plainly: "anyone who has this link/device can read everything."

### Gaps
- No systematic, peer-reviewed measurement of how often long (≥128-bit) capability links leak via previews/history/sync was found; evidence is incident-based.
- The full "Gone in Six Characters" paper (numbers of URLs scanned, Google Maps percentages) was not read — only the abstract.
- The Malwarebytes, TechCrunch and VentureBeat items are search-snippet only; dates and figures should be re-verified before being quoted in a final report.
