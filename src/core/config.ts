/** Which side of the viewport the widget sits on. */
export type WidgetOrientation = "left" | "right";

/**
 * Display data for one widget, exactly as `GET /v1/whatsapp-widget/data?token=` returns it in `payload`.
 *
 * Produced by the API's WaWidgetIntegrationService.generateData. Fields are strings the business typed in the
 * EasySocial app, so the widget renders them as text, never as HTML.
 */
export interface WidgetConfig {
  /** "EASYSOCIAL.IO" or the white-label partner's brand name. */
  brandName: string;
  businessId: number;
  /** Absolute URL of the business logo; may be empty or broken. */
  businessLogo: string | null;
  businessName: string;
  /** "online", "offline" or a custom status line. */
  businessStatus: string;
  buttonLabel: string;
  preTypedMessage: string;
  /** wa.me click-to-chat URL with the pre-typed message. */
  buttonLink: string;
  colors: {
    /** Header text and dismiss icon colour; footer CTA icon colour. */
    primary: string;
    /** Launcher icon colour and CTA background. */
    secondary: string;
    /** Header background. */
    foreGround: string;
    /** Status dot colour (green online, orange offline). */
    status: string;
  };
  /** Greeting shown in the chat bubble; `\n` becomes a line break. */
  welcomeMessage: string;
  orientation: WidgetOrientation | null;
}

/** Error raised when widget config cannot be loaded for a token. */
export class WidgetConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WidgetConfigError";
  }
}

/**
 * The seam between the widget and wherever its config comes from.
 *
 * Adapters: {@link httpConfigSource} (CDN embed, dev against a real API) and {@link fixtureConfigSource}
 * (dev server, Storybook, tests).
 */
export interface ConfigSource {
  /** Resolves the display config for a widget token, or rejects with {@link WidgetConfigError}. */
  load(token: string): Promise<WidgetConfig>;
}

interface ApiEnvelope {
  success?: boolean;
  message?: string;
  payload?: WidgetConfig;
}

/**
 * Loads config from the EasySocial API.
 *
 * @param apiBase - API origin without the `/api` path, e.g. `https://api.easysocial.in`
 * @param fetchImpl - Injected for tests; defaults to the global `fetch`
 */
export const httpConfigSource = (apiBase: string, fetchImpl: typeof fetch = fetch): ConfigSource => ({
  async load(token) {
    const url = `${apiBase.replace(/\/+$/, "")}/api/v1/whatsapp-widget/data?token=${encodeURIComponent(token)}`;
    let response: Response;
    try {
      response = await fetchImpl(url, { method: "GET", credentials: "omit" });
    } catch (error) {
      throw new WidgetConfigError(`Network error loading widget config: ${String(error)}`);
    }
    const body = (await response.json().catch(() => null)) as ApiEnvelope | null;
    if (!response.ok || !body?.success || !body.payload) {
      throw new WidgetConfigError(body?.message ?? `Widget config request failed (${response.status})`);
    }
    return body.payload;
  },
});

/**
 * Serves config from memory. Unknown tokens reject like the API's "Token not valid".
 *
 * @param fixtures - Map of token to config
 * @param latencyMs - Artificial delay so loading states are visible in demos
 */
export const fixtureConfigSource = (fixtures: Record<string, WidgetConfig>, latencyMs = 0): ConfigSource => ({
  async load(token) {
    if (latencyMs > 0) await new Promise((resolve) => setTimeout(resolve, latencyMs));
    const config = fixtures[token];
    if (!config) throw new WidgetConfigError("Token not valid");
    return JSON.parse(JSON.stringify(config)) as WidgetConfig;
  },
});
