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
