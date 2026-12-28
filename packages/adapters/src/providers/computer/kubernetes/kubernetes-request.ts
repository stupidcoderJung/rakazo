const QUANTITY_UNITS = ["", "k", "M", "G", "T", "P", "E"];

/** A Kubernetes storage quantity such as `8Gi`, `1.5Gi`, `500M` or `1e9` in bytes. */
export function quantityBytes(quantity: string): bigint | undefined {
  if (/^\d+(?:\.\d+)?[eE][+-]?\d+$/.test(quantity)) return BigInt(Math.floor(Number(quantity)));
  const [, amount, unit, binary] = /^(\d+(?:\.\d+)?)([kKMGTPE]?)(i?)$/.exec(quantity) ?? [];
  if (amount === undefined || unit === undefined) return undefined;
  const power = QUANTITY_UNITS.indexOf(unit === "K" ? "k" : unit);
  return BigInt(Math.floor(Number(amount) * (binary ? 1024 : 1000) ** power));
}

/** Bound setup as well as transport, including authentication before the HTTP request starts. */
export function abortableRequest<T>(request: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new Error("Kubernetes request aborted"));
    signal.addEventListener("abort", abort, { once: true });
    request.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
  });
}

export async function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(done, ms);
    const abort = () => done(signal.reason ?? new Error("Kubernetes operation aborted"));
    function done(error?: unknown) {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve();
    }
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

export function isApiStatus(error: unknown, code: number): boolean {
  // ApiException carries the HTTP status as `code`.
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

/** The API server's answer to this request, which asking again would only repeat. */
export function isApiRefusal(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  const { code } = error;
  return typeof code === "number" && code >= 400 && code < 500 && code !== 408 && code !== 429;
}
