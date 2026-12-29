const DB_PREFIX = "mg_event_mode_v2_";
const DB_VERSION = 1;
const APP_VERSION = "v2.0-preview";

function openUserDb(userId) {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return resolve(null);
    const req = indexedDB.open(`${DB_PREFIX}${String(userId || "anon")}`, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
      if (!db.objectStoreNames.contains("bundles")) db.createObjectStore("bundles", { keyPath: "key" });
      if (!db.objectStoreNames.contains("queue")) db.createObjectStore("queue", { keyPath: "client_uuid" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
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

export async function saveOfflineBundle(userId, bundle) {
  const db = await openUserDb(userId);
  if (!db) return;
  const tx = db.transaction("bundles", "readwrite");
  tx.objectStore("bundles").put({ key: "latest", bundle, saved_at: new Date().toISOString() });
  await txDone(tx);
  db.close();
}

export async function getOfflineBundle(userId) {
  const db = await openUserDb(userId);
  if (!db) return null;
  const tx = db.transaction("bundles", "readonly");
  const row = await reqPromise(tx.objectStore("bundles").get("latest"));
  db.close();
  return row ? row.bundle : null;
}

export async function enqueueOp(userId, entity, payload, clientUuid = null) {
  const uuid = clientUuid || newUuid();
  const db = await openUserDb(userId);
  const op = {
    client_uuid: uuid,
    entity,
    payload: { ...payload, client_uuid: uuid },
    created_at: new Date().toISOString(),
    retries: 0
  };
  if (!db) return { client_uuid: uuid, pendingCount: 0, op };
  const tx = db.transaction("queue", "readwrite");
  tx.objectStore("queue").put(op);
  await txDone(tx);
  const pendingCount = await getPendingCount(userId);
  db.close();
  return { client_uuid: uuid, pendingCount, op };
}

export async function getPendingOps(userId) {
  const db = await openUserDb(userId);
  if (!db) return [];
  const tx = db.transaction("queue", "readonly");
  const rows = (await reqPromise(tx.objectStore("queue").getAll())) || [];
  db.close();
  return rows.sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")));
}

export async function getPendingCount(userId) {
  const ops = await getPendingOps(userId);
  return ops.length;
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

export async function flushSyncQueue(userId, apiFn) {
  if (!userId || (typeof navigator !== "undefined" && navigator.onLine === false)) {
    return { synced: 0, pending: await getPendingCount(userId), offline: true };
  }
  if (syncInFlight) return syncInFlight;
  syncInFlight = (async () => {
    const ops = await getPendingOps(userId);
    const device_id = getDeviceId();
    const device_name = getDeviceName();
    if (!ops.length) {
      try {
        await apiFn("/api/devices/register", {
          method: "POST",
          body: { device_id, device_name, app_version: APP_VERSION, pending_count: 0 }
        });
      } catch {}
      return { synced: 0, pending: 0, offline: false };
    }
    const res = await apiFn("/api/sync", {
      method: "POST",
      body: {
        device_id,
        device_name,
        app_version: APP_VERSION,
        ops: ops.map((o) => ({ client_uuid: o.client_uuid, entity: o.entity, payload: o.payload }))
      }
    });
    const results = (res && res.results) || [];
    const doneUuids = new Set(results.filter((r) => r.ok).map((r) => r.client_uuid));
    const db = await openUserDb(userId);
    if (db) {
      const tx = db.transaction("queue", "readwrite");
      const store = tx.objectStore("queue");
      for (const op of ops) {
        if (doneUuids.has(op.client_uuid)) store.delete(op.client_uuid);
        else store.put({ ...op, retries: (op.retries || 0) + 1 });
      }
      await txDone(tx);
      db.close();
    }
    const syncedAt = (res && res.synced_at) || new Date().toISOString();
    await setLastSyncAt(userId, syncedAt);
    const pending = await getPendingCount(userId);
    return { synced: doneUuids.size, pending, results, synced_at: syncedAt, offline: false };
  })();
  try {
    return await syncInFlight;
  } finally {
    syncInFlight = null;
  }
}

export async function clearUserOfflineData(userId) {
  if (!userId || typeof indexedDB === "undefined") return;
  await new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(`${DB_PREFIX}${String(userId)}`);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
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
