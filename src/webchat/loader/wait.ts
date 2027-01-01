export const sleep = (ms: number) => new Promise<unknown>((resolve) => setTimeout(resolve, ms));

/** The next event of this type. */
export const once = (target: EventTarget, type: string) =>
  new Promise<unknown>((resolve) => target.addEventListener(type, resolve, { once: true }));
