# Glossary

**Widget**: the chat launcher + chat box a business embeds on its website. One per business.

**Widget token**: UUID identifying a business's widget (`whatsapp_widgets.token`). Public: it sits in the embed snippet.

**Embed snippet**: the `<script src=".../es.chat.min.js?t=TOKEN">` tag the app's Website Widget page hands out.

**Widget config** (`WidgetConfig`): display data for one widget, as the public
`GET /api/v1/whatsapp-widget/data?token=` returns it: business name, logo, status, colours, welcome message, button
label, wa.me link, brand name, orientation.

**Config source** (`ConfigSource`): the seam that turns a widget token into a widget config. Adapters: HTTP (the API) and
fixture (dev, Storybook, tests).

**Launcher**: the round WhatsApp button fixed to a bottom corner (`.es-chat-iconButton`).

**Chat box**: the card that slides up from the launcher (`.es-chat-box`): header, welcome bubble, start button.

**Welcome bubble**: the single incoming-message bubble in the chat box (`.es-chat-cloud`), showing the welcome message
and the time the visitor opened the chat.

**Start button**: the call to action that opens WhatsApp with the pre-typed message (`.es-start-button`).

**Nudge**: the "need help?" bubble that pops up above the launcher after a delay if the visitor hasn't opened the chat
(`.es-notification-bubble`). Off unless the embed sets `data-nudge`.

**Brand name**: the "POWERED BY" name: `EASYSOCIAL.IO`, or the partner's brand for white-label businesses.

**Orientation**: which bottom corner the widget sits in, `left` or `right`.

**Inline mode**: mounting into a host element instead of the viewport (Storybook, a future app preview).

**Web chat**: the independent messaging channel on a business's website, with its own versioned loader and Shadow DOM.
The WhatsApp widget (called Widget in older docs) remains unchanged.

**Visitor**: a browser user before an accepted first text or starter tap. Opening the launcher creates no Lead.

**Browser identity**: a 30-day conversation credential, separate from a fixed 24-hour billable session.

**Given number**: an unverified number explicitly collected by the team or Superbot; never a Visitor's verified identity.
