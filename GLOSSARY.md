# Glossary

This repository holds two products. "Widget" always means the first.

## WhatsApp widget

**Widget**: the chat launcher + chat box a business embeds on its website, which opens WhatsApp. One per business. In
the app and in documents about both products: "WhatsApp widget".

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

## Web chat

**Web chat**: the channel where people chat with a business on the business's own website, without WhatsApp. A separate
script from the Widget; where both are on a page and Web chat runs, it hides the Widget's launcher and nudge. Closed to new
chats and without a WhatsApp link, it leaves the place to the Widget for a Visitor without a conversation.

**Visitor**: a person on the website who has not written yet. The first message or starter makes them a **Lead**.

**Widget key**: the public `data-widget-key` in the Web chat embed code. It selects the settings and gives no access to
any conversation. Not the Widget token.

**Loader** (`webchat/v1/chat.js`): the small script a business embeds. Reads the public settings, draws the launcher, and
loads the app when the Visitor opens the chat.

**App** (`webchat/v1/app.js`): everything inside the open chat.

**Frame**: what the loader gives the app to draw in (`WebChatFrame`), and so the interface between the two.

**Public settings** (`WebChatSettings`): name, colours, side, welcome message, starters, links and texts of one
business's Web chat. The **settings source** (`SettingsSource`) loads them: from the API, or from fixtures.

**Launcher**: the corner tab ("Ask us" + speech mark) that opens the chat and shortens to the mark after 160 px of
scrolling. Same word as for the Widget; each product has its own.

**Panel**: the open chat: full-height 460 px column on desktop (full screen on a phone), with top line (name and close),
conversation, composer (with "+" menu) and foot line.

**Welcome message**: the business's first text in an empty conversation, set in large type above the starters. Supports
WhatsApp-style formatting.

**Starter**: one of up to four rows under the welcome message, in the Visitor colour. Choosing it fades the others and
sends its label as a heading.

**Composer**: the message field, "+" menu button, optional microphone button and send button.

**Unavailable state**: shown in place of the message field while the business takes no messages: the business's own text,
"Try again" and, if enabled, "Continue on WhatsApp". Starters hide on the first screen; a typed draft stays in the
composer.

**Notice**: something below the messages that the Visitor has to know or decide: unavailable, expired, storage blocked, an
incomplete reset, an update. The **strip** under the header is about the connection.

**Unread badge**: the number on the launcher. Up to 99, then "99+".

**Attribution**: the "Powered by" line: EasySocial, or the partner's brand. No line for a partner without a brand name.

**Conversation**: what one Visitor and one business write to each other, on one website in one browser. Ends for the
browser 30 days after its last message, by a reset, or when the API revokes it. The team keeps it in the inbox.

**Secret**: the random text that opens a conversation. Made at the first send, stored in the browser, sent only in the
`Authorization` header. **Identity**: the secret and what the tabs know about it.

**Scope**: the public ID of the business in the settings of the API. The same for all its widget keys, so a conversation
survives a new key. An older API does not send it.

**Outbox**: the Visitor's messages that the API has not accepted yet. **Draft**: a text that was never accepted, and that
the Visitor gets back.

**Reset** ("Start new chat"): clears the chat at once in every tab and revokes the secret. Incomplete until the API knows.

**Change**: something that happened in a conversation, with its place in the order (`sequence`): a message, a reaction, a
receipt. **Checkpoint**: the cursor from which the next changes are asked for.

**Upload**: one file of the Visitor on its way: waiting, uploading, checking or failed. When it is ready it becomes a
message and leaves the list. A **selection** is what the Visitor picked at once, five files at most.

**Grant**: the API's permission to write one file into the storage, for ten minutes. The space it keeps for that file is the
**reservation**.

**Tray**: the files that a Visitor picked, with their captions, before they are sent. At most five.

**Voice note**: a recording made in the chat. Any other sound is an audio file.

**Prompt**: a message of the business that asks for one answer inline in the text: reply buttons, a list, a date
calendar (offered weeks only) or a rating (CSAT). **Open** until it is **answered** or **closed** (afterwards only its
words remain). A **stale** answer came too late.

**Team member name**: optional first name (`sender_name`) shown in quiet type above consecutive replies written by a
person when the business enables it.

**Color scheme** (`appearance.color_scheme`): `auto` (matches the host website's background on each opening), `light`, or
`dark`.
