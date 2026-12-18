// Writes tags to admin exactly the way the admin UI does:
//   PATCH https://admin-api.arenaclub.com/cards/{ITEM_ID}   { "tag": "x" } | { "tag": null }
// Auth: a short-lived SuperTokens session minted server-side, sent as the
// sAccessToken cookie with rid: anti-csrf and st-auth-mode: cookie.
import supertokens from "supertokens-node";
import Session from "supertokens-node/recipe/session";
import { config } from "./config";

let initialized = false;
export const initSupertokens = () => init();
function init() {
  if (initialized) return;
  supertokens.init({
    framework: "custom",
    supertokens: { connectionURI: config.supertokensUri(), apiKey: config.supertokensApiKey() },
    appInfo: {
      appName: "arena-tag-mcp",
      apiDomain: "https://api.arenaclub.com", // matches the "iss" on admin sessions
      apiBasePath: "/st/auth",
      websiteDomain: config.adminOrigin(),
    },
    recipeList: [Session.init()],
  });
  initialized = true;
}

export type AdminSession = { accessToken: string; revoke: () => Promise<void> };

// The claims admin's own SuperTokens SDK puts in a session (same as ev-bot / ORDER CHECK / Merge):
// the user's roles + permissions (st-role / st-perm), and "MFA done" (st-mfa, with each factor's time) when
// ADMIN_SESSION_MFA_DONE=true. Admin answers 403 "invalid claim" without them.
async function sessionClaims(adminUserId: string): Promise<Record<string, unknown>> {
  const now = Date.now(), out: Record<string, unknown> = {};
  const uri = config.supertokensUri().replace(/\/$/, "");
  const headers = { "api-key": config.supertokensApiKey(), "cdi-version": process.env.SUPERTOKENS_CDI_VERSION || "2.21", rid: "userroles" };
  if ((process.env.SUPERTOKENS_USER_ROLES ?? "true").toLowerCase() === "true") {
    try {
      const q = encodeURIComponent(adminUserId);
      let r = await fetch(`${uri}/${config.sessionTenantId()}/recipe/user/roles?userId=${q}`, { headers, cache: "no-store" });
      if (r.status === 404) r = await fetch(`${uri}/recipe/user/roles?userId=${q}`, { headers, cache: "no-store" });
      const roles: string[] = (await r.json().catch(() => ({})))?.roles || [];
      const perms = new Set<string>();
      for (const role of roles) {
        const pr = await fetch(`${uri}/recipe/role/permissions?role=${encodeURIComponent(role)}`, { headers, cache: "no-store" }).then((x) => x.json()).catch(() => ({}));
        ((pr as any)?.permissions || []).forEach((p: string) => perms.add(p));
      }
      if (roles.length) { out["st-role"] = { v: roles, t: now }; out["st-perm"] = { v: [...perms], t: now }; }
    } catch { /* no roles → plain session */ }
  }
  if (config.mfaDone()) {
    const factors = (process.env.ADMIN_SESSION_MFA_FACTORS || "emailpassword,thirdparty,totp,otp-email,otp-phone,link-email,link-phone").split(",").map((x) => x.trim()).filter(Boolean);
    out["st-mfa"] = { c: Object.fromEntries(factors.map((f) => [f, Math.floor(now / 1000) * 1000])), v: true };
  }
  return out;
}

/** Mints a short-lived admin session as this admin user (the person doing the run). */
export async function openAdminSession(adminUserId: string = config.sessionUserId()): Promise<AdminSession> {
  init();
  const claims = await sessionClaims(adminUserId);
  const session = await Session.createNewSessionWithoutRequestResponse(
    config.sessionTenantId(),
    supertokens.convertToRecipeUserId(adminUserId),
    { ...claims, ...(config.sessionExtraPayload() ?? {}) },
    {},
    true // no anti-CSRF token; admin uses the rid header instead
  );
  const { accessToken } = session.getAllSessionTokensDangerously();
  return {
    accessToken,
    revoke: async () => {
      try {
        await session.revokeSession();
      } catch {
        /* best effort */
      }
    },
  };
}

function headers(accessToken: string): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Accept: "application/json",
    Cookie: `sAccessToken=${accessToken}`,
    rid: "anti-csrf",
    "st-auth-mode": "cookie",
    Origin: config.adminOrigin(),
    Referer: `${config.adminOrigin()}/`,
  };
}

export type WriteResult = { ok: boolean; status: number; returnedTag?: string | null; error?: string };

export type WriteKind = "card" | "watch" | "overall" | "grades";
const GRADE_KEYS = ["overall", "centering", "corners", "edges", "surface"] as const;
/** Writes one field on an item: the tag (cards / watches), or the card's overall grade (kind "overall"). */
// ---------- Card tags: admin's multi-tag "Edit Tags" (captured): POST /admin/v1/items/bulk-tag ----------
//   { ids: ["card_<id>"], add: ["no_pack"] }  or  { ids: [...], remove: ["no_pack"] }  →  { updatedCount, unchangedCount, failures }
// A card holds several tags now: add keeps the others; remove takes off just that one. TAG_API=legacy goes back to PATCH /cards/{id} { tag }.
export async function bulkTag(session: AdminSession, itemIds: string[], op: { add?: string[]; remove?: string[] }, prefix = "card_"): Promise<WriteResult> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(`${config.adminApiUrl()}/admin/v1/items/bulk-tag`, { method: "POST", headers: headers(session.accessToken),
        body: JSON.stringify({ ids: itemIds.map((id) => prefix + id), ...op }) });
      const text = await res.text();
      if (res.ok) {
        let j: any = null; try { j = JSON.parse(text); } catch { /* fine */ }
        const fails: any[] = Array.isArray(j?.failures) ? j.failures : [];
        if (fails.length) return { ok: false, status: res.status, error: `admin: ${JSON.stringify(fails[0]).slice(0, 200)}` };
        return { ok: true, status: res.status };
      }
      if ((res.status === 429 || res.status >= 500) && attempt < 3) { await new Promise((r) => setTimeout(r, 400 * attempt)); continue; }
      return { ok: false, status: res.status, error: text.slice(0, 300) };
    } catch (e) {
      if (attempt === 3) return { ok: false, status: 0, error: String(e) };
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
  return { ok: false, status: 0, error: "exhausted retries" };
}
const multiTags = () => (process.env.TAG_API || "bulk").toLowerCase() !== "legacy";

