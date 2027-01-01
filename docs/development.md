# Development guide: es-chat website widget

Two products live here: the **WhatsApp widget**, which most of this page is about, and **Web chat**
([below](#web-chat)). Terms: [GLOSSARY.md](../GLOSSARY.md).

WhatsApp click-to-chat widget that businesses embed on their own websites. They configure it in the EasySocial app
(**Integrations → Website Widget**, `app/src/Components/BusinessSettings/IntegrationDetail/WebsiteWidget`), copy the
snippet, and visitors get a launcher that opens a chat card and hands off to `wa.me`.

```html
<script src="https://cdn.easysocial.in/es.chat.min.js?t=WIDGET_TOKEN"></script>
<!-- white-label partners: https://cdn.msgmaker.in/es.chat.min.js?t=… ; readable build: es.chat.js -->
```

| Script attribute  | Effect                                                       |
| ----------------- | ------------------------------------------------------------ |
| `?t=` / `?token=` | Widget token (required)                                      |
| `data-api`        | API origin override (default baked in per build mode)        |
| `data-nudge`      | Show the "need help?" bubble after N seconds (off if absent) |
| `data-nudge-text` | Bubble text                                                  |

## Commands

| Command                                | What it does                                                                                                                     |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                          | Playground on http://localhost:5180: fixtures or a live token, every config field editable                                       |
| `npm run storybook`                    | Storybook on http://localhost:6006: every widget state, controls, a11y checks                                                    |
| `npm run build`                        | `dist/es.chat.{js,min.js,css,min.css}` for production (`api.easysocial.in`), no source maps; `dist-webchat/`; both in `hosting/` |
| `npm run build:staging`                | Same into `dist-staging/`, `dist-webchat-staging/` and `hosting-staging/`, pointed at `stg-api.e-so.in`                          |
| `npm test`                             | Unit tests (happy-dom) + the dist contract tests if `dist/` and `hosting/` exist                                                 |
| `npm run test:browser`                 | Web chat in real browsers on the built files; `-- --project=chromium`, `firefox` or `webkit` for one                             |
| `npm run evidence:webchat -- <folder>` | Screenshots and videos of Web chat from the built files, for a pull request                                                      |
| `npm run check`                        | typecheck + lint + format check + build + all tests (what CI runs)                                                               |
| `npm run deploy`                       | `check`, then `firebase deploy` of `hosting/` to site `easysocial-chat` (project `app-easysocial`)                               |

Dev pages (with `npm run dev` running):

- `/` playground: switch config source, override any field, toggle nudge, open/close.
- `/embed.html` loads the **built** `dist/es.chat.min.js` exactly like a customer page, against the dev server's mock
  API (`?fixture=left`, `?min=0`, `?nudge=3`).
- `/webchat.html` runs Web chat from source with any sample settings (`?settings=full`), against the API in memory of the
  tests, which answers each message; `?built=1` uses the built files, `?dark=1` a dark page, `?person=1` replies with a
  team member's first name, `?rtl=1` a right-to-left page, `?whatsapp=1` loads the WhatsApp widget on the same page.
- `/compare.html` puts the pre-Vite widget (`reference/v0`) next to the new build for the same token.

## Layout

```
src/
  index.ts            CDN entry: read the script tag, add font + stylesheet, load config, mount on <body>
  core/config.ts      WidgetConfig + ConfigSource seam (httpConfigSource, fixtureConfigSource)
  core/mount.ts       mount(target, config, options) → { open, close, toggle, destroy }
  core/embed.ts       script-tag parsing, asset injection, start()
  core/dom.ts         tiny element builders (text only, never innerHTML)
  styles/*.scss       es.chat.scss → es.chat.css / es.chat.min.css
  dev/                fixtures + playground (never shipped)
  webchat/            Web chat, see below
stories/              Storybook stories (inline mount + fixtures)
tests/unit            mount / config / embed behaviour; webchat/ for Web chat
tests/dist            public file contract (4 files, no maps, classic script, size budget); Web chat files (gzip: chat.js under 6 KB, app.js under 65 KB) and hosting/
tests/browser         Web chat in real browsers (Playwright)
reference/v0          the pre-Vite files as served on 2026-11-29, for compare.html
```

## Releasing

Push to a branch to deploy: `staging` (staging channel), `production` (live CDN), `npm` (npm publish). Every push runs
the full check first. Steps, rollback and one-time setup: [deploy.md](deploy.md).

Both `cdn.easysocial.in` and `cdn.msgmaker.in` serve the `easysocial-chat` site; the script loads the stylesheet from
whichever origin served it.

## npm package

The same build is published as [`easysocial-chat-widget`](https://www.npmjs.com/package/easysocial-chat-widget):

```ts
import { httpConfigSource, mount } from "easysocial-chat-widget";
import "easysocial-chat-widget/style.css";

const config = await httpConfigSource("https://api.easysocial.in").load(token);
const widget = mount(document.getElementById("preview")!, config, { inline: true, open: true });
// widget.open(), widget.close(), widget.destroy()
```

The CDN files are in the package too (`easysocial-chat-widget/cdn/es.chat.min.js`), so jsDelivr and unpkg serve them
as alternative CDNs (tested on a localhost page, 1.0.1):

| CDN      | Script                                                                                   |
| -------- | ---------------------------------------------------------------------------------------- |
| jsDelivr | `https://cdn.jsdelivr.net/npm/easysocial-chat-widget@<version>/lib/cdn/es.chat(.min).js` |
| unpkg    | `https://unpkg.com/easysocial-chat-widget@<version>/lib/cdn/es.chat(.min).js`            |

- The full `/lib/cdn/…` path is required: the script finds its own tag by `es.chat` in the URL and derives the
  stylesheet from it. A bare package URL serves the script but finds no token.
- Ranges (`@1`, or no version) are cached by jsDelivr for 12 h at the edge and 7 days in browsers; purge the edge with
  `https://purge.jsdelivr.net/npm/easysocial-chat-widget@1/lib/cdn/es.chat.min.js` after a release.
- cdnjs doesn't carry the package: it needs an open-source license and 800+ monthly npm downloads.

### Stylesheet before mount

`start()` (`core/embed.ts`) mounts only after the config, `<body>` **and the widget stylesheet** are ready. Without its
CSS the widget is a page-long column of unsized icons and text in the host page's flow, which is what happened when the
stylesheet arrived after the API reply (cold cache, slow CDN). If the stylesheet fails, the widget logs
`Stylesheet failed to load: <url>` and doesn't mount. The Roboto font is not waited for.

## How it fits together

- **`mount(target, config, options)`** renders the widget from a `WidgetConfig` and returns `{ open, close, toggle, destroy }`.
  Storybook calls it directly in inline mode.
- **`ConfigSource`** turns a widget token into a `WidgetConfig`: `httpConfigSource` (the API) or `fixtureConfigSource`
  (dev, Storybook, tests).
- **`src/index.ts`** is the CDN entry: reads the script tag, adds the font and stylesheet, loads config, mounts on
  `<body>`.

Storybook's controls map onto `WidgetConfig` fields, the same ones the app's settings form saves.

## Web chat

A chat on the customer's own website ([ADR 0002](adr/0002-web-chat-is-a-separate-script.md)). Ships disabled: it shows
nothing unless the API says `enabled`.

```html
<script src="https://cdn.easysocial.in/webchat/v1/chat.js" data-widget-key="wc_…" async></script>
<!-- white-label partners: https://cdn.msgmaker.in/webchat/v1/chat.js -->
```

`data-api` overrides the API origin, as for the widget.

**Google Tag Manager** may drop `data-widget-key` from a pasted `<script src>` tag. Use a Custom HTML tag that creates the
element in JavaScript. Not tried in a real container yet:

```html
<script>
  (function () {
    var script = document.createElement("script");
    script.src = "https://cdn.easysocial.in/webchat/v1/chat.js";
    script.async = true;
    script.setAttribute("data-widget-key", "wc_…");
    document.head.appendChild(script);
  })();
</script>
```

```
src/webchat/
  contract/           the ONLY place that knows the API's paths, headers, envelope and field names
  loader/             → chat.js: embed tag, settings source and retries, host element, keeping it on the page, corner tab launcher, hiding the WhatsApp widget
  app/                → app.js: column/full-screen panel, messages, inline choices & calendar, motion, website theme detection, files, notices, composer, "+" menu, scrolling, sound, phone keyboard
  conversation/       the conversation engine, without a screen: identity, sending, tabs, history, live delivery
  media/              files and voice notes, without a screen: uploads, recorder, files as blob: addresses
  actions/            answers to prompts, reactions, calendar, location and links, without a screen
  palette.ts          OKLCH light and dark palettes from primary, Visitor and business colours (4.5 text, 3 icons/edges)
  colour.ts           contrast helpers and `paint()` for button colour (shared by loader and app)
  app-interface.ts    what the two files know about each other
  settings.ts         settings as the chat uses them, and their defaults
  strings.ts          all English UI text of loader and app
  dev/                script of /webchat.html, and a conversation and files that stand still for Storybook and tests (never shipped)
```

- **Look ("Page")**: the launcher is a corner tab ("Ask us" + speech mark) flush with the edges that shortens to the mark
  after 160 px of page scrolling (flush on the side with both inner corners rounded when raised above the bottom edge on
  an iPhone). Open, the panel is a 460 px full-height column on desktop and fills the visual viewport on a phone (also above
  the on-screen keyboard). Top line holds only the business name (with optional picture) and close button. On the first
  screen, the welcome heading and starters stand on the message field; when the business is closed, starters hide and the
  closed block takes the place of the field. Messages are set as a page rather than bubbles: Visitor text is a heading
  (24/31, stepping down to 18/27 over 90 Unicode characters) in the Visitor colour, business text is 17/27 on the page
  ground, and turns before the latest Visitor message take the quiet colour. Choices (reply buttons, lists with sections
  and descriptions, ratings, and calendars showing only weeks with offered days across every offered month plus their time
  zone) sit inline in the text. The "+" button beside the message field holds files, location, start new chat, sound, and
  Continue on WhatsApp. Time and reaction button appear on pointing (350 ms), tap, or keyboard focus without shifting
  layout; a quiet time line separates breaks of an hour or a new day; an optional team member first name (`sender_name`)
  appears above consecutive human replies. The foot line shows "Powered by" at the start and Privacy Policy at the end;
  while Turnstile verifies, one line ("Checked by Cloudflare Turnstile" + "Privacy terms") takes its place for 5 s.
- **Movement (`app/motion.ts`)**: opening unfolds from the button over 420 ms with a matching shadow layer on desktop,
  bringing in the name, welcome, starters, composer and foot line. Sent and chosen words travel on an `aria-hidden` flight
  layer over 340 ms (`cubic-bezier(0.22, 1, 0.36, 1)`) in lockstep with the conversation glide; unchosen choices, dates
  and starters fade out in place over 100 ms before the chosen words cross their area. Incoming answers and the typing
  cursor wait for an active flight to land while screen-reader announcements remain immediate. Scrolled messages fade out
  under a 28 px top mask paired with `MARGIN` in `scroller.ts` (disabled in forced colours). While waiting for a reply, an
  accent cursor pulses; after 6 s without an answer or cursor on the first wait per page load, the waiting hint shows.
  `prefers-reduced-motion: reduce` is read live on every animation and disables all movement.
- **Palette and dark mode (`palette.ts`, `app/website.ts`)**: all open-chat colours come from OKLCH CSS variables in
  `palette.ts`, tested against 192 brand colours (4.5:1 text, 3:1 icons and edges) in light and dark. `appearance.color_scheme`
  accepts `auto` (default), `light`, or `dark`; `auto` inspects the host website's background colour (and `color-scheme`
  when transparent) on each opening rather than the Visitor's device preference. `colour.ts` `paint()` deepens mid-tone
  brand colours to reach 4.5:1 with white and keeps light colours intact with dark text of the same hue.
- **Size budgets and build replacements (`scripts/build-webchat.mjs`)**: gzipped `chat.js` must stay under 6 KB (6,144 B)
  and `app.js` under 65 KB (66,560 B), enforced by `tests/dist/webchat.test.ts`. To fit inside 65 KB without dropping
  behaviour, `scripts/build-webchat.mjs` pins exact Socket.IO/Engine.IO versions (`WRITTEN_FOR`), replaces unused parts
  (WebTransport, binary packet encoders/decoders, legacy URL/querystring parsers replaced with native `URL` and
  `URLSearchParams`, and XHR long-polling replaced with `fetch` + `AbortController` so closing aborts pending polls), and
  mangles internal property names in `OWN_NAMES` (checked against the contract, storage and loader boundary) and
  `LOADER_NAMES`. Both files
  are built for `es2020`; older browsers show no button.
  `tests/browser/live-socket.spec.ts` verifies the built `app.js` against a real cross-origin Socket.IO server over both
  WebSocket and long-polling.

- **Contract**: `contract/webchat/v1/` is an unedited copy from easysocial-api ([SOURCE.md](../contract/webchat/SOURCE.md)):
  never edit it. `src/webchat/contract/` is typed from it. `tests/unit/webchat/pinned-contract.test.ts` checks its
  checksums and every example against its schema. A new copy with a new invalid example needs its reason in that test.
  Sample settings (`contract/fixtures.ts`) are the copy's examples plus a few variations, which must pass the schema too.
- **Order of events**: the loader asks for the settings (404, 403 and other 4xx: hidden at once; network errors, 408, 429
  and 5xx: five quiet retries, then hidden; hidden at once if the server asks to wait longer than five minutes), draws the launcher, and imports `app.js` on the first click. The app gets
  the settings exactly as the API sent them and reads them with its own contract code.
- **A Visitor who comes back**: the loader looks whether `localStorage` has a key of Web chat (`hasStoredChat`). Only then
  it imports `app.js`, after the page's `load` event, so that the launcher shows the unread count. The loader never writes
  storage.
- **Closed, and a WhatsApp widget on the page**: when the settings have no WhatsApp link and nothing goes on in this browser
  (`hasStoredChat(…, true)`), the loader asks GET /availability, without a secret, before it draws its button. With
  `can_start: false` the WhatsApp widget stays. No answer counts as open. Later the app says it with `setClosed`, and the
  loader acts on that when the Visitor closes the chat. Pages without a WhatsApp widget or with the link ask nothing.
- **The screen** (`app/panel.ts`) draws a `ConversationState` and calls the actions of `Conversation`; it keeps no state of
  the conversation itself. Changes that come together are drawn once. `content.ts` is the only place that turns a message
  into elements: one entry of `RENDERERS` per type. `scroller.ts` decides what is in view and calls `markViewed`.
- **Kinds of messages**: a renderer gives a `Shown`: its elements, what is heard, and what to do when something changes or
  the message goes. `attachment.ts` has the files, `prompt.ts` the questions with `calendar-view.ts`, `place.ts` the
  locations (a drawn map, the same for every place and hidden from screen readers: nobody is asked for a real one), `player.ts` every sound. A picture loads when it comes into
  view, by its small image if it has one; a video, a sound and a document load when the Visitor asks for them.
- **Sending files, voice notes and locations** (`tools.ts`): the buttons before the message field, shown only when the
  settings and the API allow it, and the sheet that takes the place of the field: `tray.ts`, `recorder.ts` and
  `location-sheet.ts`. The draft stays in the field. `upload-list.ts` shows files on their way below the messages.
- **In front of the chat** (`overlay.ts`): a full-screen photo viewer. Escape closes it and not the chat, Tab stays
  inside, and focus goes back. Keys reach the panel only through `handleKey`: the loader keeps them from every listener.
- **Speaking up**: only `announcer.ts` has live regions in the open chat. The message list is not one, or a screen reader
  would read out the history. Each dialog has its own (the panel, a picture, a list, the question before a new chat), as
  nothing outside of a modal dialog may be heard, and only the one in front speaks. `news.ts` says each new message once. While minimised the loader's status line says the count.
- **Loader and app of two releases** (`app-interface.ts`): what was added after the first release is optional on both sides.
  `tests/browser/versions.spec.ts` pairs each with the first one.
- **Conversation engine**: `createConversation` (`conversation/index.ts`) gives a state to read, a subscription and what a
  Visitor can do. Clock, randomness, storage, locks, page, network, socket and bot
  check come in as `Ports`: `browserPorts` has the real ones. `Outbox` delivers sends, `Stream` keeps the order of
  messages and changes, `Live` keeps an open chat up to date, `Line` is its socket (its states and who ends them: the table in
  `line.ts`), `Store` is what the tabs share, and a `Scope` ends
  everything that waits when a conversation or an open chat ends. A `message.*` event applies only right behind the one
  before it; a gap is filled with GET /events first.
- **Files and voice notes**: `createMedia` (`media/index.ts`) gives `uploads`, `voice` and `files`. Everything belongs to a
  `Session`, one conversation: when the engine's `secret()` changes, transfers, recording and `blob:` addresses end at once,
  and `uploads.getState().unsent` counts the files that went down with it. The API allows two uploads at once for all tabs
  of a Lead together, and counts each from its grant until it checks the file. So a file that failed, was cancelled or whose
  page goes away gives its place back (`Reservation`), and a wait that the API orders is no failure. After a transfer
  without an answer the API is asked before a repeat, as the browser may hide a refusal. What the API sends is only shown
  inline when it is a picture, a video or a sound: a `blob:` page would run as the customer's website.
- **Actions**: `createActions` (`actions/index.ts`) says how to show a prompt (`choice`) and a reaction, on top of the
  engine's state. `visibleItems` leaves out reactions on their way, which are items of the engine but no lines of the chat. A
  reaction that nobody answered stays in sight with `reactionNotice`, as the engine sends it again when it is back online.
- **A website with a Content-Security-Policy** has to allow:
  - `script-src`: our CDN (`https://cdn.easysocial.in`), for both files, and `https://challenges.cloudflare.com`
  - `frame-src`: `https://challenges.cloudflare.com`
  - `connect-src`: the API with `https://` and with `wss://`, and the storage for files
  - `img-src`: the host of the business picture, and `blob:`
  - `media-src`: `blob:`
- **Turnstile** (`turnstile.ts`): loaded when the API asks for a check. Cloudflare's script does nothing on a page that has
  a `window.turnstile`, so ours leaves `window` as soon as it is loaded. One of the website stays, and is used if it came
  first. The tests have a stand-in; after a change, try the real script by hand with Cloudflare's test keys.
- **Where the Visitor is**: each message says the page of that moment (`page_url`). A first one also says how they came:
  `landing_page_url`, referrer and campaign. That field is newer than our copy of the contract.
- **After "Start new chat"** the message field is empty in every tab (`resetCount` of the state).
- **What the engine stores** (`localStorage`, from the first send on, keys `es-webchat:<API>:…`, so that no API ever gets the secret of another one; an API is an origin, so there is one for each): the secret, texts without an
  acknowledgement, the unread count and read position, and after a reset the old secret until the API revoked it. Each
  entry says whose it is: the `scope` of the settings (`readScope`, passed as `ConversationOptions.scope`), or without one
  the widget key. A secret of another scope is never sent. Without scopes a secret of another key is tried once with GET
  /conversation. What was stored before the API sent a scope gets it when the chat starts.
- **A text that disappears from the storage** was finished by another tab, whose storage event says so, or the website
  cleared the storage: then the Visitor gets it back in `ended`. A tab renews its lease on the texts it sends, and takes
  over those of a tab that is gone.
- **When a chat has ended** (`notices.ts`): the notice asks to start the next chat. Beside a chat that another tab has
  started since, it offers to send the text there. An outdated version only shows the text, to copy.
- **One status at a time** (`status.ts`): offline, update or ended, unavailable, rate limit, reconnecting, in this order. A
  text that nobody sent yet stays on the screen in each of them.
- **For files and voice notes**: `secret()` is the secret for their requests, and `reportFailure(failure, secret)` takes
  their refusals: one that means the conversation or Web chat is over ends it.
- **Its tests** (`tests/unit/webchat/conversation/`) run tabs with a simulated clock, storage and network
  (`tests/webchat/world.ts`) against an API in memory (`tests/webchat/fake-api.ts`), which checks every request, frame and
  answer against the pinned contract and knows neither fetch nor Socket.IO, so other tests can use it. `interleavings`
  runs random orders of events: on a quiet website and on one that clears and fills the storage: `WEBCHAT_SEED=<n>` repeats
  one, `WEBCHAT_SEEDS=<count>` runs more. `media/` has the same for files, with
  `tests/webchat/media-world.ts` (microphone, storage, `blob:` addresses) and `fake-files.ts` (the API's side).
- **Nothing is stored** in the browser before the first message. Until then a page asks for the settings only (and see
  "Closed" above), and an open
  chat for `app.js`, the business's picture, and GET /availability without a secret. `loading.spec.ts` guards it.
- **Sound**: made with Web Audio, no file. `es-webchat-muted` in `localStorage` says that the Visitor switched it off; it
  can only be there after a first message, and outlives a reset.
- **Styles** are `loader.scss`, `app.scss` and `extras.scss`, inlined as text into the scripts. px only, logical properties for
  right-to-left. `PHONE_QUERY` in `viewport.ts` and `$phone` in `_look.scss` must match.

### Browser tests

`files.spec.ts` and `actions.spec.ts` have what a Visitor does with files and choices, `extras-look.spec.ts` checks axe,
small screens, zoom and right to left in each of these states. `samples/` are small files made with ffmpeg.
`npm run build`, `npx playwright install chromium firefox` once, then `npm run test:browser`. `tests/browser/harness.ts`
answers every request, so pages run as `https://shop.example.com` with the real CDN and API addresses and nothing touches
the network. `network.ts` puts HTTP, Socket.IO and Turnstile in front of the API in memory; a test can cut the connection,
lose an answer or share one network among tabs. CI runs them in Chromium, Firefox and Playwright WebKit (`browser` job in `ci.yml`). Playwright WebKit is not
Safari: check Safari and a real phone keyboard by hand before a release.
