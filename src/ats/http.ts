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
