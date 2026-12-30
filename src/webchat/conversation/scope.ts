import type { Clock } from "./ports";

/**
 * A stretch of time, such as "while this conversation is open". What waits inside it never comes back once it is over,
 * so code after an `await` needs no check of its own that it still matters.
 */
export class Scope {
  private _cancels = new Set<() => void>();
  private _active = true;
  private _clock: Clock;
  private _stillHolds: () => boolean;

  /** @param stillHolds asked before anything continues: a chance to notice what another tab did in the meantime */
  constructor(clock: Clock, stillHolds: () => boolean = () => true) {
    this._clock = clock;
    this._stillHolds = stillHolds;
  }

  get active(): boolean {
    return this._active;
  }

  /** @returns a function that cancels the call */
  after(ms: number, run: () => void): () => void {
    if (!this._active) return () => {};
    const cancel = this._clock.after(ms, () => {
      this._cancels.delete(cancel);
      if (this.holds()) run();
    });
    this._cancels.add(cancel);
    return () => {
      this._cancels.delete(cancel);
      cancel();
    };
  }

  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => this.after(ms, resolve));
  }

  /** The outcome of `work`, or nothing ever if the scope is over by then. */
  settle<T>(work: Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      work.then(
        (value) => this.holds() && resolve(value),
        (error: unknown) => this.holds() && reject(error),
      );
    });
  }

  /** @returns a function that takes `run` off the list again */
  onClose(run: () => void): () => void {
    this._cancels.add(run);
    return () => this._cancels.delete(run);
  }

  close(): void {
    this._active = false;
    for (const cancel of [...this._cancels]) cancel();
    this._cancels.clear();
  }

  /** False once the scope is over, also when another tab ended it just now. */
  holds(): boolean {
    return this._active && this._stillHolds() && this._active;
  }
}
