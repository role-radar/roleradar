import type { Store } from "./types.js";
import { FileStore } from "./file.js";
import { SupabaseStore } from "./supabase.js";
import { SqliteStore } from "./sqlite.js";

export type { Store, MatchRow, LocalStore } from "./types.js";
export { isLocalStore } from "./types.js";
export { FileStore, SupabaseStore, SqliteStore };

export function makeStore(): Store {
  const kind = process.env.STORE ?? "sqlite";
  if (kind === "supabase") return new SupabaseStore();
  if (kind === "sqlite") return new SqliteStore();
  if (kind === "file") return new FileStore();
  throw new Error(`Unknown STORE=${kind}`);
}
