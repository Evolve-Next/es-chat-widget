import type { Conversation } from "../conversation";
import { Observable } from "../media/observable";
import { mapsLink } from "./links";

/** Why there is no location. `locationProblem` has the text. */
export type LocationRefusal = "denied" | "unsupported" | "disabled" | "failed";

export interface SharedLocation {
  latitude: number;
  longitude: number;
}

export type LocationState =
  | { phase: "idle" }
  /** The browser asks the Visitor, or looks for the place. */
  | { phase: "asking" }
  /** For the Visitor to look at. Nothing was sent. */
  | ({ phase: "preview"; mapsUrl: string } & SharedLocation)
  | { phase: "refused"; reason: LocationRefusal };

export interface LocationShare {
  getState(): LocationState;
  subscribe(listener: (state: LocationState) => void): () => void;
  /** Finds out once where the Visitor is. Only from `idle` and `refused`. */
  ask(): void;
  /** Back to `idle`. */
  discard(): void;
  /** The Visitor confirms the preview. @returns the key of the new message, or null: the preview stays */
  send(words?: { name?: string; address?: string }): string | null;
  destroy(): void;
}

/** Longest name and address in the contract, in characters. */
const WORDS = 1000;
const TIMEOUT_MS = 20_000;

const PROBLEMS: Record<LocationRefusal, string> = {
  denied: "Your location is blocked. Allow it for this website in your browser, or type your address.",
  unsupported: "Your browser cannot share a location. You can type your address.",
  disabled: "Sharing a location is not available now. You can type your address.",
  failed: "Your location was not found. Please try again, or type your address.",
};

export const locationProblem = (reason: LocationRefusal): string => PROBLEMS[reason];

const IDLE: LocationState = { phase: "idle" };

/** @param options.geolocation `navigator.geolocation`; missing in some browsers and on pages over http */
export const createLocation = (options: {
  chat: Pick<Conversation, "getState" | "subscribe" | "send" | "secret">;
  /** `readFeatures(settings).location` */
  isEnabled: boolean;
  geolocation: Pick<Geolocation, "getCurrentPosition"> | undefined;
}): LocationShare => {
  const { chat, geolocation } = options;
  const state = new Observable<LocationState>(IDLE);
  /** Rises when an answer that is still to come no longer counts. */
  let asked = 0;
  /** The secret of the conversation that the location is for. */
  let owner: string | null = null;

  const isAllowed = () => {
    const { phase, capabilities } = chat.getState();
    return options.isEnabled && phase === "active" && capabilities.canSend;
  };
  const go = (next: LocationState) => {
    asked++;
    if (state.getState() !== next) state.set(next);
  };

  /** False: another conversation has begun, here or in another tab. It gets nothing of the last one. */
  const isOurs = () => {
    const isSame = owner !== null && chat.secret() === owner;
    if (!isSame) go(IDLE);
    return isSame;
  };
  const unsubscribe = chat.subscribe(() => {
    const { phase } = state.getState();
    if (phase === "asking" || phase === "preview") isOurs();
  });

  return {
    getState: state.getState,
    subscribe: state.subscribe,
    ask() {
      const { phase } = state.getState();
      if (phase === "asking" || phase === "preview") return;
      if (!isAllowed()) return go({ phase: "refused", reason: "disabled" });
      if (!geolocation) return go({ phase: "refused", reason: "unsupported" });
      owner = chat.secret();
      go({ phase: "asking" });
      const mine = asked;
      const answer = (next: LocationState) => {
        if (asked === mine && isOurs()) go(next);
      };
      geolocation.getCurrentPosition(
        ({ coords: { latitude, longitude } }) => {
          const mapsUrl = mapsLink({ latitude, longitude });
          answer(mapsUrl ? { phase: "preview", latitude, longitude, mapsUrl } : { phase: "refused", reason: "failed" });
        },
        // 1: PERMISSION_DENIED
        ({ code }) => answer({ phase: "refused", reason: code === 1 ? "denied" : "failed" }),
        { enableHighAccuracy: true, timeout: TIMEOUT_MS, maximumAge: 0 },
      );
    },
    discard: () => go(IDLE),
    send({ name = "", address = "" } = {}) {
      const place = state.getState();
      const words = { name: name.trim(), address: address.trim() };
      if (place.phase !== "preview" || !isOurs() || !isAllowed()) return null;
      if (Object.values(words).some((text) => [...text].length > WORDS)) return null;
      const { latitude, longitude } = place;
      const key = chat.send({
        type: "location",
        location: {
          latitude,
          longitude,
          ...(words.name ? { name: words.name } : {}),
          ...(words.address ? { address: words.address } : {}),
        },
      });
      if (key) go(IDLE);
      return key;
    },
    destroy() {
      unsubscribe();
      go(IDLE);
    },
  };
};
