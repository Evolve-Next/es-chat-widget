// @vitest-environment node
// Checks the pinned copy of the contract itself: it is unedited, and each example does what the manifest says.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import type { ErrorObject } from "ajv/dist/2020.js";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";

import { answerSettings, wireFixtureNames } from "../../../src/webchat/contract/fixtures";

interface Fixture {
  path: string;
  schema: string;
  valid: boolean;
  rule?: string;
  cases: number;
  sha256: string;
}

const folder = new URL("../../../contract/webchat/v1/", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, folder));
const json = <T>(path: string) => JSON.parse(read(path).toString()) as T;

const manifest = json<{ version: string; files: { path: string; sha256: string }[]; fixtures: Fixture[] }>(
  "manifest.json",
);
const limits = json<{ list_rows_total: number }>("limits.json");

const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addSchema(json<object>("schemas.json"), "schemas.json");
const validator = (schema: string) => ajv.compile({ $ref: schema });

/** Rules that JSON Schema cannot express, by their name in the manifest. True when the value keeps the rule. */
const RULES: Record<string, (value: unknown) => boolean> = {
  list_rows_total: (value) => {
    const { interactive } = value as { interactive: { action: { sections: { rows: unknown[] }[] } } };
    return interactive.action.sections.flatMap((section) => section.rows).length <= limits.list_rows_total;
  },
};

/**
 * Why an invalid case must fail: where, which keyword, and the missing property or the limit if there is one. The errors
 * of every case, also of those without a reason here, are in the snapshot: read what changes in it at each new pin.
 */
const REASONS: Record<string, Record<string, string>> = {
  "agents.turn": {
    contact_number_on_web_chat: "/payload/contact_number type null",
    given_number_without_country_code: "/payload/given_number pattern",
    given_number_on_whatsapp: "/payload not",
    page_url_with_query: "/payload/web_context/page_url pattern",
  },
  "inbox.acknowledgements": {
    success_with_message: "/1 not",
    refusal_without_code: "/0/data required code",
    both_null: "/0 type object",
  },
  "inbox.send": {
    no_client_message_id: " required client_message_id",
    template: "/message/type enum",
    text_4097_characters: "/message/message/text maxLength 4096",
    file_over_http: "/message/message/link pattern",
  },
  "inbox.send.legacy": { last_id_is_not_a_number: "/lastId pattern" },
  "team.errors": {
    missing_code: " required payload",
    activation_without_issues: "/payload required issues",
  },
  "team.platform_details": { web_chat_without_state: " required state" },
  "team.settings": {
    name_61_characters: "/appearance/name maxLength 60",
    welcome_501_characters: "/welcome/message maxLength 500",
    prefill_256_characters: "/whatsapp/prefill maxLength 255",
    fifth_starter: "/welcome/starters maxItems 4",
    empty_starter: "/welcome/starters/0 minLength 1",
    color_name: "/appearance/primary_color pattern",
  },
  "visitor.conversation": {
    no_event_sequence: "/payload required event_sequence",
    event_sequence_as_text: "/payload/event_sequence type integer",
    no_event_cursor: "/payload required event_cursor",
  },
  "visitor.errors": {
    missing_code: "/payload required code",
    unknown_code: "/payload/code enum",
    code_with_wrong_status: "/status const",
    rate_limit_without_retry_after: "/payload required retry_after",
    success_true: "/success const",
  },
  "visitor.events": {
    durable_event_without_sequence: " required sequence",
    message_updated_does_not_exist: "/event enum",
  },
  "visitor.messages": {
    fourth_reply_button: "/interactive/action/buttons maxItems 3",
    eleventh_list_row: "/interactive/action/sections/0/rows maxItems 10",
    button_title_21_characters: "/interactive/action/buttons/0/reply/title maxLength 20",
    row_title_25_characters: "/interactive/action/sections/0/rows/0/title maxLength 24",
    row_description_73_characters: "/interactive/action/sections/0/rows/0/description maxLength 72",
    section_title_21_characters: "/interactive/action/sections/0/title maxLength 20",
    interactive_body_1025_characters: "/interactive/body/text maxLength 1024",
    script_link: "/interactive/action/parameters/url pattern",
    sixth_csat_option: "/interactive/action/options maxItems 5",
    database_id: "/id type string",
    choice_without_reply_to: " required reply_to",
    third_reaction: "/reactions maxItems 2",
  },
  "visitor.settings": {
    fifth_starter: "/payload/welcome/starters maxItems 4",
    duplicate_starter: "/payload/welcome/starters uniqueItems",
    starter_41_characters: "/payload/welcome/starters/0 maxLength 40",
    http_privacy_url: "/payload/privacy_url pattern",
  },
  "visitor.start": {
    first_message_is_a_file: "/type const",
    token_missing: "/verification required token",
  },
  "visitor.submissions": {
    text_4097_characters: "/text/body maxLength 4096",
    empty_text: "/text/body minLength 1",
    caption_1025_characters: "/image/caption maxLength 1024",
    missing_client_message_id: " required client_message_id",
    button_reply_without_prompt: " required reply_to",
    unknown_type: "/type enum",
    latitude_out_of_range: "/location/latitude maximum 90",
  },
  "visitor.uploads": {
    ready_without_media_id: "/payload required media_id",
    media_id_before_ready: "/payload not",
    rejected_without_reason: "/payload required reason",
  },
};

