# 2. Web chat is a separate script, built and tested beside the WhatsApp widget

Date: 2026-12-30 · Status: accepted

## Context

Web chat is a chat on the customer's own website, not a button that opens WhatsApp. The WhatsApp widget is live on
customer sites with a fixed contract ([ADR 0001](0001-keep-v0-public-contract.md)): four files, `.es-*` classes that
customers restyle, no Shadow DOM. `dist/` may hold only those four files. Web chat must not change them, must not slow a
page down, and must not break one, also when our API is down.

## Decision

- **Its own address and folder.** `https://<cdn>/webchat/v1/chat.js`, from `src/webchat/`, built into `dist-webchat/`. A
  last build step puts `dist/` and `dist-webchat/` together in `hosting/`, which is what Firebase publishes. The path
  never matches `es.chat`, by which the WhatsApp script finds itself.
- **Two files.** `chat.js`, the loader, is what every page pays for: it reads the settings and draws the launcher.
  `app.js`, the chat, is imported when a Visitor opens it, or after the
  page's `load` event in a browser that holds a conversation, for the unread count. Both names are fixed, because a deploy removes files that are
  not in it and a cached loader would then ask for a chunk that is gone. The loader asks for `app.js?v=<hash>`.
- **One small interface between them** (`app-interface.ts`), because browsers cache each file for an hour and can pair two
  releases. `app.js` is an ES module, so handing over needs no global. The only global is `ESWebChat`, the guard against
  double embeds.
- **Isolation.** One `<es-webchat>` element at the end of `<body>`, with inline `!important` styles, and everything else
  in its shadow root. It is added when the page is parsed, and again, with its draft and focus, when the page swaps or empties
  its body. A page that is after the chat wins: when it has taken out the element and nothing else more than five times, or
  has drawn its body again and again without leaving the chat there for a second (25 times without a pause for the
  browser, or 1000 times with one). Not beside `<body>`: React 18 that renders the
  whole document (Next.js, Remix) allows foreign elements after its own in the body and nowhere else, and would throw the
  page and the chat away. Key events from inside the chat are stopped before the page's own shortcuts see them.
- **One widget on a page.** While Web chat's button is on the page, one document stylesheet rule hides the WhatsApp
  widget's launcher and nudge (not an open chat box or an inline widget). Where Web chat does not run or `app.js` cannot
  be loaded (or takes longer than 20 seconds), the rule is absent or removed so the WhatsApp widget stays or returns
  unchanged, also one that comes later. The same when Web chat takes no new conversation, its settings have no "Continue on WhatsApp"
  link, and this Visitor has no conversation: they would have no way to write. Never while the chat is open, but after it
  is closed or on the next page. Web chat waits while the Visitor has a WhatsApp chat box open. The WhatsApp
  widget knows
  nothing about Web chat.

## Consequences

- Customers cannot restyle Web chat with CSS. That is intended: settings hold what a business may change.
- A `transform`, `filter` or `opacity` on `<body>` itself also moves or changes the chat, as it does the WhatsApp widget.
- A page that refreshes by comparing (Turbo morphing) may take out only the chat each time. At the sixth such refresh the
  chat stays away until the next page load.
- A page listener on `window`, in the capture phase, added before the loader ran, still sees keys typed in the chat.
  Nothing a script can do prevents that.
- `import()` rules out browsers from before 2019. There the loader fails to parse and the page goes on without Web chat.
- `tests/dist/webchat.test.ts` guards the files, `tests/browser/` the behaviour on hostile pages.
- A breaking change needs `/webchat/v2/`.