export async function patchTag(session: AdminSession, itemId: string, tag: string | null, kind: WriteKind = "card", prevTag?: string | null): Promise<WriteResult> {
  if (!/^[0-9a-f-]{36}$/i.test(itemId)) return { ok: false, status: 0, error: "invalid item id" };
  // cards: add the tag alongside the card's other tags; "remove" takes off the tag it had (prevTag)
  if (kind === "card" && multiTags()) {
    const list = (t: string | null | undefined) => String(t ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    if (tag) return bulkTag(session, [itemId], { add: list(tag) }); // one or several tags in one call
    if (!list(prevTag).length) return { ok: true, status: 200 }; // nothing to take off
    return bulkTag(session, [itemId], { remove: list(prevTag) });
  }
  if ((kind === "watch" || kind === "card") && tag && tag.includes(",")) return { ok: false, status: 0, error: "this item holds one tag; several tags work only with admin's multi-tag cards" };
  const path = kind === "watch" ? config.watchTagPath() : "/cards/{id}";
  if (!path) return { ok: false, status: 0, error: "WATCH_TAG_PATH is not set" };
  const url = `${config.adminApiUrl()}${path.replace("{id}", itemId)}`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: "PATCH",
        headers: headers(session.accessToken),
        body: JSON.stringify(
          kind === "grades"
            ? Object.fromEntries(Object.entries(JSON.parse(tag || "{}") as Record<string, number>).filter(([k]) => (GRADE_KEYS as readonly string[]).includes(k)).map(([k, v]) => [config.gradeField(k as (typeof GRADE_KEYS)[number]), Number(v)]))
            : kind === "overall" ? { [config.overallField()]: tag === null ? null : Number(tag) } : { tag }
        ),
      });
      if (res.ok) {
        let returnedTag: string | null | undefined;
        try {
          const body = await res.json();
          const field = kind === "grades" ? "\u0000" : kind === "overall" ? config.overallField() : "tag"; // grades: several fields, not compared
          if (body && typeof body === "object" && field in body) returnedTag = body[field] == null ? null : kind === "overall" ? String(Number(body[field])) : body[field];
        } catch {
          /* non-JSON body is fine */
        }
        return { ok: true, status: res.status, returnedTag };
      }
      // Retry only on rate limits / server errors
      if (res.status === 429 || res.status >= 500) {
        if (attempt === 3) return { ok: false, status: res.status, error: (await res.text()).slice(0, 300) || "server error" };
        await new Promise((r) => setTimeout(r, 400 * attempt));
        continue;
      }
      return { ok: false, status: res.status, error: (await res.text()).slice(0, 300) };
    } catch (e) {
      if (attempt === 3) return { ok: false, status: 0, error: String(e) };
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
  return { ok: false, status: 0, error: "exhausted retries" };
}

// Read-only check that the minted session is accepted by admin.
export async function checkAuth(itemId: string) {
  const session = await openAdminSession();
  try {
    const res = await fetch(`${config.adminApiUrl()}/cards/${itemId}`, {
      method: "GET",
      headers: headers(session.accessToken),
    });
    const text = await res.text();
    let tag: unknown;
    try {
      tag = JSON.parse(text)?.tag;
    } catch {
      /* ignore */
    }
    return { status: res.status, ok: res.ok, card_tag_field: tag, body_preview: res.ok ? undefined : text.slice(0, 300) };
  } finally {
    await session.revoke();
  }
}

// Does admin accept a session for this admin user? Asks for a card id that can't exist:
// 404 means the login was accepted, 401/403 means admin refused it. Writes nothing.
export async function adminAccess(adminUserId: string) {
  let session: AdminSession | null = null;
  try {
    session = await openAdminSession(adminUserId);
    const res = await fetch(`${config.adminApiUrl()}/cards/00000000-0000-0000-0000-000000000000`, { headers: headers(session.accessToken) });
    const refused = res.status === 401 || res.status === 403;
    return { ok: !refused, status: res.status, detail: refused ? (await res.text()).slice(0, 300) : undefined };
  } catch (e) {
    return { ok: false, status: 0, detail: e instanceof Error ? e.message : String(e) };
  } finally {
    if (session) await session.revoke();
  }
}

