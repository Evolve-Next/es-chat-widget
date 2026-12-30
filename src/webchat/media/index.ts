/**
 * Files of the conversation, without a screen: `createMedia` gives the uploads of the Visitor. It builds on the
 * conversation engine and ends with each conversation: nothing of one ever reaches the next.
 */
import type { Features } from "../contract/features";
import { filesApi } from "../contract/files-api";
import { Scope } from "../conversation/scope";
import type { Chat, MediaPorts } from "./ports";
import { Sessions } from "./session";
import type { Uploads } from "./uploads";
import { createUploads, UploadQueue } from "./uploads";

export type { Chat, MediaPorts } from "./ports";
export type { Upload, Uploads, UploadsState } from "./uploads";

export interface Media {
  uploads: Uploads;
  destroy(): void;
}

export const createMedia = (options: {
  apiBase: string;
  widgetKey: string;
  chat: Chat;
  features: Features;
  ports: MediaPorts;
}): Media => {
  const { chat, features, ports } = options;
  const api = filesApi({ ...options, fetch: ports.fetch, clock: ports.clock });
  const newScope = ({ scope }: { scope: Scope }) => new Scope(ports.clock, () => scope.holds());
  const changed = () => uploads?.refresh();
  let uploads: ReturnType<typeof createUploads> | null = null;
  const sessions = new Sessions(chat, ports.clock, changed);
  uploads = createUploads({
    isEnabled: features.uploads,
    session: () => sessions.current,
    newQueue: (session, onChange) => new UploadQueue({ session, api, ports, chat, changed: onChange, newScope }),
    chat,
  });
  const unsubscribe = chat.subscribe(changed);
  changed();
  return {
    uploads,
    destroy() {
      unsubscribe();
      sessions.close();
    },
  };
};