const describeError = ({ instancePath, keyword, params }: ErrorObject) => {
  const detail = (params.missingProperty ?? params.limit ?? (keyword === "type" ? params.type : undefined)) as unknown;
  return `${instancePath} ${keyword}${detail === undefined ? "" : ` ${String(detail)}`}`;
};

const name = (fixture: Fixture) => fixture.path.replace(/^.*\//, "").replace(/\.json$/, "");
const plain = manifest.fixtures.filter((fixture) => fixture.valid);
const refusedBySchema = manifest.fixtures.filter((fixture) => !fixture.valid && !fixture.rule);
const refusedByRule = manifest.fixtures.filter((fixture) => !fixture.valid && fixture.rule);

describe("pinned contract", () => {
  it("is version 1, and lists every file in the folder", () => {
    expect(manifest.version).toMatch(/^1\./);
    const listed = [...manifest.files, ...manifest.fixtures].map(({ path }) => path);
    const present = readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => `${entry.parentPath}/${entry.name}`.replaceAll("//", "/").slice(folder.pathname.length));
    expect([...listed, "README.md", "manifest.json"].sort()).toEqual(present.sort());
  });

  it.each([...manifest.files, ...manifest.fixtures].map(({ path, sha256 }) => [path, sha256]))(
    "%s is unedited",
    (path, sha256) => expect(createHash("sha256").update(read(path)).digest("hex")).toBe(sha256),
  );

  // An unapplied schema accepts everything, so each one must refuse something too
  it.each([...new Set(manifest.fixtures.map(({ schema }) => schema))])("%s is really applied", (schema) => {
    const check = validator(schema);
    for (const value of [null, 0, "text", {}]) expect(check(value), JSON.stringify(value)).toBe(false);
  });

  it.each(plain.map((fixture) => [fixture.path, fixture] as const))("%s: every case is valid", (_, fixture) => {
    const check = validator(fixture.schema);
    const cases = Object.entries(json<object>(fixture.path));
    expect(cases).toHaveLength(fixture.cases);
    for (const [title, value] of cases) expect(check(value), `${title}: ${ajv.errorsText(check.errors)}`).toBe(true);
  });

  it.each(refusedBySchema.map((fixture) => [fixture.path, fixture] as const))(
    "%s: every case fails for its own reason",
    (_, fixture) => {
      const check = validator(fixture.schema);
      const cases = Object.entries(json<object>(fixture.path));
      expect(cases).toHaveLength(fixture.cases);
      const reasons = REASONS[name(fixture)] ?? {};
      expect(cases.map(([title]) => title)).toEqual(expect.arrayContaining(Object.keys(reasons)));
      const errors: Record<string, string[]> = {};
      for (const [title, value] of cases) {
        expect(check(value), title).toBe(false);
        errors[title] = [...new Set(check.errors!.map(describeError))];
        if (reasons[title]) expect(errors[title], title).toContain(reasons[title]);
      }
      expect(errors).toMatchSnapshot();
    },
  );

  it.each(refusedByRule.map((fixture) => [fixture.path, fixture] as const))(
    "%s: the schema passes and the named rule refuses",
    (_, fixture) => {
      const keeps = RULES[fixture.rule!];
      expect(keeps, `rule ${fixture.rule}`).toBeDefined();
      const check = validator(fixture.schema);
      const cases = Object.entries(json<object>(fixture.path));
      expect(cases).toHaveLength(fixture.cases);
      for (const [title, value] of cases) {
        expect(check(value), title).toBe(true);
        expect(keeps!(value), title).toBe(false);
      }
    },
  );

  it("has valid lists that keep the rule about rows", () => {
    const lists = Object.values(
      json<Record<string, { interactive?: { type: string } }>>("fixtures/visitor/messages.json"),
    ).filter((message) => message.interactive?.type === "list");
    expect(lists.length).toBeGreaterThan(0);
    for (const list of lists) expect(RULES.list_rows_total!(list)).toBe(true);
  });
});

describe("our own sample answers", () => {
  it.each(wireFixtureNames)("%s keeps to the contract", (key) => {
    const check = validator("schemas.json#/$defs/VisitorSettingsResponse");
    expect(check(answerSettings(key)), ajv.errorsText(check.errors)).toBe(true);
  });

  it("an unknown key gets the contract's refusal", () => {
    const check = validator("schemas.json#/$defs/VisitorError");
    expect(check(answerSettings("disabled")), ajv.errorsText(check.errors)).toBe(true);
  });
});
