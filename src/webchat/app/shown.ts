import type { ChatItem } from "../conversation";

/** A message on the screen. */
export interface Shown {
  nodes: Node[];
  /** What a screen reader says when the message arrives. The words on the screen, if there is nothing special to say. */
  heard?: string;
  /** Something else about the message or the chat has changed than its content. */
  update?(item: ChatItem): void;
  /** Nobody looks any more: a video or a sound stops, also one that is still loading. */
  pause?(): void;
  /** The message leaves the screen. */
  close?(): void;
}