// After grades change, rebuild the label and slab images exactly the way the admin review page does, then keep them:
//   1. GET /cards/{id}
//   2. PATCH /cards/generate_label_images  (whole card) -> label + print-label links, labelVersion
//   3. put those on the card the way the page does: storage.googleapis.com/arenaxlab/... -> assets.arenaclub.com/...?ixlib=react-9.7.0,
//      V2 label fields = the label, trimmed pictures left as they are
//   4. PATCH /cards/generate_slab_images   (that card) -> slab links
//   5. PATCH /cards/{id} with the new label / V2 label / print label / slab links + labelVersion
const LABEL_KEYS = ["frontLabelPictureUrl", "backLabelPictureUrl", "frontPrintLabelPictureUrl", "backPrintLabelPictureUrl"] as const;
const asAsset = (u: unknown) => {
  if (typeof u !== "string" || !u) return u;
  const m = u.match(/^https:\/\/storage\.googleapis\.com\/arenaxlab\/(.+)$/);
  if (!m) return u;
  return `https://assets.arenaclub.com/${m[1]}${m[1].includes("?") ? "" : "?ixlib=react-9.7.0"}`;
};
export async function regenerateImages(session: AdminSession, itemId: string) {
  const out = { label: 0, slab: 0, saved: 0, error: undefined as string | undefined, links: {} as Record<string, unknown> };
  const call = async (path: string, method: string, body?: unknown) =>
    fetch(`${config.adminApiUrl()}${path}`, { method, headers: headers(session.accessToken), body: body === undefined ? undefined : JSON.stringify(body) });
  try {
    const res = await call(`/cards/${itemId}`, "GET");
    if (!res.ok) { out.error = `load card ${res.status}`; return out; }
    const body = await res.json();
    const card: Record<string, unknown> = body && typeof body === "object" && "card" in body && body.card && typeof body.card === "object" ? body.card : body;
    const save: Record<string, unknown> = {};

    const lr = await call(`/cards/generate_label_images`, "PATCH", card);
    out.label = lr.status;
    if (!lr.ok) { out.error = `generate_label_images ${lr.status}: ${(await lr.text()).slice(0, 200)}`; return out; }
    const labels = (await lr.json().catch(() => ({}))) as Record<string, unknown>;
    for (const k of LABEL_KEYS) if (labels[k]) save[k] = card[k] = asAsset(labels[k]);
    if (save.frontLabelPictureUrl) save.frontV2LabelPictureUrl = card.frontV2LabelPictureUrl = save.frontLabelPictureUrl;
    if (save.backLabelPictureUrl) save.backV2LabelPictureUrl = card.backV2LabelPictureUrl = save.backLabelPictureUrl;
    if (labels.labelVersion != null) save.labelVersion = card.labelVersion = labels.labelVersion;
    if (!save.frontLabelPictureUrl) { out.error = `generate_label_images returned no label (admin sent ${JSON.stringify(labels).slice(0, 160)})`; return out; }

    const sr = await call(`/cards/generate_slab_images`, "PATCH", card);
    out.slab = sr.status;
    if (!sr.ok) { out.error = `generate_slab_images ${sr.status}: ${(await sr.text()).slice(0, 200)}`; return out; }
    const slabs = (await sr.json().catch(() => ({}))) as Record<string, unknown>;
    for (const k of ["frontSlabPictureUrl", "backSlabPictureUrl"]) if (slabs[k]) save[k] = asAsset(slabs[k]);
    if (!save.frontSlabPictureUrl) { out.error = "generate_slab_images returned no slab"; return out; }

    // the Approve also carries the slab as the V2 slab
    save.frontV2SlabPictureUrl = save.frontSlabPictureUrl;
    if (save.backSlabPictureUrl) save.backV2SlabPictureUrl = save.backSlabPictureUrl;
    out.links = save;
    if (config.saveImageLinks()) {
      const r = await call(`/cards/${itemId}`, "PATCH", save);
      out.saved = r.status;
      if (!r.ok) out.error = `save image links ${r.status}: ${(await r.text()).slice(0, 200)}`;
    }
  } catch (e) {
    out.error = e instanceof Error ? e.message : String(e);
  }
  return out;
}

// ---------- Approve: same as clicking "Approve" on the admin review page ----------
// POST /grades/review with exactly the fields the review page sends (captured from a real Approve), filled the same
// way: from the card as it stands (with the new grades and the new label/slab), plus who reviewed it and when.
const REVIEW_KEYS = [
  "backAutoLabelPictureUrl", "backLabelPictureUrl", "backPictureId", "backPictureUrl", "backPrintLabelPictureUrl", "backSlabPictureUrl",
  "backTrimmedPictureUrl", "backV2LabelPictureUrl", "backV2SlabPictureUrl", "brand", "cardId", "cardTypeId", "centering", "corners", "duration",
  "edges", "edition", "finishedAt", "frontAutoLabelPictureUrl", "frontLabelPictureUrl", "frontPictureId", "frontPictureUrl",
  "frontPrintLabelPictureUrl", "frontSlabPictureUrl", "frontTrimmedPictureUrl", "frontV2LabelPictureUrl", "frontV2SlabPictureUrl", "graderId",
  "gradingCompany", "gradingReport", "gradingTaskId", "holo", "insert", "isFullArt", "isRelic", "isRookie", "kind", "labelParallel",
  "labelPlayerName", "labelSetName", "labelVersion", "language", "name", "overall", "parallelId", "parallelName", "parallelNumber",
  "parallelTotal", "playerName", "rarity", "searchBrand", "setId", "setName", "setNumber", "side", "signature", "slabKind", "sport",
  "startedAt", "status", "subsetId", "surface", "team", "userId", "year",
] as const;
export async function approveReview(session: AdminSession, itemId: string, adminUserId: string, reviewerName: string, links: Record<string, unknown> = {}, grades: Record<string, number> = {}, cardIn?: Record<string, any>, startedAt?: Date) {
  const get = async (path: string) => {
    const r = await fetch(`${config.adminApiUrl()}${path}`, { headers: headers(session.accessToken) });
    if (!r.ok) throw new Error(`${path.split("?")[0]} ${r.status}: ${(await r.text()).slice(0, 160)}`);
    return r.json();
  };
  try {
    const grader = await get(`/users/${adminUserId}/grader`);
    if (!grader?.id) throw new Error("this admin login has no grader record, so it can't approve");
    const tasks = await get(`/grading_tasks?limit=100&offset=0&search=&where=card_id=${itemId}`);
    const list: any[] = Array.isArray(tasks?.data) ? tasks.data : Array.isArray(tasks) ? tasks : [];
    const review = list.filter((t) => t?.kind === "review" || t?.skill === "review").sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
    if (!review?.id) throw new Error("this card has no review task");
    const last: Record<string, any> = [...(review.grades ?? [])].sort((a: any, b: any) => String(b.finishedAt ?? b.createdAt).localeCompare(String(a.finishedAt ?? a.createdAt)))[0] ?? {};
    let card: Record<string, any> | undefined = cardIn;
    if (!card) { const cardRaw = await get(`/cards/${itemId}`); card = cardRaw && typeof cardRaw === "object" && cardRaw.card ? cardRaw.card : cardRaw; }
    const c = card as Record<string, any>;
    const started = startedAt ?? new Date(Date.now() - 2000);
    const finished = new Date();
    const fixed: Record<string, unknown> = {
      status: "approved", kind: "review", name: reviewerName, graderId: grader.id, userId: adminUserId, gradingTaskId: review.id, cardId: itemId,
      startedAt: started.toISOString(), finishedAt: finished.toISOString(), duration: Math.round((finished.getTime() - started.getTime())) / 1000,
    };
    const alias: Record<string, unknown> = {
      setId: c.setId ?? c.gradingSetId, subsetId: c.subsetId ?? c.gradingSubsetId, parallelId: c.parallelId ?? c.gradingParallelId, cardTypeId: c.cardTypeId ?? c.gradingCardTypeId,
    };
    const body: Record<string, unknown> = {};
    for (const k of REVIEW_KEYS) {
      let v: unknown;
      if (k in fixed) v = fixed[k];
      else if (k in grades) v = grades[k];
      else if (k in links) v = links[k];
      else if (c[k] !== undefined) v = c[k];
      else if (alias[k] !== undefined) v = alias[k];
      else if (last[k] !== undefined) v = last[k];
      else v = null;
      body[k] = v;
    }
    const r = await fetch(`${config.adminApiUrl()}/grades/review`, { method: "POST", headers: headers(session.accessToken), body: JSON.stringify(body) });
    if (!r.ok) return { ok: false, status: r.status, error: (await r.text()).slice(0, 300) };
    const res = await r.json().catch(() => ({}));
    return { ok: true, status: r.status, grade_id: res?.id as string | undefined };
  } catch (e) {
    return { ok: false, status: 0, error: e instanceof Error ? e.message : String(e) };
  }
}

