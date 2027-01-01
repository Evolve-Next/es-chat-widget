# AGENTS.md: web-widget (es-chat)

Repo `Evolve-Next/es-chat-widget`. Read `docs/development.md` (commands, dev pages, layout) and `GLOSSARY.md` (terms)
first; ADRs live in `docs/adr/`. `README.md` is the public page on GitHub and npm: keep it customer-facing and minimal,
with no internals, commands or API details.

## Rules

- **Public contract is fixed** (ADR 0001): `dist/` holds exactly `es.chat.js`, `es.chat.min.js`, `es.chat.css`,
  `es.chat.min.css`, no source maps; `.es-*` class names and DOM shape stay. `npm run test:dist` enforces it.
- **Web chat is a separate product** (ADR 0002): `src/webchat/` → `dist-webchat/`, script `/webchat/v1/chat.js`. It never
  changes the WhatsApp widget's code, files or tests. API field names and paths stay in `src/webchat/contract/`, typed from
  the pinned copy in `contract/webchat/v1/`, which is never edited here.
- **Business text is text**: every string from `WidgetConfig` goes through `textContent` (`core/dom.ts` `h()`), never
  `innerHTML`.
- **No network in `mount`**: config arrives as an argument. Anything that fetches goes behind `ConfigSource`.
- **New config fields** start in the API's public data endpoint (no edits to `api/` from here: file an issue in
  `Evolve-Next/easysocial-api`), then `WidgetConfig`, `src/dev/fixtures.ts`, a story, and a test.
- **Styles** live in `src/styles/*.scss`; brand colours are inline styles set by `mount`. Don't commit compiled CSS.
- **Imports** follow DECORUM order (packages → project → relative → styles); `npm run lint` enforces it.
- **Deploy = branch push** (`docs/deploy.md`): `staging`, `production` (live on every customer site), `npm`. Push to
  `production` or `npm` only with the user's go-ahead; never use `npm run deploy` unless asked.
- **npm entry** is `src/lib.ts`; anything exported there is public API, so changing it needs a semver bump.

## Verify a change

Web chat: `npm run build`, `npm run test:browser`, then `/webchat.html` and the "Web chat" stories. Widget:
`npm run check`, then with `npm run dev` running: `/` (playground), `/embed.html` (built bundle) and `/compare.html`
(against v0) in the integrated browser, plus the affected stories in `npm run storybook`.

## Agent skills

### Issue tracker

Track issues and specs in GitHub Issues for `Evolve-Next/es-chat-widget`. See `docs/agents/issue-tracker.md`.

### Triage labels

Use the five default triage labels. See `docs/agents/triage-labels.md`.

### Domain docs

This single-context repo uses `GLOSSARY.md` and `docs/adr/`. See `docs/agents/domain.md`.
