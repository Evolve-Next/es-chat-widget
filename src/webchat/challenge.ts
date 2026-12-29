interface Turnstile {
  render(
    target: HTMLElement,
    options: {
      sitekey: string;
      size: "invisible";
      execution: "execute";
      callback: (token: string) => void;
      "error-callback": () => void;
      "expired-callback": () => void;
    },
  ): string;
  execute(id: string): void;
  remove(id: string): void;
}
type ChallengeWindow = Window & { turnstile?: Turnstile };
let loader: Promise<void> | undefined;
export async function verifyVisitor(win: ChallengeWindow, target: HTMLElement, siteKey: string): Promise<string> {
  if (!win.turnstile) {
    loader ??= new Promise<void>((resolve, reject) => {
      const script = win.document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.defer = true;
      const timeout = win.setTimeout(() => reject(new Error("Verification unavailable")), 10000);
      script.onload = () => {
        win.clearTimeout(timeout);
        resolve();
      };
      script.onerror = () => {
        win.clearTimeout(timeout);
        reject(new Error("Verification unavailable"));
      };
      win.document.head.append(script);
    }).catch((error) => {
      loader = undefined;
      throw error;
    });
    await loader;
  }
  const service = win.turnstile;
  if (!service) throw new Error("Verification unavailable");
  return new Promise((resolve, reject) => {
    let id: string | undefined,
      done = false;
    const finish = (token?: string) => {
      if (done) return;
      done = true;
      win.clearTimeout(timer);
      if (id) service.remove(id);
      if (token) resolve(token);
      else reject(new Error("Verification failed"));
    };
    const timer = win.setTimeout(() => finish(), 30000);
    try {
      id = service.render(target, {
        sitekey: siteKey,
        size: "invisible",
        execution: "execute",
        callback: finish,
        "error-callback": () => finish(),
        "expired-callback": () => finish(),
      });
      service.execute(id);
    } catch {
      finish();
    }
  });
}
