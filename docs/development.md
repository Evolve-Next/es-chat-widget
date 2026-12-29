# Development guide: es-chat website widget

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

| Command                 | What it does                                                                                    |
| ----------------------- | ----------------------------------------------------------------------------------------------- |
| `npm run dev`           | Playground on http://localhost:5180: fixtures or a live token, every config field editable      |
| `npm run storybook`     | Storybook on http://localhost:6006: every widget state, controls, a11y checks                   |
| `npm run build`         | `dist/es.chat.{js,min.js,css,min.css}` for production (`api.easysocial.in`), no source maps     |
| `npm run build:staging` | Same into `dist-staging/`, pointed at `stg-api.e-so.in`                                         |
| `npm test`              | Unit tests (happy-dom) + the dist contract test if `dist/` exists                               |
| `npm run check`         | typecheck + lint + format check + build + all tests (what CI runs)                              |
| `npm run deploy`        | `check`, then `firebase deploy` of `dist/` to site `easysocial-chat` (project `app-easysocial`) |

Dev pages (with `npm run dev` running):

- `/` playground: switch config source, override any field, toggle nudge, open/close.
- `/embed.html` loads the **built** `dist/es.chat.min.js` exactly like a customer page, against the dev server's mock
  API (`?fixture=left`, `?min=0`, `?nudge=3`).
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
stories/              Storybook stories (inline mount + fixtures)
tests/unit            mount / config / embed behaviour
tests/dist            public file contract (4 files, no maps, classic script, size budget)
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
as alternative CDNs (tested on a localhost page, 1.0.2):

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

## Web chat (separate from WhatsApp)

The approved v1 Visitor contract is pinned to API-1 version 1.0.10, revision
`c95a76ebd7f5987c14f304ee2fd7f0347dd4124f`. The public widget contains no private management or Agent schemas.

`npm run build:webchat` builds `dist-webchat/webchat/v1/chat.js` (lightweight classic async script) and the lazily
loaded `chat-app.js`. Keep `dist/` and all original WhatsApp contract tests unchanged. `npm run build:release`
assembles the checked legacy dist and Web chat files into `dist-release/`, the hosting artifact. Only the coordinated
release may publish it. Web chat integration and release PRs use `feature/web-chat*` branches; CI builds and checks them
without creating Firebase previews.

The Web chat loader reads its own `data-widget-key`, resolves the public settings and waits for a valid enabled
configuration before creating its isolated Shadow DOM launcher. No Visitor state is persisted before an intentional send.
The app code loads only when the launcher opens. Use local fixture requests for browser testing, not live accounts.

W2 uses the stable public identity scope across widget-key rotation. Older settings without the scope are isolated by widget key; they are safe but cannot promise rotation continuity. A first intentional text/starter creates the credential and persisted pending message with its stable ID. Socket.IO uses the dedicated Web chat namespace; HTTP events and current snapshots recover missed data. Run `npm run test:webchat-session-browser` with a local Chromium browser. It intercepts all network and exercises both tabs, lost acknowledgements, verification, reset/expiry, scope rotation and transport recovery with only synthetic data.

W3 renders public rich messages and only authorized private media bytes; attachment transfer uses separate write-only
grants (no Visitor headers), a maximum of two concurrent PUTs, verifier polling and a stable outgoing message ID. No
message is sent until the server marks the upload ready. Voice/location use explicit visitor actions and a reviewable
preview. Use `npm run test:webchat-media-browser` with local Chromium to exercise the complete synthetic public UI.
The canonical public Visitor messages, submissions, HTTP and socket fixtures were compared byte-for-byte as JSON structures
and are unchanged at the final 1.0.10 contract. Source fixture blob: `4ca6bf00f96d3d0c17664a03a8a34a58777e0176`;
OpenAPI blob: `5616c13a51b9cbd6e0ec1e236e91c62b57b98a0a`. The pin does not imply live API integration.
Native screen-reader interaction must be verified in R1: this cloud runner is headless Chromium without a display, Orca,
AT-SPI or a speech backend. Use an authorized desktop Screen Reader (e.g. NVDA/Chrome, VoiceOver/Safari or Orca/Firefox)
on a synthetic fixture host and verify launcher/dialog focus, message log announcements, keyboard choices/calendar, lazy
playback controls, upload progress/focus and focus return. Record actual spoken output; accessibility-tree snapshots alone
are not screen-reader evidence.

The regional map preview uses bundled public-domain Natural Earth 1:110m land vectors rounded to 0.1 degree
(https://www.naturalearthdata.com/downloads/110m-physical-vectors/). It is an offline regional overview, not a street map.
No location is sent to a tile server; the visitor may explicitly follow the Open in Maps link for detail. Calendar cells
use only server-offered ISO dates and IDs; the supplied business timezone and confirmed title remain visible.
