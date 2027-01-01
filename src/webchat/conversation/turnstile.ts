import type { Challenge } from "./ports";

const SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const TIMEOUT_MS = 30_000;

/** The part of Cloudflare's script that we use. */
interface Turnstile {
  render(
    container: HTMLElement,
    options: {
      sitekey: string;
      callback: (token: string) => void;
      "error-callback": () => boolean;
      "timeout-callback": () => void;
      "unsupported-callback": () => void;
      retry: "never";
      "refresh-expired": "never";
      "response-field": false;
    },
  ): string | undefined;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

/**
 * Loads a copy for us alone. Cloudflare's script draws nothing on a page that has a `window.turnstile` already, so ours
 * leaves `window` in the task in which it came, before a script of the website can see it. One of the website that comes
 * first stays, and serves us too.
 */
const loadScript = (document: Document, view: Window): Promise<Turnstile> =>
  new Promise((resolve, reject) => {
    const script = document.createElement("script");
    let isTheirs = false;
    // Each script's `load` comes right behind it. Not every one reaches the document, so we look by the clock too: ours
    // is never there then, as it goes in the task in which it came
    const note = (event?: Event) => {
      if (event?.target !== script && view.turnstile) isTheirs = true;
    };
    const timer = setInterval(note, 20);
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = script.onerror = () => {
      const { turnstile } = view;
      if (!isTheirs) delete view.turnstile;
      document.removeEventListener("load", note, true);
      clearInterval(timer);
      script.remove();
      if (turnstile) resolve(turnstile);
      else reject(new Error("Turnstile could not be loaded"));
    };
    document.addEventListener("load", note, true);
    document.head.append(script);
  });

/**
 * Cloudflare Turnstile in invisible mode, which is a property of the site key. Nothing of it is on the page before the
 * API asks for a check, and its element is gone right after.
 */
export const turnstileChallenge = (document: Document): Challenge => {
  const view = document.defaultView!;
  let loading: Promise<Turnstile> | undefined;
  return async (siteKey) => {
    const container = document.createElement("div");
    let isOver = false;
    let remove = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<string>((resolve, reject) => {
        const fail = (reason: string) => () => reject(new Error(reason));
        timer = setTimeout(fail("Turnstile did not answer"), TIMEOUT_MS);
        const render = (turnstile: Turnstile) => {
          // The script can come after the time limit. Then nobody would take away what it draws
          if (isOver) return;
          // Cloudflare looks its element up in the document, so it cannot be in our shadow root
          document.body.append(container);
          const id = turnstile.render(container, {
            sitekey: siteKey,
            callback: resolve,
            "error-callback": () => {
              reject(new Error("Turnstile failed"));
              // Handled: Cloudflare need not throw it into the page's console
              return true;
            },
            "timeout-callback": fail("Turnstile timed out"),
            "unsupported-callback": fail("Turnstile does not support this browser"),
            retry: "never",
            "refresh-expired": "never",
            "response-field": false,
          });
          remove = () => {
            if (id) turnstile.remove(id);
          };
        };
        loading ??= (view.turnstile ? Promise.resolve(view.turnstile) : loadScript(document, view)).catch((error) => {
          loading = undefined;
          throw error;
        });
        loading.then(render).catch(reject);
      });
    } finally {
      isOver = true;
      clearTimeout(timer);
      remove();
      container.remove();
    }
  };
};