// The review page's card object is fuller than GET /cards/{id} (gradingReport, label names, set/player names...).
// Fill anything the slim card is missing from the card's last review grade, the way the page has it.
async function fullCard(session: AdminSession, itemId: string, card: Record<string, any>) {
  try {
    const r = await fetch(`${config.adminApiUrl()}/grading_tasks?limit=100&offset=0&search=&where=card_id=${itemId}`, { headers: headers(session.accessToken) });
    if (!r.ok) return card;
    const tasks = await r.json();
    const list: any[] = Array.isArray(tasks?.data) ? tasks.data : Array.isArray(tasks) ? tasks : [];
    const grades = list.filter((t) => t?.kind === "review" || t?.skill === "review").flatMap((t) => t.grades ?? []);
    const last = grades.sort((a: any, b: any) => String(b.finishedAt ?? b.createdAt).localeCompare(String(a.finishedAt ?? a.createdAt)))[0];
    if (!last) return card;
    const skip = new Set(["id", "createdAt", "updatedAt", "status", "kind", "name", "graderId", "userId", "gradingTaskId", "cardId", "startedAt", "finishedAt", "duration",
      "isVerified", "verificationDuration", "notes", "tags", "overall", "centering", "corners", "edges", "surface"]);
    for (const [k, v] of Object.entries(last)) if (!skip.has(k) && (card[k] === undefined || card[k] === null) && v !== undefined && v !== null) card[k] = v;
  } catch { /* use the card as is */ }
  return card;
}

// ---------- Change grades the way the admin review page does ----------
// The review page never PATCHes grades onto /cards/{id}. It keeps the new grades on the card, rebuilds
// the label then the slab from that card, and the grade becomes real when it's approved (POST /grades/review).
//   1. GET /cards/{id}  2. put the new grades on it  3. generate_label_images  4. generate_slab_images  5. approve
export async function changeGradesLikeReview(session: AdminSession, itemId: string, adminUserId: string, reviewerName: string, grades: Record<string, number>) {
  const call = async (path: string, method: string, body?: unknown) =>
    fetch(`${config.adminApiUrl()}${path}`, { method, headers: headers(session.accessToken), body: body === undefined ? undefined : JSON.stringify(body) });
  const step = { label: 0, slab: 0, approve: 0 };
  const started = new Date();
  try {
    const res = await call(`/cards/${itemId}`, "GET");
    if (!res.ok) return { ok: false, status: res.status, error: `load card: ${(await res.text()).slice(0, 200)}`, step };
    const raw = await res.json();
    const card: Record<string, any> = await fullCard(session, itemId, raw && typeof raw === "object" && raw.card ? raw.card : raw);
    const g: Record<string, number> = {};
    for (const [k, v] of Object.entries(grades)) { g[k] = Number(v); card[config.gradeField(k as any)] = Number(v); }

    const links: Record<string, unknown> = {};
    if (config.regenerateImages()) {
      const lr = await call(`/cards/generate_label_images`, "PATCH", card);
      step.label = lr.status;
      if (!lr.ok) return { ok: false, status: lr.status, error: `generate_label_images: ${(await lr.text()).slice(0, 200)}`, step };
      const labels = (await lr.json().catch(() => ({}))) as Record<string, unknown>;
      for (const k of LABEL_KEYS) if (labels[k]) links[k] = card[k] = asAsset(labels[k]);
      if (links.frontLabelPictureUrl) links.frontV2LabelPictureUrl = card.frontV2LabelPictureUrl = links.frontLabelPictureUrl;
      if (links.backLabelPictureUrl) links.backV2LabelPictureUrl = card.backV2LabelPictureUrl = links.backLabelPictureUrl;
      if (labels.labelVersion != null) links.labelVersion = card.labelVersion = labels.labelVersion;
      if (!links.frontLabelPictureUrl) return { ok: false, status: lr.status, error: `label not rebuilt — admin returned no label (${JSON.stringify(labels).slice(0, 160)}). Nothing was approved.`, step };
      const sr = await call(`/cards/generate_slab_images`, "PATCH", card);
      step.slab = sr.status;
      if (!sr.ok) return { ok: false, status: sr.status, error: `generate_slab_images: ${(await sr.text()).slice(0, 200)}`, step };
      const slabs = (await sr.json().catch(() => ({}))) as Record<string, unknown>;
      for (const k of ["frontSlabPictureUrl", "backSlabPictureUrl"]) if (slabs[k]) links[k] = card[k] = asAsset(slabs[k]);
      if (!links.frontSlabPictureUrl) return { ok: false, status: sr.status, error: `slab not rebuilt — admin returned no slab (${JSON.stringify(slabs).slice(0, 160)}). Nothing was approved.`, step };
      if (links.frontSlabPictureUrl) links.frontV2SlabPictureUrl = links.frontSlabPictureUrl;
      if (links.backSlabPictureUrl) links.backV2SlabPictureUrl = links.backSlabPictureUrl;
    }
    const a = await approveReview(session, itemId, adminUserId, reviewerName, links, g, card, started);
    step.approve = a.status;
    if (!a.ok) return { ok: false, status: a.status, error: `approve: ${a.error}`, step };
    // check admin really changed the grades (reload the card; give it a moment)
    let wrong: string[] = [];
    for (const wait of [800, 2000, 4000]) {
      await new Promise((r) => setTimeout(r, wait));
      const vr = await call(`/cards/${itemId}`, "GET");
      if (!vr.ok) continue;
      const vraw = await vr.json().catch(() => ({}));
      const now: Record<string, any> = vraw && vraw.card ? vraw.card : vraw;
      wrong = Object.entries(g).filter(([k, v]) => Number(now[config.gradeField(k as any)]) !== Number(v)).map(([k, v]) => `${k} is ${now[config.gradeField(k as any)]}, not ${v}`);
      if (!wrong.length) break;
    }
    if (wrong.length) return { ok: false, status: a.status, error: `approved, but admin didn't apply the new grades (${wrong.join(", ")})`, step };
    return { ok: true, status: a.status, grade_id: a.grade_id, rebuilt: !!links.frontLabelPictureUrl, step };
  } catch (e) {
    return { ok: false, status: 0, error: e instanceof Error ? e.message : String(e), step };
  }
}

