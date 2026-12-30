/** A state that can be read at any time, and listeners that hear of each new one. */
export class Observable<State> {
  private _listeners = new Set<(state: State) => void>();
  private _state: State;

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
    for (const listener of [...this._listeners]) {
      try {
        listener(state);
      } catch (error) {
        console.error("[Web chat]", error);
      }
    }
  }
}
