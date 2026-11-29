import type { ConfigSource, WidgetConfig } from "../core/config";
import { fixtureConfigSource, httpConfigSource } from "../core/config";
import { ensureStylesheet } from "../core/embed";
import type { WidgetHandle } from "../core/mount";
import { mount } from "../core/mount";
import type { FixtureName } from "./fixtures";
import { fixtureNames, fixtures } from "./fixtures";

import "../styles/es.chat.scss";
import "./playground.scss";

const API_BASES = {
  staging: "https://stg-api.e-so.in",
  production: "https://api.easysocial.in",
} as const;

interface State {
  source: "fixture" | "live";
  fixture: FixtureName;
  token: string;
  api: keyof typeof API_BASES | "custom";
  customApi: string;
  nudge: boolean;
  nudgeSeconds: number;
  startOpen: boolean;
  overrides: Omit<Partial<WidgetConfig>, "colors"> & { colors?: Partial<WidgetConfig["colors"]> };
}

const STORAGE_KEY = "es-chat-playground";
const defaults: State = {
  source: "fixture",
  fixture: "default",
  token: "",
  api: "staging",
  customApi: "",
  nudge: false,
  nudgeSeconds: 3,
  startOpen: true,
  overrides: {},
};

const loadState = (): State => {
  try {
    return { ...defaults, ...(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Partial<State>) };
  } catch {
    return { ...defaults };
  }
};

const saveState = (state: State) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage may be unavailable (private mode); the playground still works without it.
  }
};

let state = loadState();
let handle: WidgetHandle | null = null;
let generation = 0;

const form = document.querySelector<HTMLFormElement>("#controls")!;
const snippetEl = document.querySelector<HTMLPreElement>("#snippet")!;
const configEl = document.querySelector<HTMLPreElement>("#config")!;
const statusEl = document.querySelector<HTMLParagraphElement>("#status")!;

const apiBase = () => (state.api === "custom" ? state.customApi : API_BASES[state.api]);

const currentSource = (): { source: ConfigSource; token: string } =>
  state.source === "fixture"
    ? { source: fixtureConfigSource(fixtures, 150), token: state.fixture }
    : { source: httpConfigSource(apiBase()), token: state.token.trim() };

const applyOverrides = (config: WidgetConfig): WidgetConfig => {
  const { colors, ...rest } = state.overrides;
  const defined = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== "" && value !== undefined));
  const definedColors = Object.fromEntries(Object.entries(colors ?? {}).filter(([, value]) => value));
  return { ...config, ...defined, colors: { ...config.colors, ...definedColors } };
};

/** Loads config through the selected adapter and remounts the widget. */
const remount = async () => {
  const run = ++generation;
  handle?.destroy();
  handle = null;
  const { source, token } = currentSource();
  snippetEl.textContent = `<script src="https://cdn.easysocial.in/es.chat.min.js?t=${token || "WIDGET_TOKEN"}"></script>`;
  if (!token) {
    statusEl.textContent = "Enter a widget token.";
    configEl.textContent = "";
    return;
  }
  statusEl.textContent = "Loading…";
  try {
    const config = applyOverrides(await source.load(token));
    if (run !== generation) return;
    configEl.textContent = JSON.stringify(config, null, 2);
    handle = mount(document.body, config, {
      open: state.startOpen,
      nudge: state.nudge ? { delayMs: state.nudgeSeconds * 1000 } : false,
    });
    statusEl.textContent = `Mounted ${state.source === "fixture" ? `fixture "${token}"` : `live token on ${apiBase()}`}.`;
  } catch (error) {
    if (run !== generation) return;
    configEl.textContent = "";
    statusEl.textContent = `Load failed: ${error instanceof Error ? error.message : String(error)}`;
  }
};

const esc = (value: string | number | null) =>
  String(value ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);

const field = (label: string, control: string, hint = "") =>
  `<label class="pg-field"><span>${label}</span>${control}${hint ? `<small>${hint}</small>` : ""}</label>`;

