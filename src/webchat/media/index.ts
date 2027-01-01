/**
 * Files and voice notes of the conversation, without a screen. `createMedia` builds on the conversation engine and ends
 * with each conversation: nothing of one ever reaches the next.
 */
import type { Features } from "../contract/features";
import { filesApi } from "../contract/files-api";
import type { Files } from "./files";
import { createFiles, FileCache } from "./files";
import type { Chat, MediaPorts } from "./ports";
import { Requests } from "./requests";
import type { Session } from "./session";
import { Sessions } from "./session";
import type { Uploads } from "./uploads";
import { createUploads, UploadQueue } from "./uploads";
import type { Voice } from "./voice";
import { createVoice } from "./voice";

export type { Files, FileView } from "./files";
export type { Attachment, Refusal } from "./formats";
export { checkFiles, safeFileName } from "./formats";
export type { Chat, MediaPorts } from "./ports";
export { MEDIA_TEXT, uploadProblem, voiceProblem } from "./text";
export type { Upload, Uploads, UploadsState } from "./uploads";
export type { Voice, VoiceRefusal, VoiceState } from "./voice";

export interface Media {
  uploads: Uploads;
  voice: Voice;
  files: Files;
  destroy(): void;
}

export const createMedia = (options: {
  apiBase: string;
  widgetKey: string;
  chat: Chat;
  /** `readFeatures(settings)` */
  features: Features;
  ports: MediaPorts;
}): Media => {
  const { chat, features, ports } = options;
  const api = filesApi({ ...options, fetch: ports.fetch, clock: ports.clock });

  /** What belongs to the conversation of this moment. */
  let current: { session: Session; files: FileCache; queue: UploadQueue } | null = null;
  const sessions = new Sessions(chat, ports.clock, () => follow());
  const now = () => {
    const session = sessions.current;
    if (current?.session !== session) {
      if (current) uploads.lose(current.queue.unsent);
      const requests = session && new Requests(chat, ports, session.secret);
      const { publish: changed, switchOff: off } = uploads;
      current = requests && {
        session,
        files: new FileCache({ session, api, ports, requests }),
        queue: new UploadQueue({ session, api, ports, chat, requests, changed, off }),
      };
    }
    return current;
  };

  const uploads = createUploads({ isEnabled: features.uploads, queue: () => now()?.queue ?? null, chat });
  const files = createFiles(
    () => now()?.files ?? null,
    (key) => {
      const pictures = now()?.queue.pictures;
      const picture = pictures?.get(key);
      pictures?.delete(key);
      return picture;
    },
  );
  const voice = createVoice({
    allowed: () => (features.voice && uploads.refresh() ? sessions.current : null),
    upload: (file) => uploads.addVoice(file),
    ports,
  });
  const follow = () => {
    uploads.refresh();
    // Never leave a microphone running behind the closed notice. Keep the recording as a preview.
    const { isAvailable, connection } = chat.getState();
    if (isAvailable) voice.refresh();
    if (!isAvailable || !connection) voice.settle();
  };
  const leave = () => {
    voice.settle();
    current?.queue.leave();
  };
  const stops = [chat.subscribe(follow), ports.page.onLeave(leave)];
  follow();

  return {
    uploads,
    voice,
    files,
    destroy() {
      for (const stop of stops) stop();
      leave();
      sessions.close();
    },
  };
};
