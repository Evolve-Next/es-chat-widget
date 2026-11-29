/**
 * npm entry (`easysocial-chat-widget`): mount the widget yourself, e.g. in an app preview.
 *
 * ```ts
 * import { mount, httpConfigSource } from "easysocial-chat-widget";
 * import "easysocial-chat-widget/style.css";
 *
 * const config = await httpConfigSource("https://api.easysocial.in").load(token);
 * const widget = mount(document.body, config);
 * ```
 */
export type { ConfigSource, WidgetConfig, WidgetOrientation } from "./core/config";
export { fixtureConfigSource, httpConfigSource, WidgetConfigError } from "./core/config";
export type { MountOptions, NudgeOptions, WidgetHandle } from "./core/mount";
export { LAUNCH_DELAY_MS, mount } from "./core/mount";

/** Package version, also printed in every built file's banner. */
export const version: string = __ES_CHAT_VERSION__;