// ---------- Live grades straight from admin (Metabase reads a delayed copy) ----------
/** Watches: tag and status straight from admin, read from the same path watch tags are written to (WATCH_TAG_PATH). */
export async function liveWatches(session: AdminSession, ids: string[]) {
  const path = config.watchTagPath();
  if (!path) throw new Error("Refresh from admin for watches needs WATCH_TAG_PATH set in Vercel (the admin path watch tags are saved to, e.g. /items/{id}).");
  const out: Record<string, Record<string, unknown>> = {};
  const tagName = (t: any) => (typeof t === "string" ? t : t?.name ?? t?.tag ?? null);
  const one = async (id: string) => {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return;
    try {
      const r = await fetch(`${config.adminApiUrl()}${path.replace("{id}", id)}`, { headers: headers(session.accessToken) });
      if (!r.ok) return;
      const raw = await r.json();
      const w: Record<string, any> = raw?.item ?? raw?.watch ?? raw;
      const pick: Record<string, unknown> = {};
      if (w.status !== undefined) pick.status = w.status;
      const tg = "tag" in w ? w.tag : Array.isArray(w.tags) ? w.tags.map(tagName).find(Boolean) ?? null : undefined;
      if (tg !== undefined) pick.tag = tg && typeof tg === "object" ? tagName(tg) : tg || null;
      out[id] = pick;
    } catch { /* leave this watch as Metabase had it */ }
  };
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(16, ids.length) }, async () => { while (next < ids.length) await one(ids[next++]); }));
  return out;
}

/** The card's tags from admin's multi-tag store, or null if it can't be read. Required tags come back as "*name".
 *  ponytail: read path taken from the item endpoints admin's card page uses (/admin/v1/items/card_<id>…); tries the item, then its tags. */
// one tag from admin's list: a plain string ("test", or "*no_pack" when required) or an object with a name and a required flag
const tagEntry = (t: any): string | null => {
  if (typeof t === "string") return t;
  const name = t?.name ?? t?.tag ?? t?.baseName ?? t?.label;
  if (!name) return null;
  return (t?.required ?? t?.isRequired ?? t?.mandatory) ? "*" + String(name).replace(/^\*/, "") : String(name);
};
async function itemTags(session: AdminSession, id: string): Promise<string[] | null> {
  const norm = tagEntry;
  for (const path of [`/admin/v1/items/card_${id}`, `/admin/v1/items/card_${id}/tags`]) {
    try {
      const r = await fetch(`${config.adminApiUrl()}${path}`, { headers: headers(session.accessToken) });
      if (!r.ok) continue;
      const j: any = await r.json();
      const list = Array.isArray(j) ? j : Array.isArray(j?.tags) ? j.tags : Array.isArray(j?.item?.tags) ? j.item.tags : Array.isArray(j?.data) ? j.data : null;
      if (list) return list.map(norm).filter((x: string | null): x is string => !!x);
    } catch { /* try the next */ }
  }
  return null;
}