const render = () => {
  const o = state.overrides;
  const c: Partial<WidgetConfig["colors"]> = o.colors ?? {};
  const live = state.source === "live";
  form.innerHTML = `
    <fieldset>
      <legend>Config source</legend>
      ${field(
        "Source",
        `<select name="source">
          <option value="fixture" ${!live ? "selected" : ""}>Fixture (offline)</option>
          <option value="live" ${live ? "selected" : ""}>Live token (API)</option>
        </select>`,
      )}
      ${
        live
          ? field(
              "Widget token",
              `<input name="token" value="${esc(state.token)}" placeholder="uuid from the app's embed code" />`,
            ) +
            field(
              "API",
              `<select name="api">${(["staging", "production", "custom"] as const)
                .map((k) => `<option value="${esc(k)}" ${state.api === k ? "selected" : ""}>${k}</option>`)
                .join("")}</select>`,
              "Read-only GET; nothing is saved to the business.",
            ) +
            (state.api === "custom"
              ? field("Custom API origin", `<input name="customApi" value="${esc(state.customApi)}" />`)
              : "")
          : field(
              "Fixture",
              `<select name="fixture">${fixtureNames
                .map((n) => `<option ${state.fixture === n ? "selected" : ""}>${n}</option>`)
                .join("")}</select>`,
            )
      }
    </fieldset>
    <fieldset>
      <legend>Overrides <button type="button" data-action="reset">reset</button></legend>
      ${field("Business name", `<input name="o.businessName" value="${esc(o.businessName ?? "")}" />`)}
      ${field("Status", `<input name="o.businessStatus" value="${esc(o.businessStatus ?? "")}" placeholder="online / offline / custom" />`)}
      ${field("Button label", `<input name="o.buttonLabel" maxlength="18" value="${esc(o.buttonLabel ?? "")}" />`)}
      ${field("Welcome message", `<textarea name="o.welcomeMessage" rows="3">${esc(o.welcomeMessage ?? "")}</textarea>`)}
      ${field("Brand name", `<input name="o.brandName" value="${esc(o.brandName ?? "")}" />`)}
      ${field("Logo URL", `<input name="o.businessLogo" value="${esc(o.businessLogo ?? "")}" />`)}
      ${field(
        "Orientation",
        `<select name="o.orientation">
          <option value="">(config)</option>
          <option ${o.orientation === "left" ? "selected" : ""}>left</option>
          <option ${o.orientation === "right" ? "selected" : ""}>right</option>
        </select>`,
      )}
      <div class="pg-colors">
        ${(["primary", "secondary", "foreGround", "status"] as const)
          .map(
            (k) =>
              `<label><input type="checkbox" name="use.${k}" ${c[k] ? "checked" : ""} /> ${k}
               <input type="color" name="c.${k}" value="${esc(c[k] ?? "#266256")}" /></label>`,
          )
          .join("")}
      </div>
    </fieldset>
    <fieldset>
      <legend>Behaviour</legend>
      <label class="pg-check"><input type="checkbox" name="startOpen" ${state.startOpen ? "checked" : ""} /> Start open</label>
      <label class="pg-check"><input type="checkbox" name="nudge" ${state.nudge ? "checked" : ""} /> Nudge bubble after
        <input type="number" name="nudgeSeconds" min="0" max="60" value="${esc(state.nudgeSeconds)}" /> s</label>
      <div class="pg-actions">
        <button type="button" data-action="open">Open</button>
        <button type="button" data-action="close">Close</button>
        <button type="button" data-action="remount">Remount</button>
      </div>
    </fieldset>`;
};

const readForm = () => {
  const data = new FormData(form);
  const get = (name: string) => (data.get(name) as string | null) ?? "";
  const overrides: State["overrides"] = { colors: {} };
  for (const key of [
    "businessName",
    "businessStatus",
    "buttonLabel",
    "welcomeMessage",
    "brandName",
    "businessLogo",
  ] as const) {
    const value = get(`o.${key}`);
    if (value) overrides[key] = value;
  }
  const orientation = get("o.orientation");
  if (orientation === "left" || orientation === "right") overrides.orientation = orientation;
  for (const key of ["primary", "secondary", "foreGround", "status"] as const) {
    if (data.get(`use.${key}`)) overrides.colors![key] = get(`c.${key}`);
  }
  state = {
    ...state,
    source: get("source") === "live" ? "live" : "fixture",
    fixture: (get("fixture") as FixtureName) || state.fixture,
    token: form.querySelector('[name="token"]') ? get("token") : state.token,
    api: (get("api") as State["api"]) || state.api,
    customApi: form.querySelector('[name="customApi"]') ? get("customApi") : state.customApi,
    nudge: data.has("nudge"),
    nudgeSeconds: Number(get("nudgeSeconds")) || 0,
    startOpen: data.has("startOpen"),
    overrides,
  };
  saveState(state);
};

form.addEventListener("change", (event) => {
  readForm();
  const name = (event.target as HTMLInputElement).name;
  if (name === "source" || name === "api") render();
  void remount();
});

form.addEventListener("click", (event) => {
  const action = (event.target as HTMLElement).dataset.action;
  if (action === "open") handle?.open();
  if (action === "close") handle?.close();
  if (action === "remount") void remount();
  if (action === "reset") {
    state = { ...state, overrides: {} };
    saveState(state);
    render();
    void remount();
  }
});

ensureStylesheet("https://fonts.googleapis.com/css?family=Roboto:400,500,600").catch(() => {});
render();
void remount();
