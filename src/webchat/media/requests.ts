import type { Failure } from "../contract/visitor";
import type { Answer } from "../contract/visitor-api";
import { backoff, MAX_RETRIES } from "../conversation/backoff";
import type { Scope } from "../conversation/scope";
import type { Chat, MediaPorts } from "./ports";

/** A limit that lasts longer than this is a failure, with the time when to try again. */
const LONGEST_PAUSE_MS = 2 * 60_000;

/** The longest that a grant can live. Nobody waits longer for a place, however often the API asks to. */
const LONGEST_WAIT_MS = 10 * 60_000;

/** Patience with the network, the same for every request about the files of one conversation. */
export class Requests {
  private _chat: Chat;
  private _ports: MediaPorts;
  private _secret: string;

  constructor(chat: Chat, ports: MediaPorts, secret: string) {
    this._chat = chat;
    this._ports = ports;
    this._secret = secret;
  }

  /**
   * Repeats a request that nobody answered, or that came too early. A wait that the API asked for is no failed attempt:
   * another tab may hold the places.
   *
   * @param onWait hears of each refusal that is waited for, and for how long
   */
  async repeat<T>(
    scope: Scope,
    request: () => Promise<Answer<T>>,
    { times = MAX_RETRIES, onWait }: { times?: number; onWait?: (failure: Failure, ms: number) => void } = {},
  ): Promise<Answer<T>> {
    for (let failures = 0, waited = 0; ;) {
      await this.online(scope);
      const answer = await scope.settle(request());
      if (answer.ok) return answer;
      this._chat.reportFailure(answer, this._secret);
      if (answer.verdict !== "transient" || answer.retryAfterMs > LONGEST_PAUSE_MS) return answer;
      if (answer.retryAfterMs) waited += answer.retryAfterMs;
      else failures++;
      if (failures > times || waited > LONGEST_WAIT_MS) return answer;
      const wait = this.waitAfter(Math.max(failures, 1), answer);
      onWait?.(answer, wait);
      await scope.sleep(wait);
    }
  }

  waitAfter(failures: number, failure?: Failure): number {
    return Math.max(backoff(failures, this._ports.random), failure?.retryAfterMs ?? 0);
  }

  async online(scope: Scope): Promise<void> {
    if (this._chat.getState().isOnline) return;
    await new Promise<void>((resolve) => {
      const stop = this._chat.subscribe(({ isOnline }) => {
        if (!isOnline) return;
        stop();
        if (scope.holds()) resolve();
      });
      scope.onClose(stop);
    });
  }
}
