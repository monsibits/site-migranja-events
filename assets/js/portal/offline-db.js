import { formatDateTime as sharedDateTime } from "../format.js";
const DB_PREFIX = "mg_event_mode_v2_";
const DB_VERSION = 1;
const APP_VERSION = "v2.0-preview";

// After sign-out, background refreshes must not recreate the signed-out user's database.
const clearedUsers = new Set();
const pendingOpens = new Map();

export function enableUserOfflineData(userId) {
  if (userId) clearedUsers.delete(String(userId));
}

function openUserDb(userId) {
  const uid = String(userId || "anon");
  if (clearedUsers.has(uid)) return Promise.resolve(null);
  const opening = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return resolve(null);
    const req = indexedDB.open(`${DB_PREFIX}${uid}`, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
      if (!db.objectStoreNames.contains("bundles")) db.createObjectStore("bundles", { keyPath: "key" });
      if (!db.objectStoreNames.contains("queue")) db.createObjectStore("queue", { keyPath: "client_uuid" });
    };
    req.onsuccess = () => {
      const db = req.result;
      if (clearedUsers.has(uid)) {
        db.close();
        resolve(null);
        return;
      }
      // Close this connection if another action deletes the database.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
  if (!pendingOpens.has(uid)) pendingOpens.set(uid, new Set());
  pendingOpens.get(uid).add(opening);
  opening.finally(() => pendingOpens.get(uid)?.delete(opening)).catch(() => {});
  return opening;
}

export function suspendUserOfflineRefresh() {
  window.dispatchEvent(new CustomEvent("mg-signing-out"));
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function reqPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function newUuid() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return `op-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

export function getDeviceId() {
  const key = "mg_portal_device_id";
  let id = "";
  try { id = localStorage.getItem(key) || ""; } catch {}
  if (!id) {
    id = `ipad-${newUuid().slice(0, 12)}`;
    try { localStorage.setItem(key, id); } catch {}
  }
  return id;
}

export function getDeviceName() {
  try { return localStorage.getItem("mg_portal_device_name") || "Mi Granja iPad"; } catch { return "Mi Granja iPad"; }
}

export function setDeviceName(name) {
  const clean = String(name || "").trim().slice(0, 80) || "Mi Granja iPad";
  try { localStorage.setItem("mg_portal_device_name", clean); } catch {}
  return clean;
}

function withoutPaymentProofs(bundle) {
  if (!bundle || !Array.isArray(bundle.events)) return bundle;
  const clean = (list) => (list || []).filter((a) => !a || a.entity !== "payment_proof");
  return {
    ...bundle,
    events: bundle.events.map((b) => ({
      ...b,
      attachments: clean(b.attachments),
      incidents: (b.incidents || []).map((i) => ({ ...i, attachments: clean(i.attachments) })),
      checklists: (b.checklists || []).map((c) => ({
        ...c,
        attachments: clean(c.attachments),
        items: (c.items || []).map((it) => ({ ...it, attachments: clean(it.attachments) }))
      }))
    }))
  };
}

export async function saveOfflineBundle(userId, bundle) {
  const db = await openUserDb(userId);
  if (!db) return;
  const tx = db.transaction("bundles", "readwrite");
  tx.objectStore("bundles").put({ key: "latest", bundle: withoutPaymentProofs(bundle), saved_at: new Date().toISOString() });
  await txDone(tx);
  db.close();
}

export async function getOfflineBundle(userId) {
  const db = await openUserDb(userId);
  if (!db) return null;
  const tx = db.transaction("bundles", "readonly");
  const row = await reqPromise(tx.objectStore("bundles").get("latest"));
  db.close();
  return row ? withoutPaymentProofs(row.bundle) : null;
}

export async function savePosBundle(userId, bundle) {
  const db = await openUserDb(userId);
  if (!db) return;
  const tx = db.transaction("bundles", "readwrite");
  tx.objectStore("bundles").put({ key: "pos", bundle, saved_at: new Date().toISOString() });
  await txDone(tx);
  db.close();
}

export async function getPosBundle(userId) {
  const db = await openUserDb(userId);
  if (!db) return null;
  const tx = db.transaction("bundles", "readonly");
  const row = await reqPromise(tx.objectStore("bundles").get("pos"));
  db.close();
  return row ? row.bundle : null;
}

let lastSeq = 0;
function nextSeq() {
  const now = Date.now() * 1000 + Math.floor(Math.random() * 1000);
  lastSeq = Math.max(now, lastSeq + 1);
  return lastSeq;
}

export async function enqueueOp(userId, entity, payload, clientUuid = null) {
  const uuid = clientUuid || newUuid();
  const db = await openUserDb(userId);
  const op = {
    client_uuid: uuid,
    entity,
    payload: { ...payload, client_uuid: uuid },
    created_at: new Date().toISOString(),
    // Keeps queue order even when two entries share the same millisecond.
    seq: nextSeq(),
    retries: 0,
    status: "pending"
  };
  if (!db) return { client_uuid: uuid, pendingCount: 0, op };
  const tx = db.transaction("queue", "readwrite");
  tx.objectStore("queue").put(op);
  await txDone(tx);
  const pendingCount = await getPendingCount(userId);
  db.close();
  notifyQueueChanged({ queued: uuid });
  return { client_uuid: uuid, pendingCount, op };
}

export async function getPendingOps(userId) {
  const db = await openUserDb(userId);
  if (!db) return [];
  const tx = db.transaction("queue", "readonly");
  const rows = (await reqPromise(tx.objectStore("queue").getAll())) || [];
  db.close();
  return rows.sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0)
    || String(a.created_at || "").localeCompare(String(b.created_at || "")));
}

// Changes still waiting to sync. Changes the server rejected are kept separately as failed.
export async function getQueuedOps(userId) {
  return (await getPendingOps(userId)).filter((op) => op.status !== "failed");
}

export async function getFailedOps(userId) {
  return (await getPendingOps(userId)).filter((op) => op.status === "failed");
}

export async function getPendingCount(userId) {
  const ops = await getQueuedOps(userId);
  return ops.length;
}

export async function discardOp(userId, clientUuid) {
  const db = await openUserDb(userId);
  if (!db) return;
  const tx = db.transaction("queue", "readwrite");
  tx.objectStore("queue").delete(clientUuid);
  await txDone(tx);
  db.close();
}

// Tell the page that the queue changed (after a sync, a discard, or a new entry).
function notifyQueueChanged(detail) {
  try {
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(new CustomEvent("mg-sync-changed", { detail: detail || {} }));
    }
  } catch {}
}

// 401 (sign in again), 403 from a device check, 408/425/429 and 5xx can succeed later.
function isPermanentRejection(result) {
  const status = Number(result && result.status);
  if (!status) return false;
  if (result && result.code === "device_revoked") return false;
  // 409: the photo's incident or item has not synced yet; try again on the next sync.
  if (status === 401 || status === 408 || status === 409 || status === 425 || status === 429) return false;
  return status >= 400 && status < 500;
}

export async function getLastSyncAt(userId) {
  const db = await openUserDb(userId);
  if (!db) return "";
  const tx = db.transaction("meta", "readonly");
  const row = await reqPromise(tx.objectStore("meta").get("last_sync_at"));
  db.close();
  return row ? row.value : "";
}

async function setLastSyncAt(userId, iso) {
  const db = await openUserDb(userId);
  if (!db) return;
  const tx = db.transaction("meta", "readwrite");
  tx.objectStore("meta").put({ key: "last_sync_at", value: iso });
  await txDone(tx);
  db.close();
}

let syncInFlight = null;

// Replace a downloaded bundle with the current server copy, so events the person
// is no longer assigned to, and any stored payment proofs, are removed.
async function refreshStoredBundle(userId, apiFn) {
  try {
    const saved = await getOfflineBundle(userId);
    if (!saved) return;
    const fresh = await apiFn("/api/event-mode/offline-bundle");
    if (fresh && Array.isArray(fresh.events)) await saveOfflineBundle(userId, fresh);
  } catch {}
}

export async function flushSyncQueue(userId, apiFn) {
  if (!userId || (typeof navigator !== "undefined" && navigator.onLine === false)) {
    return { synced: 0, pending: await getPendingCount(userId), offline: true };
  }
  if (syncInFlight) return syncInFlight;
  syncInFlight = (async () => {
    const ops = await getQueuedOps(userId);
    const device_id = getDeviceId();
    const device_name = getDeviceName();
    if (!ops.length) {
      try {
        await apiFn("/api/devices/register", {
          method: "POST",
          body: { device_id, device_name, app_version: APP_VERSION, pending_count: 0 }
        });
      } catch {}
      await refreshStoredBundle(userId, apiFn);
      return { synced: 0, pending: 0, offline: false };
    }
    const p2Ops = ops.filter((o) => o.entity === "pos_sale" || o.entity === "stock_count");
    const emOps = ops.filter((o) => o.entity !== "pos_sale" && o.entity !== "stock_count");
    const results = [];
    let res = { synced_at: new Date().toISOString() };
    if (emOps.length) {
      res = await apiFn("/api/sync", {
        method: "POST",
        body: {
          device_id,
          device_name,
          app_version: APP_VERSION,
          ops: emOps.map((o) => ({ client_uuid: o.client_uuid, entity: o.entity, payload: o.payload, created_at: o.created_at }))
        }
      });
      results.push(...((res && res.results) || []));
    }
    for (const o of p2Ops) {
      const endpoint = o.entity === "pos_sale" ? "/api/pos/sales" : "/api/stock-counts";
      const body = { ...(o.payload || {}), uuid: o.payload?.uuid || o.client_uuid, device_id, device_name, offline: true, client_created_at: o.payload?.client_created_at || o.created_at };
      delete body.client_uuid;
      try {
        const out = await apiFn(endpoint, { method: "POST", body });
        results.push({ client_uuid: o.client_uuid, ok: true, result: out });
      } catch (err) {
        results.push({
          client_uuid: o.client_uuid,
          ok: false,
          status: err && err.status ? err.status : 0,
          code: err && err.code ? err.code : "",
          error: (err && err.message) || "Could not sync this item."
        });
      }
    }
    const byUuid = new Map(results.map((r) => [r.client_uuid, r]));
    const doneUuids = new Set(results.filter((r) => r.ok).map((r) => r.client_uuid));
    let failedNow = 0;
    let expiredNow = 0;
    const db = await openUserDb(userId);
    if (db) {
      const tx = db.transaction("queue", "readwrite");
      const store = tx.objectStore("queue");
      for (const op of ops) {
        const result = byUuid.get(op.client_uuid);
        const expired = Boolean(result && result.ok && result.result && result.result.skip_reason === "expired");
        if (expired) {
          expiredNow += 1;
          const changedAt = result.result.changed_at || op.created_at;
          store.put({ ...op, status: "failed", skipped: true, skip_reason: "expired",
            error: `This change from ${sharedDateTime(changedAt)} is older than 30 days and was not applied.`,
            failed_at: new Date().toISOString() });
        } else if (doneUuids.has(op.client_uuid)) store.delete(op.client_uuid);
        else if (result && isPermanentRejection(result)) {
          failedNow += 1;
          store.put({ ...op, status: "failed", failed_status: Number(result.status), error: result.error || "The server rejected this change.", failed_at: new Date().toISOString() });
        } else store.put({ ...op, retries: (op.retries || 0) + 1 });
      }
      await txDone(tx);
      db.close();
    }
    const syncedAt = (res && res.synced_at) || new Date().toISOString();
    await setLastSyncAt(userId, syncedAt);
    await refreshStoredBundle(userId, apiFn);
    const pending = await getPendingCount(userId);
    const failed = (await getFailedOps(userId)).length;
    const summary = { synced: doneUuids.size - expiredNow, pending, failed, failedNow, expiredNow, results, synced_at: syncedAt, offline: false };
    notifyQueueChanged(summary);
    return summary;
  })();
  try {
    return await syncInFlight;
  } finally {
    syncInFlight = null;
  }
}

export async function clearUserOfflineData(userId) {
  if (!userId || typeof indexedDB === "undefined") return;
  const uid = String(userId);
  clearedUsers.add(uid);
  await Promise.allSettled([...(pendingOpens.get(uid) || [])]);
  await new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(`${DB_PREFIX}${uid}`);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    // Existing connections close on versionchange. Do not wait indefinitely.
    let timer = null;
    req.onblocked = () => { timer = setTimeout(resolve, 1000); };
    req.addEventListener?.("success", () => clearTimeout(timer));
  });
}

export async function shrinkPhotoFile(file, maxSide = 1600, quality = 0.82) {
  const mime = String(file && file.type || "").toLowerCase();
  if (!["image/jpeg", "image/png", "image/webp"].includes(mime)) {
    throw new Error("Please select a JPEG, PNG, or WebP photo.");
  }
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read photo file."));
    reader.readAsDataURL(file);
  });
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Could not decode photo."));
    el.src = dataUrl;
  });
  const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
  const w = Math.max(1, Math.round((img.width || 1) * scale));
  const h = Math.max(1, Math.round((img.height || 1) * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx2d = canvas.getContext("2d");
  ctx2d.drawImage(img, 0, 0, w, h);
  const outUrl = canvas.toDataURL("image/jpeg", quality);
  const base64 = outUrl.replace(/^data:image\/jpeg;base64,/, "");
  const bytes = Math.floor((base64.length * 3) / 4);
  if (bytes > 5 * 1024 * 1024) {
    throw new Error("Photo is still larger than 5 MB after resizing.");
  }
  return {
    mime: "image/jpeg",
    filename: (file.name || "photo.jpg").replace(/\.[^.]+$/, "") + ".jpg",
    data_base64: base64,
    bytes,
    taken_at: new Date().toISOString()
  };
}

// Downloaded operational reports. The caller removes all financial data before saving.
export async function saveOfflineReport(userId, eventId, report) {
  const db = await openUserDb(userId);
  if (!db) throw new Error("This device could not save the report.");
  const { finances, ...operational } = report;
  const savedAt = new Date().toISOString();
  const tx = db.transaction("bundles", "readwrite");
  tx.objectStore("bundles").put({ key: `post-event-report:${eventId}`, report: operational, saved_at: savedAt });
  await txDone(tx);
  db.close();
  return savedAt;
}

export async function getOfflineReport(userId, eventId) {
  const db = await openUserDb(userId);
  if (!db) return null;
  const tx = db.transaction("bundles", "readonly");
  const row = await reqPromise(tx.objectStore("bundles").get(`post-event-report:${eventId}`));
  db.close();
  return row || null;
}

export async function deleteOfflineReport(userId, eventId) {
  const db = await openUserDb(userId);
  if (!db) return;
  const tx = db.transaction("bundles", "readwrite");
  tx.objectStore("bundles").delete(`post-event-report:${eventId}`);
  await txDone(tx);
  db.close();
}
