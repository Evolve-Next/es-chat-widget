import type { Failure } from "../contract/visitor";
import type { Answer } from "../contract/visitor-api";
import { backoff, MAX_RETRIES } from "../conversation/backoff";
import type { Scope } from "../conversation/scope";
import type { Chat, MediaPorts } from "./ports";

/** A limit that lasts longer than this is a failure, with the time when to try again. */
const LONGEST_PAUSE_MS = 2 * 60_000;

/** The conversation is over, or Web chat is: the engine has to find out for itself. */
const OVER = new Set(["expired", "revoked", "credential", "hidden", "update"]);

/** Patience with the network, the same for every request about files. */
export class Requests {
  private _chat: Chat;
  private _ports: MediaPorts;

  constructor(chat: Chat, ports: MediaPorts) {
    this._chat = chat;
    this._ports = ports;
  }

  /**
   * Repeats a request that nobody answered, or that came too early.
   *
   * @param onWait hears of each refusal that is waited for, and for how long
   */
  async repeat<T>(
    scope: Scope,
    request: () => Promise<Answer<T>>,
    { times = MAX_RETRIES, onWait }: { times?: number; onWait?: (failure: Failure, ms: number) => void } = {},
  ): Promise<Answer<T>> {
    for (let failures = 0; ;) {
      await this.online(scope);
      const answer = await scope.settle(request());
      if (answer.ok) return answer;
      if (OVER.has(answer.verdict)) this._chat.checkAvailability();
      if (answer.verdict !== "transient" || answer.retryAfterMs > LONGEST_PAUSE_MS || ++failures > times) return answer;
      const wait = this.waitAfter(failures, answer);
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
