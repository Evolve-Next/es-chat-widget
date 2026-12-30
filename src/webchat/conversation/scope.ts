import type { Clock } from "./ports";

/**
 * A stretch of time, such as "while this conversation is open". What waits inside it never comes back once it is over,
 * so code after an `await` needs no check of its own that it still matters.
 */
export class Scope {
  #cancels = new Set<() => void>();
  #active = true;
  #clock: Clock;
  #stillHolds: () => boolean;

  /** @param stillHolds asked before anything continues: a chance to notice what another tab did in the meantime */
  constructor(clock: Clock, stillHolds: () => boolean = () => true) {
    this.#clock = clock;
    this.#stillHolds = stillHolds;
  }

  get active(): boolean {
    return this.#active;
  }

  /** @returns a function that cancels the call */
  after(ms: number, run: () => void): () => void {
    if (!this.#active) return () => {};
    const cancel = this.#clock.after(ms, () => {
      this.#cancels.delete(cancel);
      if (this.holds()) run();
    });
    this.#cancels.add(cancel);
    return () => {
      this.#cancels.delete(cancel);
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
    this.#cancels.add(run);
    return () => this.#cancels.delete(run);
  }

  close(): void {
    this.#active = false;
    for (const cancel of [...this.#cancels]) cancel();
    this.#cancels.clear();
  }

  /** False once the scope is over, also when another tab ended it just now. */
  holds(): boolean {
    return this.#active && this.#stillHolds() && this.#active;
  }
}
