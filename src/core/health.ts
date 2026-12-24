import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT } from "../config.js";

/**
 * Health of the last finished poll cycle, for deploy/watchdog.sh: alerts that have not reached Telegram yet and
 * errors that the cycle survived. The journal keeps about a day (volatile), so this is the durable signal.
 */
export interface Health {
  cycleAt: string;
  unsent: number;
  oldestUnsentAt: string | null;
  jobErrors: number;
  boardsFailed: number;
}

export function writeHealth(h: Health): void {
  const file = resolve(ROOT, "data/health.json");
  mkdirSync(resolve(file, ".."), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(h));
  renameSync(tmp, file);
}
