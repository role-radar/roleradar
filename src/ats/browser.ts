import { existsSync } from "node:fs";

/**
 * Headless Chromium for careers pages that refuse plain HTTP clients (bot checks such as AWS WAF on
 * careers.ibm.com answer 202 with an empty body). Slow (several seconds a page) and memory-hungry, so it is
 * used only where a profile or adapter asks for it, and in practice only for posting details of title matches.
 *
 * Browser: Playwright's Chromium in /opt/roleradar-browsers on the VPS (deploy/install.sh installs it), or a
 * local Google Chrome on the laptop. playwright-core is imported lazily so other boards never load it.
 */
const VPS_BROWSERS = "/opt/roleradar-browsers";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";

/** Rendered HTML of `url`; `waitFor` is a text that appears once the content has loaded. */
export async function renderHtml(url: string, opts: { waitFor?: string; timeoutMs?: number } = {}): Promise<string> {
  if (!process.env.PLAYWRIGHT_BROWSERS_PATH && existsSync(VPS_BROWSERS)) process.env.PLAYWRIGHT_BROWSERS_PATH = VPS_BROWSERS;
  const { chromium } = await import("playwright-core");
  const timeout = opts.timeoutMs ?? 60_000;
  const browser = process.env.PLAYWRIGHT_BROWSERS_PATH
    ? await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] })
    : await chromium.launch({ headless: true, channel: "chrome" });
  try {
    const page = await browser.newPage({ userAgent: UA, locale: "en-US" });
    await page.goto(url, { waitUntil: "domcontentloaded", timeout });
    if (opts.waitFor) await page.waitForSelector(`text=${opts.waitFor}`, { timeout: timeout / 2 }).catch(() => {});
    else await page.waitForTimeout(3000);
    return await page.content();
  } finally {
    await browser.close();
  }
}
