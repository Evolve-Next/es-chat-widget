import type { FilesApi, Grant, UploadRequest } from "../contract/files-api";
import type { Failure } from "../contract/visitor";
import type { Answer } from "../contract/visitor-api";

type Repeat = <T>(request: () => Promise<Answer<T>>) => Promise<Answer<T>>;

/**
 * The space that the API keeps for one file, under one client upload ID. Asking again never reserves twice, and
 * `release` gives back what may have been reserved, also when no answer ever came.
 */
export class Reservation {
  grant: Grant | null = null;
  /** Milliseconds since 1970. Counted from the first request, as a repeated one gets the first answer again. */
  expiresAt = Infinity;
  /** The storage has the file. */
  isStored = false;
  /** The API has taken the file over, so it no longer counts as an upload. */
  isTaken = false;

  private _api: FilesApi;
  private _secret: string;
  private _request: UploadRequest;
  private _now: () => number;
  private _askedAt: number | null = null;
  /** A request got no answer, so the API may have reserved without our knowledge. A later refusal does not undo that. */
  private _isUnsure = false;
  private _asking: Promise<Answer<Grant>> | null = null;
  private _released: Promise<void> | null = null;

  constructor(api: FilesApi, secret: string, request: UploadRequest, now: () => number) {
    this._api = api;
    this._secret = secret;
    this._request = request;
    this._now = now;
  }

  ask(): Promise<Answer<Grant>> {
    if (this.grant) return Promise.resolve({ ok: true, value: this.grant });
    this._askedAt ??= this._now();
    const askedAt = this._askedAt;
    this._asking = this._api.reserve(this._secret, this._request).then((answer) => {
      if (answer.ok) {
        this.grant = answer.value;
        this.expiresAt = askedAt + answer.value.lifetimeMs;
      } else if (answer.code === "UPLOAD_RATE_LIMITED") {
        // What is reserved already is answered before any limit
        this._isUnsure = false;
      } else if (answer.verdict === "transient") {
        this._isUnsure = true;
      }
      return answer;
    });
    return this._asking;
  }

  /** @param repeat how to repeat a request that nobody answered */
  release(repeat: Repeat): Promise<void> {
    return (this._released ??= this._release(repeat));
  }

  /**
   * As `release`, for a page that goes away: the first request goes out at once and outlives the page. If the page lives
   * on after all, an answer that got lost is made up for.
   */
  abandon(repeat: Repeat): Promise<void> {
    const cancel = ({ uploadId }: Grant) => this._api.cancel(this._secret, uploadId, true);
    const cancelled = this.grant
      ? cancel(this.grant)
      : this._asking?.then((answer) => (answer.ok ? cancel(answer.value) : answer));
    return (this._released = Promise.resolve(cancelled).then((answer) =>
      answer && !answer.ok ? this._release(repeat) : undefined,
    ));
  }

  private async _release(repeat: Repeat): Promise<void> {
    if (!this._asking) return;
    let answer: Answer<Grant> | Failure = await this._asking;
    // The same request tells
    if (!answer.ok && this._isUnsure) answer = await repeat(() => this.ask());
    if (!answer.ok) return;
    const { uploadId } = answer.value;
    await repeat(() => this._api.cancel(this._secret, uploadId));
  }
}