export async function liveCards(session: AdminSession, ids: string[]) {
  const out: Record<string, Record<string, unknown>> = {};
  const one = async (id: string) => {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return;
    try {
      const r = await fetch(`${config.adminApiUrl()}/cards/${id}`, { headers: headers(session.accessToken) });
      if (!r.ok) return;
      const raw = await r.json();
      const c: Record<string, any> = raw && raw.card ? raw.card : raw;
      const pick: Record<string, unknown> = {};
      for (const k of ["overall", "centering", "corners", "edges", "surface", "frontSlabPictureUrl", "frontLabelPictureUrl", "backLabelPictureUrl", "status", "authenticationStatus", "playerName", "labelPlayerName", "setName", "labelSetName", "setNumber", "insert", "frontPictureUrl", "backPictureUrl"])
        if (c[k] !== undefined) pick[k] = c[k];
      // the card's tag: admin writes it as "tag"; read it back however the card record carries it (no tag = null)
      const tagName = (t: any) => (typeof t === "string" ? t : t?.name ?? t?.tag ?? null);
      const tg = "tag" in c ? c.tag : Array.isArray(c.tags) ? c.tags.map(tagName).find(Boolean) ?? null : "cardTag" in c ? c.cardTag : undefined;
      if (tg !== undefined) pick.tag = tg && typeof tg === "object" ? tagName(tg) : tg || null;
      // admin's multi-tag list (Edit Tags) lives on the item, not the card: read it and show every tag (*name = required)
      // the card record carries the list as "tags" (["test", …]); only look it up separately if it doesn't
      const multi = Array.isArray(c.tags) ? c.tags.map(tagEntry).filter((x: string | null): x is string => !!x) : await itemTags(session, id);
      if (multi) { pick.tags = multi; pick.tag = multi.length ? multi.join(",") : null; }
      pick.archivedAt = c.archivedAt ?? null;
      pick.rescanRequestedAt = c.rescanRequestedAt ?? null;
      // the box admin still has the card in (its Archive Set asks "Has it been removed from the box?")
      const b = c.box && typeof c.box === "object" ? c.box.number ?? c.box.name ?? c.box.id : c.box ?? c.boxNumber ?? c.boxId;
      pick.boxLabel = b === undefined || b === null || b === "" ? null : String(b);
      out[id] = pick;
    } catch { /* leave this card as Metabase had it */ }
  };
  // 16 reads in flight at once; a slow card no longer holds up the next batch
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(16, ids.length) }, async () => { while (next < ids.length) await one(ids[next++]); }));
  return out;
}

