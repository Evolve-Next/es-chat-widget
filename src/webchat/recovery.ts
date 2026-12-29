import type { DurableEvent, RecoverySnapshot } from "./contract";
/** One ordered stream. Never commit a cursor across a gap, even if the socket advertises a newer ready position. */
export class EventBuffer {
  private frames = new Map<number, DurableEvent>();
  cursor: string | null = null;
  sequence = 0;
  constructor(private readonly apply: (event: DurableEvent) => void) {}
  get hasGap() {
    return this.frames.size > 0 && !this.frames.has(this.sequence + 1);
  }
  reset(snapshot: RecoverySnapshot) {
    this.cursor = snapshot.cursor;
    this.sequence = snapshot.sequence;
    for (const seq of this.frames.keys()) if (seq <= this.sequence) this.frames.delete(seq);
    this.drain();
  }
  clear() {
    this.cursor = null;
    this.sequence = 0;
    this.frames.clear();
  }
  add(event: DurableEvent) {
    if (!Number.isSafeInteger(event.sequence) || event.sequence <= this.sequence || this.frames.has(event.sequence))
      return;
    this.frames.set(event.sequence, event);
    this.drain();
  }
  private drain() {
    if (this.cursor === null) return;
    let event: DurableEvent | undefined;
    while ((event = this.frames.get(this.sequence + 1))) {
      this.apply(event);
      this.frames.delete(event.sequence);
      this.sequence = event.sequence;
      this.cursor = event.cursor;
    }
  }
}
