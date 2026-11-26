import { request } from "node:https";

export class HttpError extends Error {
  constructor(
    public status: number,
    public url: string,
  ) {
    super(`HTTP ${status} for ${url}`);
  }
}

const UA = "roleradar/0.1 (+https://roleradar.work; personal job-search tool, polite polling)";

export async function fetchJson<T>(url: string, timeoutMs = 90_000): Promise<T> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { accept: "application/json", "user-agent": UA }, signal: ctrl.signal });
    if (!res.ok) throw new HttpError(res.status, url);
    return (await res.json()) as T;
  } finally {
    clearTimeout(t);
  }
}

/** Plain GET of a page (HTML careers sites without an API). */
const BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";

/** `browser`: send a browser User-Agent; some careers sites (Avature) do not answer an honest bot UA. */
export async function fetchText(url: string, opts: { timeoutMs?: number; browser?: boolean } = {}): Promise<string> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 90_000);
  try {
    const headers = { accept: "text/html", "accept-language": "en-US,en;q=0.9", "user-agent": opts.browser ? BROWSER_UA : UA };
    const res = await fetch(url, { headers, signal: ctrl.signal });
    if (!res.ok) throw new HttpError(res.status, url);
    return await res.text();
  } finally {
    clearTimeout(t);
  }
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** One HTTPS request through node:https. Workday answers 429 to undici's fetch on *.myworkdayjobs.com but not to this. */
function httpsJson(url: string, method: "GET" | "POST", body: string | undefined, timeoutMs: number): Promise<{ status: number; retryAfter: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method,
        headers: {
          accept: "application/json",
          "user-agent": UA,
          ...(body !== undefined ? { "content-type": "application/json", "content-length": Buffer.byteLength(body) } : {}),
        },
        timeout: timeoutMs,
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (text += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, retryAfter: Number(res.headers["retry-after"]) || 0, text }));
      },
    );
    req.on("timeout", () => req.destroy(new Error(`timeout after ${timeoutMs} ms for ${url}`)));
    req.on("error", reject);
    req.end(body);
  });
}

/** JSON request with a body and polite retries on 429 / 5xx (Workday rate-limits bursts). */
export async function requestJson<T>(
  url: string,
  opts: { method?: "GET" | "POST"; body?: unknown; timeoutMs?: number; retries?: number } = {},
): Promise<T> {
  const retries = opts.retries ?? 3;
  const body = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
  for (let attempt = 0; ; attempt++) {
    const r = await httpsJson(url, opts.method ?? "GET", body, opts.timeoutMs ?? 90_000);
    if ((r.status === 429 || r.status >= 500) && attempt < retries) {
      await sleep(Math.min(r.retryAfter * 1000 || 3000 * 2 ** attempt, 60_000));
      continue;
    }
    if (r.status < 200 || r.status >= 300) throw new HttpError(r.status, url);
    return JSON.parse(r.text) as T;
  }
}
