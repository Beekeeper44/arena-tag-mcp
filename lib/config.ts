// All settings come from Vercel env vars. Nothing secret is hard-coded.
import { AsyncLocalStorage } from "node:async_hooks";

// Lets one request read cards from a different question with the same filters as 4131 (Archived tiles).
const cardOverride = new AsyncLocalStorage<number>();
export const withCardId = <T>(id: number, fn: () => Promise<T>): Promise<T> => cardOverride.run(id, fn);

// Archived tile: four questions, one per view (env var overrides). Each should have the same filters as 4131.
export const ARCHIVED_VIEWS = {
  ac_pregraded: { label: "Arena Club pre-graded", env: "ARCHIVED_AC_PREGRADED_CARD_ID", id: 45772 },
  ac_raw: { label: "Arena Club raw", env: "ARCHIVED_AC_RAW_CARD_ID", id: 45773 },
  cust_pregraded: { label: "Customer pre-graded", env: "ARCHIVED_CUSTOMER_PREGRADED_CARD_ID", id: 45775 },
  cust_raw: { label: "Customer raw", env: "ARCHIVED_CUSTOMER_RAW_CARD_ID", id: 45774 },
  // Archived tile (Cards / Watches / Orders): their own questions, set in Vercel until the numbers are known
  arch_cards: { label: "Archived cards", env: "ARCHIVED_CARDS_CARD_ID", id: 0 },
  arch_watches: { label: "Archived watches", env: "ARCHIVED_WATCHES_CARD_ID", id: 0 },
  arch_orders: { label: "Archived orders", env: "ARCHIVED_ORDERS_CARD_ID", id: 45805 },
} as const;
export type ArchivedView = keyof typeof ARCHIVED_VIEWS;
export function archivedCardId(view: unknown): { view: ArchivedView; id: number } {
  const v = String(view ?? "") as ArchivedView;
  const def = ARCHIVED_VIEWS[v];
  if (!def) throw new Error(`Pick an Archived view: ${Object.keys(ARCHIVED_VIEWS).join(", ")}`);
  const id = num(def.env, def.id); // env var overrides the built-in question
  if (!Number.isFinite(id) || id <= 0) throw new Error(`${def.label} isn't connected yet: set ${def.env} in Vercel to its Metabase question number.`);
  return { view: v, id };
}

function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env var ${name}`);
  return v;
}

function num(name: string, fallback: number): number {
  const v = process.env[name];
  const n = v ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

export const config = {
  // Gate for the MCP endpoint itself: connector URL is /api/mcp?key=<MCP_ACCESS_KEY>
  mcpAccessKey: () => req("MCP_ACCESS_KEY"),

  // Metabase (reads) — question 4131 "Warehouse Cards"
  metabaseHost: () => req("METABASE_HOST").replace(/\/+$/, ""),
  metabaseApiKey: () => req("METABASE_API_KEY"),
  metabaseCardId: () => cardOverride.getStore() ?? num("METABASE_CARD_ID", 4131),
  watchCardId: () => num("WATCH_METABASE_CARD_ID", 45046),
  // Admin path that saves a watch's tag, e.g. /items/{id}. Live watch writes stay off until this is set.
  watchTagPath: () => process.env.WATCH_TAG_PATH || "",
  // Field on PATCH /cards/{id} that holds the card's overall grade (Arena Club tile "New overall").
  overallField: () => process.env.ARENA_OVERALL_FIELD || "overall",
  // Admin field for each grade on PATCH /cards/{id} (Arena Club grade editor). ARENA_FIELD_CENTERING etc. override.
  // Rebuild slab + label images after a grade change (like the admin review page). Set false to skip.
  regenerateImages: () => (process.env.ARENA_REGENERATE_IMAGES ?? "true").toLowerCase() !== "false",
  // Save the new label / slab links onto the card after rebuilding (set false if admin already keeps them on its own).
  saveImageLinks: () => (process.env.ARENA_SAVE_IMAGE_LINKS ?? "true").toLowerCase() !== "false",
  gradeField: (g: "overall" | "centering" | "corners" | "edges" | "surface") =>
    g === "overall" ? process.env.ARENA_OVERALL_FIELD || "overall" : process.env[`ARENA_FIELD_${g.toUpperCase()}`] || g,

  // Admin (writes)
  adminApiUrl: () => (process.env.ADMIN_API_URL || "https://admin-api.arenaclub.com").replace(/\/+$/, ""),
  adminOrigin: () => process.env.ADMIN_ORIGIN || "https://admin.arenaclub.com",

  // SuperTokens — the server mints its own short-lived session for this user
  supertokensUri: () => req("SUPERTOKENS_CONNECTION_URI"),
  supertokensApiKey: () => req("SUPERTOKENS_API_KEY"),
  sessionUserId: () => req("ADMIN_SESSION_USER_ID"),
  // Tell admin that MFA is complete on minted sessions (needed for people who have MFA on in admin).
  mfaDone: () => (process.env.ADMIN_SESSION_MFA_DONE ?? "").toLowerCase() === "true",
  // People not linked to their own admin login write through ADMIN_SESSION_USER_ID. Set false to require linking.
  sharedSessionFallback: () => (process.env.SHARED_SESSION_FALLBACK ?? "true").toLowerCase() !== "false",
  // admin sessions live in the "arena-admin" tenant; admin refuses sessions from any other tenant (403 "invalid claim … arena-admin-tenant")
  sessionTenantId: () => process.env.ADMIN_SESSION_TENANT_ID || "arena-admin",
  // Optional JSON merged into the minted access-token payload (only if admin rejects plain sessions)
  sessionExtraPayload: (): Record<string, unknown> | undefined => {
    const raw = process.env.ADMIN_SESSION_EXTRA_PAYLOAD;
    if (!raw) return undefined;
    return JSON.parse(raw);
  },

  // Neon — run registry + audit log
  databaseUrl: () => req("DATABASE_URL"),

  // Safety
  dryRun: () => (process.env.DRY_RUN ?? "true").toLowerCase() !== "false",
  maxItemsPerRun: () => num("MAX_ITEMS_PER_RUN", 1000), // tagging and the other status changes
  maxArchivePerRun: () => num("MAX_ARCHIVE_PER_RUN", 200), // Archive: 3 admin calls per card
  writeConcurrency: () => num("WRITE_CONCURRENCY", 5),
  runExpiryHours: () => num("RUN_EXPIRY_HOURS", 24),
  // Optional comma-separated allowlist. Empty = any tag matching /^[a-z0-9_]+$/
  tagAllowlist: (): string[] =>
    (process.env.TAG_ALLOWLIST || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
};

/** One tag, or several separated by commas ("test,test2"): each lowercase letters, numbers and underscores. */
export const splitTags = (tag: string | null | undefined) => String(tag ?? "").split(",").map((t) => t.trim()).filter(Boolean);
export function validateTag(tag: string): string | null {
  const tags = splitTags(tag);
  // a leading * marks the tag required, as in admin's Edit Tags ("*no_pack")
  if (!tags.length || tags.some((t) => !/^\*?[a-z0-9_]{1,64}$/.test(t))) return "Tag must be lowercase letters, numbers and underscores only (start with * for required; separate several with commas).";
  const allow = config.tagAllowlist();
  const off = tags.find((t) => allow.length && !allow.includes(t.replace(/^\*/, "")));
  if (off) return `Tag "${off}" is not on TAG_ALLOWLIST (${allow.join(", ")}).`;
  return null;
}