// ---------- Corners → none: the grading page's corner "Review Override" + Approve, captured from admin ----------
//   GET  /users/{adminUserId}/grader                    → the signed-in person's grader id
//   GET  /grading_tasks?where=card_id={cardId}          → the card's 4 corner tasks (side top_left / top_right / bottom_left / bottom_right)
//   POST /grades/corner        { kind:"review", status:"reviewer_override", labels (every severity "none"), side, cardId, gradingTaskId, picture ids, graderId, userId, name, timing }
//   PATCH /grades/corner/{id}  { status:"approved", labels, notes:[{kind:"secondary", note:"Corner Auto Approved", …}], timing }
// Admin then recalculates the card's Corners subgrade itself; the label and slab are rebuilt after (regenerateImages).
export type CornerLabel = { kind: string; side: string; severity: string; [k: string]: unknown };
export type CornerNow = { taskId: string; side: string; labels: CornerLabel[]; frontPictureId: string | null; backPictureId: string | null };
const CORNER_SIDES = ["top_left", "top_right", "bottom_left", "bottom_right"];
async function adminJson(session: AdminSession, path: string, method = "GET", body?: unknown) {
  const r = await fetch(`${config.adminApiUrl()}${path}`, { method, headers: headers(session.accessToken), body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  if (!r.ok) {
    // 403 "invalid claim": admin's SuperTokens rejected the session TAG-BOT minted because a required claim
    // (e.g. st-mfa = MFA done, st-ev = email verified, a role) is missing. Name the claim so it's clear what admin wants.
    let j: any = null; try { j = JSON.parse(text); } catch { /* not JSON */ }
    if (r.status === 403 && /invalid claim/i.test(String(j?.message ?? text))) {
      const ids = (Array.isArray(j?.claimValidationErrors) ? j.claimValidationErrors : []).map((c: any) => String(c?.id ?? "")).filter(Boolean);
      const tenant = ids.includes("arena-admin-tenant") || /arena-admin-tenant/.test(text);
      throw new Error(`Admin rejected TAG-BOT's login (403 invalid claim${ids.length ? `: needs ${ids.join(", ")}` : ""}). ${tenant
        ? `The session is in the wrong tenant (${config.sessionTenantId()}); admin's tenant is arena-admin: set ADMIN_SESSION_TENANT_ID=arena-admin in Vercel (or delete it) and redeploy`
        : ids.includes("st-mfa") ? "Admin requires MFA on the session: set ADMIN_SESSION_MFA_DONE=true in Vercel and redeploy"
        : ids.includes("st-ev") ? "Admin requires a verified email on the session" : "Admin requires a claim TAG-BOT's session doesn't have"}. Nothing was changed.`);
    }
    throw new Error(`${method} ${path.split("?")[0]} ${r.status}: ${text.slice(0, 200)}`);
  }
  try { return JSON.parse(text); } catch { return null; }
}
export async function graderIdFor(session: AdminSession, adminUserId: string): Promise<string> {
  const g = await adminJson(session, `/users/${adminUserId}/grader`);
  if (!g?.id) throw new Error("This admin login has no grader profile, so corner overrides can't be credited to it.");
  return String(g.id);
}
/** Each corner's current labels: from its newest approved / override grade (the model's own guess only if nothing else). */
export async function cornersNow(session: AdminSession, cardId: string): Promise<CornerNow[]> {
  const j = await adminJson(session, `/grading_tasks?where=card_id=${cardId}`);
  const tasks: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j) ? j : [];
  const out: CornerNow[] = [];
  for (const t of tasks) {
    if (t?.kind !== "corner" || !CORNER_SIDES.includes(t.side)) continue;
    const gs: any[] = (Array.isArray(t.grades) ? t.grades : []).slice().sort((a: any, b: any) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const g = gs.find((x) => x.status === "approved" || x.status === "reviewer_override") ?? gs[0];
    if (!g) continue;
    out.push({ taskId: t.id, side: t.side, labels: (Array.isArray(g.labels) ? g.labels : []).map((l: any) => ({ kind: l.kind, side: l.side, severity: l.severity })),
      frontPictureId: g.frontPictureId ?? null, backPictureId: g.backPictureId ?? null });
  }
  return out.sort((a, b) => CORNER_SIDES.indexOf(a.side) - CORNER_SIDES.indexOf(b.side));
}
/** Override one corner with these labels and approve it, as the grading page does. */
export async function overrideCorner(session: AdminSession, cardId: string, c: CornerNow, labels: CornerLabel[], who: { userId: string; graderId: string; name: string }) {
  const startedAt = new Date().toISOString();
  const created = await adminJson(session, "/grades/corner", "POST", {
    backPictureId: c.backPictureId, cardId, duration: 0, expectedAccuracy: null, finishedAt: new Date().toISOString(), frontPictureId: c.frontPictureId,
    graderId: who.graderId, gradingTaskId: c.taskId, kind: "review", labels, name: who.name, side: c.side, startedAt, status: "reviewer_override", userId: who.userId,
  });
  const id = created?.id;
  if (!id) throw new Error(`${c.side}: admin didn't return the new corner grade`);
  const finishedAt = new Date().toISOString();
  const ok = await adminJson(session, `/grades/corner/${id}`, "PATCH", {
    finishedAt, labels, startedAt, status: "approved", verificationDuration: 0,
    notes: [{ kind: "secondary", name: who.name, note: "Corner Auto Approved", status: "approved", userId: who.userId, graderId: who.graderId, duration: 0, createdAt: finishedAt }],
  });
  if (ok?.status !== "approved") throw new Error(`${c.side}: override saved but not approved (admin shows "${ok?.status ?? "?"}")`);
  return id as string;
}
export async function cardGrades(session: AdminSession, cardId: string) {
  const j = await adminJson(session, `/cards/${cardId}`);
  const c = j?.card ?? j ?? {};
  const n = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
  return { corners: n(c.corners), overall: n(c.overall), centering: n(c.centering), edges: n(c.edges), surface: n(c.surface) };
}

// ---------- Edges → none: the edge "Review Override" + approve, captured from admin ----------
//   POST  /grades/edge        { grade: { kind:"review", status:"reviewer_override", labels: [], side, cardId, gradingTaskId, picture ids,
//                                        graderId, userId, name, linePadding, cardOffset, cardSize, timing }, croppedAt: null }
//   PATCH /grades/edge/{id}   { status:"approved", labels: [], notes:[{kind:"secondary", note:"Edge Auto Approved", …}], timing }
// An edge with no damage has labels [] (edge annotations carry a position, so "none" = no annotations).
export type EdgeNow = CornerNow & { linePadding: unknown; cardOffset: unknown; cardSize: unknown };
const EDGE_SIDES = ["top", "bottom", "left", "right"];
export async function edgesNow(session: AdminSession, cardId: string): Promise<EdgeNow[]> {
  const j = await adminJson(session, `/grading_tasks?where=card_id=${cardId}`);
  const tasks: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j) ? j : [];
  const out: EdgeNow[] = [];
  for (const t of tasks) {
    if (t?.kind !== "edge" || !EDGE_SIDES.includes(t.side)) continue;
    const gs: any[] = (Array.isArray(t.grades) ? t.grades : []).slice().sort((a: any, b: any) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const g = gs.find((x) => x.status === "approved" || x.status === "reviewer_override") ?? gs[0];
    if (!g) continue;
    // the padding / offset / card size come from the reviewed grade (the model's own grade leaves them empty)
    const geo = gs.find((x) => x.linePadding != null) ?? g;
    out.push({ taskId: t.id, side: t.side, labels: (Array.isArray(g.labels) ? g.labels : []) as CornerLabel[],
      frontPictureId: g.frontPictureId ?? null, backPictureId: g.backPictureId ?? null,
      linePadding: geo.linePadding ?? null, cardOffset: geo.cardOffset ?? null, cardSize: geo.cardSize ?? null });
  }
  return out.sort((a, b) => EDGE_SIDES.indexOf(a.side) - EDGE_SIDES.indexOf(b.side));
}
export async function overrideEdge(session: AdminSession, cardId: string, e: EdgeNow, labels: CornerLabel[], who: { userId: string; graderId: string; name: string }) {
  const startedAt = new Date().toISOString();
  const created = await adminJson(session, "/grades/edge", "POST", { croppedAt: null, grade: {
    backPictureId: e.backPictureId, cardId, cardOffset: e.cardOffset, cardSize: e.cardSize, duration: 0, expectedAccuracy: null, finishedAt: new Date().toISOString(),
    frontPictureId: e.frontPictureId, graderId: who.graderId, gradingTaskId: e.taskId, kind: "review", labels, linePadding: e.linePadding,
    name: who.name, side: e.side, startedAt, status: "reviewer_override", userId: who.userId } });
  const id = (created?.grade ?? created)?.id;
  if (!id) throw new Error(`edge ${e.side}: admin didn't return the new edge grade`);
  const finishedAt = new Date().toISOString();
  const patch = { finishedAt, labels, startedAt, status: "approved", verificationDuration: 0,
    notes: [{ kind: "secondary", name: who.name, note: "Edge Auto Approved", status: "approved", userId: who.userId, graderId: who.graderId, duration: 0, createdAt: finishedAt }] };
  let ok = await adminJson(session, `/grades/edge/${id}`, "PATCH", patch);
  // ponytail: the approve body wasn't captured for edges; if the corner-style body doesn't take, send it wrapped like the POST
  if ((ok?.grade ?? ok)?.status !== "approved") ok = await adminJson(session, `/grades/edge/${id}`, "PATCH", { grade: patch });
  if ((ok?.grade ?? ok)?.status !== "approved") throw new Error(`edge ${e.side}: override saved but not approved (admin shows "${(ok?.grade ?? ok)?.status ?? "?"}")`);
  return id as string;
}

// ---------- Surface → none: the surface "Review Override", captured from admin (one step, no approve) ----------
//   POST /grades/surface { grade: { kind:"review", status:"reviewer_override", labels: [], side, cardId, gradingTaskId, pictureId,
//                                   graderId, userId, name, cardSize, score fields, notes:[{kind:"review", note:""}], timing }, croppedAt: null }
// The grade stays at "reviewer_override" (that's how admin's own surface overrides end up); surface "none" = no annotations.
export type SurfaceNow = { taskId: string; side: string; labels: CornerLabel[]; pictureId: string | null; cardSize: unknown; scores: Record<string, unknown> };
const SURFACE_SIDES = ["front", "back"];
const SURFACE_SCORE_KEYS = ["expectedScore", "expectedDeductionScore", "expectedOverlapScore", "expectedKindScore", "score", "deductionScore", "overlapScore", "kindScore"];
export async function surfacesNow(session: AdminSession, cardId: string): Promise<SurfaceNow[]> {
  const j = await adminJson(session, `/grading_tasks?where=card_id=${cardId}`);
  const tasks: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j) ? j : [];
  const out: SurfaceNow[] = [];
  for (const t of tasks) {
    if (t?.kind !== "surface" || !SURFACE_SIDES.includes(t.side)) continue;
    const gs: any[] = (Array.isArray(t.grades) ? t.grades : []).slice().sort((a: any, b: any) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const g = gs.find((x) => x.status === "approved" || x.status === "reviewer_override") ?? gs[0];
    if (!g) continue;
    const geo = gs.find((x) => x.cardSize) ?? g;
    out.push({ taskId: t.id, side: t.side, labels: (Array.isArray(g.labels) ? g.labels : []) as CornerLabel[], pictureId: g.pictureId ?? null, cardSize: geo.cardSize ?? null,
      // admin sends these as they stood (0 / 4 / 0 / 0 on every override seen); copy them rather than invent
      scores: Object.fromEntries(SURFACE_SCORE_KEYS.map((k) => [k, g[k] ?? (k === "deductionScore" ? 4 : 0)])) });
  }
  return out.sort((a, b) => SURFACE_SIDES.indexOf(a.side) - SURFACE_SIDES.indexOf(b.side));
}
export async function overrideSurface(session: AdminSession, cardId: string, s: SurfaceNow, labels: CornerLabel[], who: { userId: string; graderId: string; name: string }) {
  const startedAt = new Date().toISOString(), finishedAt = new Date().toISOString();
  const created = await adminJson(session, "/grades/surface", "POST", { croppedAt: null, grade: {
    cardId, cardSize: s.cardSize, duration: 0, expectedAccuracy: null, finishedAt, graderId: who.graderId, gradingTaskId: s.taskId, kind: "review", labels, name: who.name,
    notes: [{ kind: "review", name: who.name, note: "", userId: who.userId, graderId: who.graderId, createdAt: finishedAt }],
    pictureId: s.pictureId, side: s.side, startedAt, status: "reviewer_override", tags: null, userId: who.userId, verificationDuration: null, ...s.scores } });
  const g = created?.grade ?? created;
  if (!g?.id) throw new Error(`surface ${s.side}: admin didn't return the new surface grade`);
  if (g.status && g.status !== "reviewer_override" && g.status !== "approved") throw new Error(`surface ${s.side}: admin saved it as "${g.status}"`);
  return g.id as string;
}

// ---------- Crop approve (captured from admin's Verify crop → Approve) ----------
// PATCH /grades/crop/{scan grade id} (captured: Request URL + method) on the crop task's scan grade (kind front_scan / back_scan):
//   { status:"approved", startedAt, finishedAt, verificationDuration, notes:[{kind:"secondary", name, note:"", status:"approved", userId, graderId, duration, createdAt}] }
const CROP_PATH = "/grades/crop/{id}";
export type CropNow = { taskId: string; side: string; gradeId: string; status: string; taskStatus: string };
export async function cropsNow(session: AdminSession, cardId: string): Promise<CropNow[]> {
  const j = await adminJson(session, `/grading_tasks?where=card_id=${cardId}`);
  const tasks: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j) ? j : [];
  const out: CropNow[] = [];
  for (const t of tasks) {
    if (t?.kind !== "crop") continue;
    const gs: any[] = (Array.isArray(t.grades) ? t.grades : []).slice().sort((a: any, b: any) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const g = gs.find((x) => /_scan$/.test(String(x.kind))) ?? gs[0];
    if (g?.id) out.push({ taskId: t.id, side: t.side ?? g.side ?? "", gradeId: g.id, status: g.status ?? "", taskStatus: t.status ?? "" });
  }
  return out.sort((a, b) => (a.side === "front" ? -1 : 1) - (b.side === "front" ? -1 : 1));
}
export async function approveCrop(session: AdminSession, c: CropNow, who: { userId: string; graderId: string; name: string }) {
  const now = new Date().toISOString();
  const body = { status: "approved", startedAt: now, finishedAt: now, verificationDuration: 0,
    notes: [{ kind: "secondary", name: who.name, note: "", status: "approved", userId: who.userId, graderId: who.graderId, duration: 0, createdAt: now }] };
  const r = await fetch(`${config.adminApiUrl()}${CROP_PATH.replace("{id}", c.gradeId)}`, { method: "PATCH", headers: headers(session.accessToken), body: JSON.stringify(body) });
  const t = await r.text();
  if (!r.ok) throw new Error(`crop ${c.side}: ${r.status} ${t.slice(0, 160)}`);
  let j: any = null; try { j = JSON.parse(t); } catch { /* fine */ }
  const st = (j?.grade ?? j)?.status;
  if (st && st !== "approved") throw new Error(`crop ${c.side}: admin shows "${st}" after approve`);
  return true;
}
