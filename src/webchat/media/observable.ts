/** A state that can be read at any time, and listeners that hear of each new one. */
export class Observable<State> {
  private _listeners = new Set<(state: State) => void>();
  private _state: State;
  /** Announced one after the other: a listener may set the next state while others have not heard of this one. */
  private _news: State[] = [];

  constructor(state: State) {
    this._state = state;
  }

  getState = (): State => this._state;

  /** @returns a function that ends the subscription */
  subscribe = (listener: (state: State) => void): (() => void) => {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  };

  set(state: State): void {
    this._state = state;
    if (this._news.push(state) > 1) return;
    for (; this._news.length; this._news.shift()) {
      for (const listener of [...this._listeners]) {
        try {
          listener(this._news[0]!);
        } catch (error) {
          console.error("[Web chat]", error);
        }
      }
    }
  }
}
