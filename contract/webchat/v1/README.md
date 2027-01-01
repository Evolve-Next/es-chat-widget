# Web chat contract v1

The shared contract of easysocial-api, es-chat-widget, easysocial-app, engage-app and easysocial-agents.

| File            | Content                                                                             |
| --------------- | ----------------------------------------------------------------------------------- |
| `openapi.json`  | OpenAPI 3.1: Visitor API, team API, the changed existing routes, agents' file route |
| `schemas.json`  | JSON Schema 2020-12 for every body, socket event, stored row and agents message     |
| `limits.json`   | Lengths, counts and file formats as data                                            |
| `fixtures/`     | Plain JSON examples. Each file is an object of named cases                          |
| `manifest.json` | Version, and for each file its SHA-256; for each fixture its schema and direction   |

## Use it

1. Copy this folder at one commit. Record the commit. Do not edit the copy.
2. For each entry of `manifest.fixtures`: check `sha256`, then validate **each value** of the file against `schema`.
   `schema` is a file name and a JSON pointer. `schemas.json` has no outside references.
3. `valid: false`: each case must fail. With `rule`, the schema passes and the named rule refuses it:
   `list_rows_total` allows 10 rows over all sections, which JSON Schema cannot add up.
4. Run your own code on the cases: parse the valid ones, produce the ones that go out from you.

```js
import Ajv from "ajv/dist/2020.js";
const ajv = new Ajv({ strict: false });
ajv.addSchema(schemas, "schemas.json");
const check = ajv.compile({ $ref: fixture.schema });
```

```python
from jsonschema import Draft202012Validator
name = fixture["schema"].rsplit("/", 1)[1]
check = Draft202012Validator({"$ref": f"#/$defs/{name}", "$defs": schemas["$defs"]})
```

`*_cases.json`, `team/capability.compatibility.json` and `visitor/recovery.json` describe behaviour. Test your code against their `expect`, `response` or `acknowledgement`.
A case named `decision_*` is an example as an approved decision printed it. `visitor/conversation.decision.json` predates `event_cursor` and `event_sequence`: real answers are in `visitor/conversation.json`.

## Rules

- Branch on codes, never on `message`. Ignore unknown fields. An unknown enum value is never an error: an unknown platform is an unsupported channel, an unknown message type shows the fallback text.
- A cursor is opaque: never read a number from it. Order events by `sequence`, starting from `event_sequence` of GET /conversation.
- A capability is on only when `available` is exactly `true`.
- `1.x` only adds: optional fields, codes, events, routes, fixtures. A field never changes its meaning. A breaking change is `v2` in a new folder and under `/api/v2/webchat`.
- A fix of an example or a description is a patch version.

## Change it

Ask the API lead: what is missing, which approved decision needs it, and the proposed shape. Only easysocial-api edits this folder.
After an edit, set `version` in `manifest.json` and `openapi.json`, and the SHA-256 of each changed file (`sha256sum`). `tests/unit/web_chat/web_chat_contract.spec.ts` checks the rest.

## Changelog

**1.9.0** only adds:

- `CHAT_UNAVAILABLE` for POST /uploads and its `complete`: the team blocked the Lead. The Visitor never learns the reason.
- Limits `image_jpeg_scans`, `image_pixels`, `image_side`.
- Text: how a Visitor socket ends and when to connect again; starters differ without regard to upper and lower case; the upload address of an API in development.

**1.8.0** only adds: the ID of a message row (`TeamMessageRow`, `message-event`, the answer of a send) can also be text, as every channel sends it. Compare IDs as text.

**1.7.0** only adds:

- Segment condition `platform` (`SegmentPlatformCondition`). `web_chat_excluded_count` is inside `payload`.
- Limits `header_text`, `footer_text`, `list_button`, `link_button`.
- Activation issue `BOT_CHECK_UNAVAILABLE`: only EasySocial can fix it.
- `cause`, `chatflow_name` and `parent_chatflow_name` of a chatflow issue.
- `PUT /chatbots/{chatbotId}` for the Web chat chatbot; `[given_number]` in chatflows.

**1.6.0** only adds: `client_message_id` in the `message-event` of a team send. Text: which socket gets which event of a team send; a Lead row without `platform` is not loaded yet.

**1.5.0** only adds:

- Settings: `whatsapp.connected_number`, for the confirmation of another number.
- Schemas for `last_message` of a Lead and for a found message (`LeadLastMessage`, `FoundMessage`).
- Text: a suspended format stops every sender, a suspension of the uploads only the Visitor; the reactions of the team; repeats, expiry and limits of an upload.

**1.4.0** only adds: `scope` in the Visitor settings, which stays the same when the widget key changes. `client_message_id` on the team's own rows. `visitor_code` in the answer of `lead/dashboard/queue` (`LeadQueue`). Text: GET /events is the heartbeat of an open, visible chat.

**1.3.0** only adds:

- Superbot reasons `SUSPENDED_GLOBALLY` and `SUSPENDED_FOR_BUSINESS`, in the capability and with `SUPERBOT_UNAVAILABLE`: EasySocial sends the conversations to the team.
- 403 `WEB_CHAT_UNAVAILABLE` for `platform=WEBCHAT` on `chatbots/setting`, the chatflow list and the template list. `chatbots/setting`: 403 while the business has no Web chat, 404 when it has Web chat and nothing was saved.
- Text: the team follows the file route while Web chat is off; `chatbots/update-status` without `platform` never changes the Web chat mode.

**1.2.0** only adds: agents can send an action with `type` null, which means no action. Text: a file ID serves a HEIC or HEIF upload as JPEG, also to agents.

**1.1.1** Text only: the widget can read every answer from any origin, refusals included (CORS rule in the `openapi.json` description).

**1.1.0** only adds to 1.0.0: each valid 1.0.0 fixture passes the 1.1.0 schemas.

- Builder capability: a reason for 20 more step types, and `sub_codes` for a variant with another answer. Step 109 is supported, its variant `qrCode` is not.
- `send-webchat-message`: `lastId` can be a string of digits.
- Superbot output: `reaction`, with a case.
- Text: a message that is already shown is not shown again; no `text` on a media row; the existing routes refuse `WEBCHAT` until the API opens the channel, and the 422 of `leads/disengage` has its own shape (`TeamFieldMessagesError`).
- 216 more invalid cases.

**1.0.0** First version.
