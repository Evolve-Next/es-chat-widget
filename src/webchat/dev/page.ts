/** Script of /webchat.html (dev server only): Web chat from source or built, against sample settings. */
import { wireFixtureNames, wireFixtures } from "../contract/fixtures";
import { fixtureSettingsSource } from "../loader/settings-source";
import { startWebChat } from "../loader/start";

const query = new URLSearchParams(location.search);
const settings = query.get("settings") ?? "default";
const has = (name: string) => query.get(name) === "1";

const embed = (src: string, data: Record<string, string> = {}) => {
  const script = document.createElement("script");
  script.src = src;
  Object.assign(script.dataset, { api: location.origin }, data);
  document.body.append(script);
};

if (has("rtl")) document.documentElement.dir = "rtl";
if (has("dark")) {
  document.body.style.background = "#16181a";
  document.body.style.color = "#f3f4f6";
}
if (has("whatsapp")) embed("/dist/es.chat.min.js?t=default", { nudge: "3", nudgeText: "Hey there! Need assistance?" });
if (has("built")) embed("/dist-webchat/webchat/v1/chat.js", { widgetKey: settings });
else {
  void startWebChat({
    widgetKey: settings,
    apiBase: location.origin,
    source: fixtureSettingsSource(wireFixtures),
    loadApp: () => import("../app"),
  });
}

const toggle = (name: string, value: string | null) => {
  const next = new URLSearchParams(query);
  if (value === null) next.delete(name);
  else next.set(name, value);
  return `?${next}`;
};
const links = (target: string, entries: [label: string, href: string, current: boolean][]) => {
  document.getElementById(target)!.append(
    ...entries.flatMap(([label, href, current]) => {
      const link = document.createElement("a");
      link.href = href;
      link.textContent = label;
      if (current) link.setAttribute("aria-current", "true");
      return [link, " "];
    }),
  );
};
links(
  "settings",
  // No sample has the last name: that key is refused, as for a business that has Web chat off
  [...wireFixtureNames, "disabled"].map((name) => [name, toggle("settings", name), name === settings]),
);
links(
  "options",
  Object.entries({
    built: "built files",
    dark: "dark page",
    person: "person's name",
    rtl: "right to left",
    whatsapp: "WhatsApp widget beside it",
  }).map(([name, label]) => [label, toggle(name, has(name) ? null : "1"), has(name)]),
);
