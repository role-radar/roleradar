import type { Store } from "./types.js";
import { FileStore } from "./file.js";
import { SupabaseStore } from "./supabase.js";

export type { Store, MatchRow } from "./types.js";
export { FileStore, SupabaseStore };

export function makeStore(): Store {
  const kind = process.env.STORE ?? "file";
  if (kind === "supabase") return new SupabaseStore();
  if (kind === "file") return new FileStore();
  throw new Error(`Unknown STORE=${kind}`);
}
