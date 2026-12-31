import { formatStatus } from "../format.js";
import { api, escapeHtml as esc, fetchAuthBlobUrl, formatDate, formatDateTime } from "./api.js";
import {
  enqueueOp,
  flushSyncQueue,
  getDeviceId,
  getDeviceName,
  newUuid,
  getLastSyncAt,
  getOfflineBundle,
  getPendingCount,
  discardOp,
  getFailedOps,
  getPendingOps,
  getQueuedOps,
  saveOfflineBundle,
  setDeviceName,
  shrinkPhotoFile
} from "./offline-db.js";
import { confirmAction, openModal, showToast } from "./modules.js";

function routeParams() {
  return new URLSearchParams((window.location.hash.split("?")[1]) || "");
}

function isSupervisor(user) {
  return Boolean(user && (user.role === "owner" || user.role === "admin"));
}

function storageLabel(backend) {
  return backend === "gdrive"
    ? "Google Drive"
    : "Preview D1 storage (Google Drive ready once credentials are added)";
}

async function syncBannerHtml(userId, backend) {
  const pending = await getPendingCount(userId);
  const failedOps = await getFailedOps(userId);
  const lastSync = await getLastSyncAt(userId);
  const online = typeof navigator === "undefined" ? true : navigator.onLine !== false;
  const deviceName = getDeviceName();
  const statusText = pending > 0
    ? `Saved on this iPad · ${pending} waiting to sync`
    : failedOps.some((op) => op.skipped)
      ? "Some older changes were skipped · review below"
      : lastSync
      ? `All synced · Last sync ${formatDateTime(lastSync)}`
      : "Ready for event day";
  return `
    <div class="portal-card em-sync-bar" data-em-sync-bar>
      <div class="em-sync-bar__info">
        <span class="chip ${online ? "chip-confirmed" : "chip-pending"}">${online ? "Online" : "Offline"}</span>
        <strong data-em-sync-status>${esc(statusText)}</strong>
        <span class="muted tiny">Device: ${esc(deviceName)}</span>
      </div>
      <div class="em-sync-bar__actions">
        <button class="btn btn-solid em-btn" type="button" data-em-download>Download for offline</button>
        <button class="btn btn-ghost em-btn" type="button" data-em-sync-now>Sync now${pending ? ` (${pending})` : ""}</button>
        <button class="btn btn-ghost em-btn" type="button" data-em-rename-device>Rename iPad</button>
      </div>
      ${failedOps.length ? `<div class="em-failed" data-em-failed>
        <p><strong data-em-failed-title>${failedSummary(failedOps)}</strong> These changes will not be retried. Review them before removing them from this iPad.</p>
        <ul class="em-failed__list">
          ${failedOps.map((op) => `<li${op.skipped ? " data-em-skipped" : ""}>
            <span>${esc(describeOp(op))}${op.skipped && op.payload && op.payload.note ? `: ${esc(op.payload.note)}` : ""}</span>
            <span class="muted">${esc(op.error || "Rejected")}${op.failed_status ? ` (${esc(op.failed_status)})` : ""}</span>
            <button class="btn btn-ghost em-btn" type="button" data-em-discard="${esc(op.client_uuid)}">Discard</button>
          </li>`).join("")}
        </ul>
      </div>` : ""}
      ${backend ? `<p class="muted tiny em-sync-bar__meta">Photo storage: ${esc(storageLabel(backend))}</p>` : ""}
    </div>
  `;
}

function failedSummary(ops) {
  const skipped = ops.filter((op) => op.skipped).length;
  const rejected = ops.length - skipped;
  return [
    rejected ? `${rejected} change(s) were rejected by the server.` : "",
    skipped ? `${skipped} older change(s) were skipped.` : ""
  ].filter(Boolean).join(" ");
}

function describeOp(op) {
  const p = (op && op.payload) || {};
  switch (op.entity) {
    case "checklist_item": return p.done !== undefined ? `Checklist item ${Number(p.done) ? "ticked" : "unticked"}` : "Checklist item note";
    case "checklist_run": return "New checklist round";
    case "run_sheet_step": return p.id ? (p.status ? `Run sheet step marked ${p.status}` : "Run sheet step change") : `New run sheet step${p.title ? `: ${p.title}` : ""}`;
    case "incident": return p.id ? "Incident update" : `New incident${p.detail ? `: ${String(p.detail).slice(0, 60)}` : ""}`;
    case "arrival": return p.id ? "Arrival marked" : `New arrival${p.name ? `: ${p.name}` : ""}`;
    case "attachment": return "Photo upload";
    default: return op.entity || "Change";
  }
}

function bindSyncBar(main, user, reloadFn) {
  main.querySelectorAll("[data-em-discard]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const ok = await confirmAction("Discard this change?", "This removes the rejected change from this iPad. It will not be sent to the server.", "Discard");
      if (!ok) return;
      await discardOp(user.id, btn.dataset.emDiscard);
      showToast("Rejected change discarded.");
      await reloadFn();
    });
  });
  main.querySelector("[data-em-download]")?.addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true;
    try {
      const bundle = await api("/api/event-mode/offline-bundle");
      await saveOfflineBundle(user.id, bundle);
      showToast(`Downloaded ${(bundle.events || []).length} event(s) for offline use.`);
      await reloadFn();
    } catch (err) {
      await openModal({ title: "Offline download failed", message: err.message, confirmLabel: "OK", cancelLabel: "Close" });
    } finally {
      btn.disabled = false;
    }
  });
  main.querySelector("[data-em-sync-now]")?.addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true;
    try {
      const res = await flushSyncQueue(user.id, api);
      if (res.offline) showToast("Offline — queued changes stay saved on this iPad.");
      else if (res.expiredNow) showToast(`${res.expiredNow} older change(s) were skipped. See the list on this iPad.`);
      else showToast(res.synced ? `Synced ${res.synced} item(s).` : "Everything is already synced.");
      await reloadFn();
    } catch (err) {
      await openModal({ title: "Sync error", message: err.message, confirmLabel: "OK", cancelLabel: "Close" });
    } finally {
      btn.disabled = false;
    }
  });
  main.querySelector("[data-em-rename-device]")?.addEventListener("click", async () => {
    const values = await openModal({
      title: "Name this iPad",
      message: "Shown on the Owner's Devices screen so you can tell iPad 1 and iPad 2 apart.",
      confirmLabel: "Save name",
      fields: [{ name: "name", label: "Device name", value: getDeviceName(), required: true }]
    });
    if (!values) return;
    const next = setDeviceName(values.name);
    try {
      await api("/api/devices/register", {
        method: "POST",
        body: { device_id: getDeviceId(), device_name: next, pending_count: await getPendingCount(user.id) }
      });
    } catch {}
    showToast(`Device named "${next}".`);
    await reloadFn();
  });
}

async function queueAndTrySync(user, entity, payload, clientUuid = null) {
  const queued = await enqueueOp(user.id, entity, { ...payload, device_id: getDeviceId() }, clientUuid);
  if (typeof navigator !== "undefined" && navigator.onLine !== false) {
    try {
      const res = await flushSyncQueue(user.id, api);
      const itemRes = (res.results || []).find((r) => r.client_uuid === queued.client_uuid);
      if (itemRes && !itemRes.ok) {
        const status = Number(itemRes.status) || 0;
        const permanent = status >= 400 && status < 500 && ![401, 408, 425, 429].includes(status);
        // A change the server refused is not kept as a hidden failed entry when the user is right here.
        if (permanent) await discardOp(user.id, queued.client_uuid);
        throw new Error(itemRes.error || "Could not save change.");
      }
      return { synced: true, pendingCount: res.pending, result: itemRes && itemRes.result };
    } catch (err) {
      if (err && err.code === "network") {
        return { synced: false, pendingCount: queued.pendingCount };
      }
      throw err;
    }
  }
  return { synced: false, pendingCount: queued.pendingCount };
}

function hydratePrivateImages(root) {
  root.querySelectorAll("img[data-auth-src]").forEach(async (img) => {
    const path = img.getAttribute("data-auth-src");
    if (!path) return;
    try {
      const url = await fetchAuthBlobUrl(path);
      img.src = url;
      img.hidden = false;
    } catch {
      img.alt = "Photo unavailable offline";
    }
  });
}


// F8: show changes that are saved on this iPad but not synced yet on top of the downloaded copy.
function overlayQueuedOps(data, ops, user) {
  if (!data || !ops || !ops.length) return data;
  const out = JSON.parse(JSON.stringify(data));
  out.run_sheet = out.run_sheet || [];
  out.checklists = out.checklists || [];
  out.incidents = out.incidents || [];
  out.arrivals = out.arrivals || [];
  out.attachments = out.attachments || [];
  const who = (user && user.name) || "staff";
  const findItem = (id) => {
    for (const c of out.checklists) {
      const it = (c.items || []).find((i) => i.id === id);
      if (it) return it;
    }
    return null;
  };
  const localPhoto = (p, target) => ({
    id: `local:${p.client_uuid || ""}`,
    local: true,
    entity: target.entity,
    entity_id: target.entity_id,
    filename: p.filename || "Photo",
    mime: p.mime || "image/jpeg",
    data_url: p.data_base64 ? `data:${p.mime || "image/jpeg"};base64,${p.data_base64}` : "",
    uploaded_by_name: who,
    taken_at: p.taken_at || null
  });
  for (const op of ops) {
    const p = op.payload || {};
    const at = op.created_at || null;
    if (op.entity === "checklist_run") {
      if (out.checklists.some((c) => c.client_uuid === op.client_uuid)) continue;
      const tpl = (data.templates || []).find((t) => t.id === p.template_id);
      const phase = p.phase || "walkaround";
      const round = out.checklists.filter((c) => (c.phase || c.kind) === phase).length + 1;
      out.checklists.unshift({
        id: `local:${op.client_uuid}`,
        client_uuid: op.client_uuid,
        local: true,
        event_id: p.event_id,
        phase,
        kind: phase,
        round_no: round,
        title: `${tpl ? tpl.name : phase} · Round ${round} (waiting to sync)`,
        items: ((tpl && tpl.items) || []).map((it, i) => ({ id: `local:${op.client_uuid}:${i}`, label: it.label, done: 0, requires_photo: it.requires_photo || 0, sort_order: i + 1, attachments: [] }))
      });
    } else if (op.entity === "checklist_item") {
      const it = findItem(p.id);
      if (!it) continue;
      if (p.done !== undefined) {
        it.done = p.done ? 1 : 0;
        it.done_at = it.done ? (p.done_at || at) : null;
        it.done_by_name = it.done ? who : null;
      }
      const note = p.note !== undefined ? p.note : p.notes;
      if (note !== undefined) it.notes = note;
      it.pending_sync = true;
    } else if (op.entity === "run_sheet_step") {
      if (p.id) {
        const st = out.run_sheet.find((x) => x.id === p.id);
        if (!st) continue;
        for (const k of ["title", "time", "owner", "notes"]) if (p[k] !== undefined) st[k] = p[k];
        if (p.status !== undefined) {
          st.status = p.status;
          st.done_at = p.status === "done" || p.status === "delayed" ? (p.done_at || at) : null;
          st.done_by_name = st.done_at ? who : null;
        }
        st.pending_sync = true;
      } else if (!out.run_sheet.some((x) => x.client_uuid === op.client_uuid)) {
        out.run_sheet.push({
          id: `local:${op.client_uuid}`, client_uuid: op.client_uuid, local: true,
          time: p.time || "", title: p.title || "", owner: p.owner || "", notes: p.notes || "",
          status: p.status || "pending", sort_order: 9999
        });
      }
    } else if (op.entity === "incident") {
      if (p.id) {
        const inc = out.incidents.find((x) => x.id === p.id || x.client_uuid === p.id);
        if (!inc) continue;
        if (p.status !== undefined) {
          inc.status = p.status;
          if (p.status === "resolved") { inc.resolved_at = inc.resolved_at || at; inc.resolved_by_name = who; }
        }
        if (p.resolution_notes !== undefined) inc.resolution_notes = p.resolution_notes;
        inc.pending_sync = true;
      } else if (!out.incidents.some((x) => x.client_uuid === op.client_uuid)) {
        out.incidents.unshift({
          id: `client:${op.client_uuid}`, client_uuid: op.client_uuid, local: true,
          type: p.type || "other", severity: p.severity || "medium", detail: p.detail || "",
          status: "open", reported_by_name: who, created_at: at, attachments: []
        });
      }
    } else if (op.entity === "arrival") {
      if (p.id) {
        const a = out.arrivals.find((x) => x.id === p.id || x.client_uuid === p.id);
        if (!a) continue;
        if (p.arrived === false) { a.arrived_at = null; a.arrived_by_name = null; }
        else { a.arrived_at = p.arrived_at || a.arrived_at || at; a.arrived_by_name = who; }
        if (p.notes !== undefined) a.notes = p.notes;
        a.pending_sync = true;
      } else if (!out.arrivals.some((x) => x.client_uuid === op.client_uuid)) {
        out.arrivals.push({
          id: `client:${op.client_uuid}`, client_uuid: op.client_uuid, local: true,
          kind: p.kind || "supplier", name: p.name || "", expected_at: p.expected_at || "", notes: p.notes || "",
          arrived_at: p.arrived ? (p.arrived_at || at) : null
        });
      }
    } else if (op.entity === "attachment") {
      if (out.attachments.some((a) => a.id === `local:${op.client_uuid}`)) continue;
      const photo = localPhoto({ ...p, client_uuid: op.client_uuid }, { entity: p.entity, entity_id: p.entity_id });
      out.attachments.unshift(photo);
      if (p.entity === "checklist_item") {
        const it = findItem(p.entity_id);
        if (it) it.attachments = [...(it.attachments || []), photo];
      } else if (p.entity === "incident") {
        const inc = out.incidents.find((x) => x.id === p.entity_id || `client:${x.client_uuid}` === p.entity_id);
        if (inc) inc.attachments = [...(inc.attachments || []), photo];
      }
    }
  }
  return out;
}

function photoSrcAttr(a, alt) {
  if (a && a.local) return a.data_url ? `src="${a.data_url}"` : `alt="${esc(alt)}" hidden`;
  return `data-auth-src="/api/attachments/${encodeURIComponent(a.id)}/file" alt="${esc(alt)}" hidden`;
}

async function loadEventViewData(userId, eventId) {
  try {
    const live = await api(`/api/event-mode/event/${encodeURIComponent(eventId)}`);
    return { data: live, offline: false };
  } catch {
    const cached = await getOfflineBundle(userId);
    const match = cached && (cached.events || []).find((b) => b.event && b.event.id === eventId);
    if (match) {
      return { data: { ...match, templates: cached.templates || [], storage_backend: cached.storage_backend }, offline: true };
    }
    throw new Error("This event is not downloaded for offline use yet.");
  }
}

let currentEventModeUser = null;

export async function viewEventMode(main, user) {
  currentEventModeUser = user;
  const params = routeParams();
  const eventId = params.get("event") || "";
  const section = params.get("section") || "runsheet";
  const showAll = params.get("all") === "1";

  // Auto-flush queue on open when online
  if (typeof navigator === "undefined" || navigator.onLine !== false) {
    flushSyncQueue(user.id, api).catch(() => {});
  }

  if (eventId) {
    await renderEventWorkspace(main, user, eventId, section);
    return;
  }

  let homeData = null;
  let offline = false;
  try {
    homeData = await api(`/api/event-mode/home${showAll ? "?all=1" : ""}`);
  } catch {
    const cached = await getOfflineBundle(user.id);
    if (cached) {
      offline = true;
      homeData = {
        today: cached.today,
        tomorrow: cached.tomorrow,
        storage_backend: cached.storage_backend,
        events: (cached.events || []).map((b) => ({
          ...b.event,
          counts: {
            run_steps: (b.run_sheet || []).length,
            run_done: (b.run_sheet || []).filter((s) => s.status === "done").length,
            walkarounds: (b.checklists || []).filter((c) => c.phase === "walkaround").length,
            open_incidents: (b.incidents || []).filter((i) => i.status === "open").length,
            arrivals_total: (b.arrivals || []).length,
            arrivals_done: (b.arrivals || []).filter((a) => a.arrived_at).length,
            photos: (b.attachments || []).length
          }
        }))
      };
    } else {
      main.innerHTML = `<div class="portal-card"><h1>Event Mode offline</h1><p class="muted">No downloaded events on this iPad yet. Connect once and tap "Download for offline".</p></div>`;
      return;
    }
  }

  const banner = await syncBannerHtml(user.id, user.role === "staff" ? null : homeData.storage_backend);
  const events = homeData.events || [];
  main.innerHTML = `
    <div class="page-head">
      <div>
        <p class="kicker">iPad Event Mode${offline ? " · Offline cache" : ""}</p>
        <h1>Today &amp; Tomorrow</h1>
        <p class="muted">${esc(formatDate(homeData.today, { month: "short", weekday: "short" }))} – ${esc(formatDate(homeData.tomorrow, { month: "short", weekday: "short" }))}</p>
      </div>
      <div class="row-actions">
        <a class="btn btn-ghost em-btn" href="#/event-mode${showAll ? "" : "?all=1"}">${showAll ? "Today &amp; tomorrow only" : "Show all upcoming"}</a>
      </div>
    </div>
    ${banner}
    ${events.length ? `<div class="card-grid cols-2 em-event-grid">
      ${events.map((ev) => {
        const c = ev.counts || {};
        return `
        <article class="portal-card em-event-card">
          <p class="kicker">${esc(formatDate(ev.date, { month: "short", weekday: "short" }))} · ${esc(ev.venue || "Venue TBD")}</p>
          <h2>${esc(ev.title || ev.client || "Event")}</h2>
          <p class="muted">${esc(ev.type ? formatStatus(ev.type) : "Event")} · ${esc(ev.pax ?? "—")} pax${ev.coordinator_name ? ` · Coord: ${esc(ev.coordinator_name)}` : ""}</p>
          <div class="em-pills">
            <span class="chip">Run sheet ${c.run_done || 0}/${c.run_steps || 0}</span>
            <span class="chip">Walkarounds ${c.walkarounds || 0}</span>
            <span class="chip">Arrivals ${c.arrivals_done || 0}/${c.arrivals_total || 0}</span>
            <span class="chip ${c.open_incidents ? "chip-pending" : ""}">Incidents ${c.open_incidents || 0}</span>
            <span class="chip">Photos ${c.photos || 0}</span>
          </div>
          <div class="em-card-actions">
            <a class="btn btn-solid em-btn" href="#/event-mode?event=${encodeURIComponent(ev.id)}&section=runsheet">Run sheet</a>
            <a class="btn btn-ghost em-btn" href="#/event-mode?event=${encodeURIComponent(ev.id)}&section=walkaround">Walkaround</a>
            <a class="btn btn-ghost em-btn" href="#/event-mode?event=${encodeURIComponent(ev.id)}&section=turnover">Turnover</a>
            <a class="btn btn-ghost em-btn" href="#/event-mode?event=${encodeURIComponent(ev.id)}&section=incidents">Incident</a>
            <a class="btn btn-ghost em-btn" href="#/event-mode?event=${encodeURIComponent(ev.id)}&section=arrivals">Arrivals</a>
            <a class="btn btn-ghost em-btn" href="#/event-mode?event=${encodeURIComponent(ev.id)}&section=photos">Photos</a>
          </div>
        </article>`;
      }).join("")}
    </div>` : `<article class="portal-card"><h2>No events for today or tomorrow</h2><p class="muted">Tap "Show all upcoming" to view future events.</p></article>`}
  `;
  bindSyncBar(main, user, () => viewEventMode(main, user));
}

async function renderEventWorkspace(main, user, eventId, section) {
  const loaded = await loadEventViewData(user.id, eventId);
  const offline = loaded.offline;
  const queuedOps = await getQueuedOps(user.id);
  const data = overlayQueuedOps(loaded.data, queuedOps, user);
  const ev = data.event;
  const details = data.details || {};
  const banner = await syncBannerHtml(user.id, user.role === "staff" ? null : data.storage_backend);
  const pendingOps = await getPendingOps(user.id);
  const tabs = [
    ["runsheet", "Run sheet"],
    ["walkaround", "Walkaround"],
    ["turnover", "Turnover"],
    ["incidents", `Incident (${(data.incidents || []).filter((i) => i.status === "open").length})`],
    ["arrivals", `Arrivals (${(data.arrivals || []).filter((a) => a.arrived_at).length}/${(data.arrivals || []).length})`],
    ["photos", `Photos (${(data.attachments || []).length})`]
  ];

  main.innerHTML = `
    <div class="page-head">
      <div>
        <p class="kicker"><a href="#/event-mode">← Event Mode</a> · ${esc(formatDate(ev.date, { month: "short", weekday: "short" }))} · ${esc(ev.venue || "")}${offline ? " · Offline" : ""}</p>
        <h1>${esc(ev.title || ev.client || "Event")}</h1>
        <p class="muted">${esc(ev.pax ?? "—")} pax${ev.coordinator_name ? ` · Coordinator: ${esc(ev.coordinator_name)}` : ""}${ev.client_contact ? ` · Contact: ${esc(ev.client_contact)}` : ""}</p>
      </div>
    </div>
    ${banner}
    ${details.setup || details.menu || details.notes ? `
      <details class="portal-card em-brief">
        <summary>Event brief (setup, menu &amp; notes)</summary>
        ${details.setup ? `<p><strong>Setup &amp; suppliers:</strong> ${esc(details.setup)}</p>` : ""}
        ${details.menu ? `<p><strong>Menu:</strong> ${esc(details.menu)}</p>` : ""}
        ${details.notes ? `<p><strong>Notes:</strong> ${esc(details.notes)}</p>` : ""}
      </details>` : ""}
    <div class="filter-tabs em-tabs">
      ${tabs.map(([id, label]) => `<a class="btn ${section === id ? "btn-solid" : "btn-ghost"} em-tab" href="#/event-mode?event=${encodeURIComponent(eventId)}&section=${id}">${esc(label)}</a>`).join("")}
    </div>
    <div data-em-section></div>
  `;

  const reload = () => renderEventWorkspace(main, user, eventId, section);
  bindSyncBar(main, user, reload);

  const panel = main.querySelector("[data-em-section]");
  if (!panel) return;
  if (section === "runsheet") renderRunSheet(panel, user, ev, data, reload);
  else if (section === "walkaround") renderChecklistsSection(panel, user, ev, data, "walkaround", pendingOps, reload);
  else if (section === "turnover") renderChecklistsSection(panel, user, ev, data, "turnover", pendingOps, reload);
  else if (section === "incidents") renderIncidents(panel, user, ev, data, reload);
  else if (section === "arrivals") renderArrivals(panel, user, ev, data, reload);
  else renderPhotos(panel, user, ev, data, reload);
  hydratePrivateImages(panel);
}

function renderRunSheet(panel, user, ev, data, reload) {
  const steps = data.run_sheet || [];
  panel.innerHTML = `
    <div class="row-actions" style="margin-bottom:1rem">
      <button class="btn btn-solid em-btn" type="button" data-gen-timeline>Create steps from event timeline</button>
    </div>
    <details class="portal-card em-add-details"><summary>Add run sheet step</summary>
      <form class="portal-form" data-add-step>
        <div class="field"><label for="rs-time">Time</label><input id="rs-time" name="time" type="time" placeholder="14:00"></div>
        <div class="field"><label for="rs-title">Step</label><input id="rs-title" name="title" required placeholder="Sound check"></div>
        <div class="field"><label for="rs-owner">Owner / team</label><input id="rs-owner" name="owner" placeholder="Audio Lead"></div>
        <div class="field"><label for="rs-notes">Notes</label><textarea id="rs-notes" name="notes" rows="2"></textarea></div>
        <button class="btn btn-solid em-btn" type="submit">Add step</button>
      </form>
    </details>
    ${steps.length ? `<div class="stack-list">
      ${steps.map((s) => `
        <article class="portal-card em-step-card">
          <div class="em-step-card__head">
            <div>
              <p class="kicker">${esc(s.time || "Anytime")}${s.owner ? ` · ${esc(s.owner)}` : ""}</p>
              <h3>${esc(s.title)}</h3>
              ${s.notes ? `<p class="muted">${esc(s.notes)}</p>` : ""}
              ${s.done_at ? `<p class="tiny muted">${esc(formatStatus(s.status))} by ${esc(s.done_by_name || "staff")} · ${esc(formatDateTime(s.done_at))}</p>` : ""}
            </div>
            <span class="chip ${s.status === "done" ? "chip-confirmed" : s.status === "delayed" ? "chip-pending" : ""}">${esc(formatStatus(s.status))}</span>
          </div>
          ${s.local ? `<p class="muted">Saved on this iPad · waiting to sync</p>` : `<div class="em-card-actions">
            <button class="btn ${s.status === "done" ? "btn-solid" : "btn-ghost"} em-btn" type="button" data-step-status="done" data-step-id="${esc(s.id)}">Done</button>
            <button class="btn ${s.status === "delayed" ? "btn-solid" : "btn-ghost"} em-btn" type="button" data-step-status="delayed" data-step-id="${esc(s.id)}">Delayed</button>
            <button class="btn btn-ghost em-btn" type="button" data-step-status="pending" data-step-id="${esc(s.id)}">Reset</button>
            <button class="btn btn-ghost em-btn" type="button" data-step-note="${esc(s.id)}" data-current-note="${esc(s.notes || "")}">Note</button>
          </div>`}
        </article>
      `).join("")}
    </div>` : `<article class="portal-card"><p class="muted">No run sheet steps yet. Tap "Create steps from event timeline" above.</p></article>`}
  `;

  panel.querySelector("[data-gen-timeline]")?.addEventListener("click", async () => {
    try {
      const res = await api(`/api/event-mode/events/${encodeURIComponent(ev.id)}/run-sheet/from-timeline`, { method: "POST", body: {} });
      showToast(res.created ? `Created ${res.created} run sheet steps.` : "Run sheet steps already exist.");
      await reload();
    } catch (err) {
      await openModal({ title: "Could not create steps", message: err.message, confirmLabel: "OK", cancelLabel: "Close" });
    }
  });
  panel.querySelector("[data-add-step]")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.currentTarget));
    try {
      const out = await queueAndTrySync(user, "run_sheet_step", { event_id: ev.id, ...fd });
      showToast(out.synced ? "Step added." : `Saved on this iPad (${out.pendingCount} waiting).`);
      await reload();
    } catch (err) {
      await openModal({ title: "Could not add step", message: err.message, confirmLabel: "OK", cancelLabel: "Close" });
    }
  });
  panel.querySelectorAll("[data-step-status]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        const out = await queueAndTrySync(user, "run_sheet_step", {
          id: btn.dataset.stepId,
          status: btn.dataset.stepStatus,
          done_at: new Date().toISOString()
        });
        showToast(out.synced ? "Run sheet updated." : `Saved on this iPad (${out.pendingCount} waiting).`);
        await reload();
      } catch (err) {
        await openModal({ title: "Could not update step", message: err.message, confirmLabel: "OK", cancelLabel: "Close" });
      }
    });
  });
  panel.querySelectorAll("[data-step-note]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const values = await openModal({
        title: "Step note",
        confirmLabel: "Save note",
        fields: [{ name: "notes", label: "Note", type: "textarea", value: btn.dataset.currentNote || "" }]
      });
      if (!values) return;
      try {
        const out = await queueAndTrySync(user, "run_sheet_step", { id: btn.dataset.stepNote, notes: values.notes });
        showToast(out.synced ? "Note saved." : `Saved on this iPad (${out.pendingCount} waiting).`);
        await reload();
      } catch (err) {
        await openModal({ title: "Could not save note", message: err.message, confirmLabel: "OK", cancelLabel: "Close" });
      }
    });
  });
}

function renderChecklistsSection(panel, user, ev, data, phase, pendingOps, reload) {
  const templateOrder = ["walkaround", "opening", "pre", "daily", "closing"];
  const templates = (data.templates || []).filter((t) =>
    phase === "turnover" ? t.kind === "turnover" : templateOrder.includes(t.kind)
  ).sort((a, b) => templateOrder.indexOf(a.kind) - templateOrder.indexOf(b.kind));
  const runs = (data.checklists || []).filter((c) => c.phase === phase || c.kind === phase);
  const canSignOff = isSupervisor(user);

  panel.innerHTML = `
    <article class="portal-card">
      <h3>${phase === "turnover" ? "Start turnover checklist" : "Start a new walkaround round"}</h3>
      <form class="toolbar" data-start-run>
        <div class="field">
          <label for="cl-tpl">Template</label>
          <select id="cl-tpl" name="template_id" required>
            ${templates.map((t) => `<option value="${esc(t.id)}">${esc(t.name)} (${(t.items || []).length} items)</option>`).join("")}
          </select>
        </div>
        <button class="btn btn-solid em-btn" type="submit">${phase === "turnover" ? "Start turnover" : "Start new round"}</button>
      </form>
    </article>
    ${runs.length ? runs.map((run) => {
      const signed = Boolean(run.signed_off_at);
      const lockedForUser = signed && user.role === "staff";
      const items = run.items || [];
      const doneCount = items.filter((i) => i.done).length;
      return `
      <article class="portal-card em-run-card">
        <div class="em-step-card__head">
          <div>
            <p class="kicker">Round ${esc(run.round_no || 1)} · ${esc(formatStatus(run.phase || phase))}</p>
            <h3>${esc(run.title)}</h3>
            <p class="muted tiny">${doneCount}/${items.length} ticked${signed ? ` · Signed off by ${esc(run.signed_off_by_name || "supervisor")} at ${esc(formatDateTime(run.signed_off_at))}` : ""}</p>
          </div>
          <div>
            ${signed
              ? `<span class="chip chip-confirmed">Signed off</span>`
              : (phase === "turnover" && canSignOff
                ? `<button class="btn btn-solid em-btn" type="button" data-signoff="${esc(run.id)}">Supervisor sign-off</button>`
                : `<span class="chip">In progress</span>`)}
          </div>
        </div>
        <div class="em-check-list">
          ${items.map((it) => {
            const hasPhoto = (it.attachments || []).length > 0 || pendingOps.some((o) => o.entity === "attachment" && o.payload && o.payload.entity === "checklist_item" && o.payload.entity_id === it.id);
            const needPhoto = Number(it.requires_photo) === 1;
            return `
            <div class="em-check-row">
              <label class="em-check-toggle">
                <input type="checkbox" data-cl-tick="${esc(it.id)}" data-req-photo="${needPhoto ? "1" : "0"}" data-has-photo="${hasPhoto ? "1" : "0"}" ${it.done ? "checked" : ""} ${lockedForUser || run.local ? "disabled" : ""}>
                <span>
                  <strong>${esc(it.label)}</strong>
                  ${needPhoto ? `<span class="chip ${hasPhoto ? "chip-confirmed" : "chip-pending"}">${hasPhoto ? "Photo attached" : "Photo required"}</span>` : ""}
                  ${(it.notes || it.note) ? `<br><span class="muted tiny">Note: ${esc((it.notes || it.note))}</span>` : ""}
                  ${it.done_at ? `<br><span class="muted tiny">Ticked by ${esc(it.done_by_name || "staff")} · ${esc(formatDateTime(it.done_at))}</span>` : ""}
                </span>
              </label>
              <div class="em-check-row__actions">
                ${!lockedForUser && !run.local ? `
                  <button class="btn btn-ghost em-btn" type="button" data-cl-note="${esc(it.id)}" data-current-note="${esc((it.notes || it.note) || "")}">Note</button>
                  <label class="btn btn-ghost em-btn">Photo<input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" data-cl-photo="${esc(it.id)}" hidden></label>
                ` : ""}
              </div>
              ${(it.attachments || []).length ? `<div class="em-thumb-row">${it.attachments.map((a) => `<img class="em-thumb" ${photoSrcAttr(a, a.filename || "Photo")} >`).join("")}</div>` : ""}
            </div>`;
          }).join("")}
        </div>
      </article>`;
    }).join("") : `<article class="portal-card"><p class="muted">No ${phase} runs yet. Start one above.</p></article>`}
  `;

  panel.querySelector("[data-start-run]")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.currentTarget));
    if (!fd.template_id) {
      await openModal({ title: "Choose a template", message: "Choose a checklist template before starting a checklist.", confirmLabel: "OK", cancelLabel: "Close" });
      return;
    }
    try {
      const out = await queueAndTrySync(user, "checklist_run", { event_id: ev.id, phase, template_id: fd.template_id });
      showToast(out.synced ? "Checklist round started." : `Saved on this iPad (${out.pendingCount} waiting).`);
      await reload();
    } catch (err) {
      await openModal({ title: "Could not start round", message: err.message, confirmLabel: "OK", cancelLabel: "Close" });
    }
  });

  panel.querySelectorAll("[data-cl-tick]").forEach((cb) => {
    cb.addEventListener("change", async () => {
      if (cb.checked && cb.dataset.reqPhoto === "1" && cb.dataset.hasPhoto !== "1") {
        cb.checked = false;
        await openModal({ title: "Photo required", message: "Attach a photo to this item before ticking it off.", confirmLabel: "OK", cancelLabel: "Close" });
        return;
      }
      try {
        const out = await queueAndTrySync(user, "checklist_item", {
          id: cb.dataset.clTick,
          done: cb.checked ? 1 : 0,
          done_at: new Date().toISOString()
        });
        showToast(out.synced ? "Checklist saved." : `Saved on this iPad (${out.pendingCount} waiting).`);
        await reload();
      } catch (err) {
        cb.checked = !cb.checked;
        await openModal({ title: "Could not save item", message: err.message, confirmLabel: "OK", cancelLabel: "Close" });
      }
    });
  });

  panel.querySelectorAll("[data-cl-note]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const values = await openModal({
        title: "Checklist item note",
        confirmLabel: "Save note",
        fields: [{ name: "note", label: "Note", type: "textarea", value: btn.dataset.currentNote || "" }]
      });
      if (!values) return;
      try {
        const out = await queueAndTrySync(user, "checklist_item", { id: btn.dataset.clNote, note: values.note });
        showToast(out.synced ? "Note saved." : `Saved on this iPad (${out.pendingCount} waiting).`);
        await reload();
      } catch (err) {
        await openModal({ title: "Could not save note", message: err.message, confirmLabel: "OK", cancelLabel: "Close" });
      }
    });
  });

  panel.querySelectorAll("[data-cl-photo]").forEach((input) => {
    input.addEventListener("change", async () => {
      const file = input.files && input.files[0];
      if (!file) return;
      try {
        const shrunk = await shrinkPhotoFile(file);
        const out = await queueAndTrySync(user, "attachment", {
          entity: "checklist_item",
          entity_id: input.dataset.clPhoto,
          event_id: ev.id,
          ...shrunk
        });
        showToast(out.synced ? "Photo uploaded." : `Photo saved on this iPad (${out.pendingCount} waiting).`);
        await reload();
      } catch (err) {
        await openModal({ title: "Photo error", message: err.message, confirmLabel: "OK", cancelLabel: "Close" });
      }
    });
  });

  panel.querySelectorAll("[data-signoff]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const runCard = btn.closest(".em-run-card");
      const boxes = runCard ? [...runCard.querySelectorAll("[data-cl-tick]")] : [];
      const doneN = boxes.filter((b) => b.checked).length;
      const totalN = boxes.length;
      const incomplete = totalN > 0 && doneN < totalN;
      const ok = await confirmAction(
        incomplete ? "Sign off an incomplete turnover?" : "Sign off turnover?",
        incomplete
          ? `Only ${doneN}/${totalN} items are ticked. Sign off anyway? Once signed off, Staff can no longer edit this checklist.`
          : `${doneN}/${totalN} items are ticked. Once signed off, Staff can no longer edit this checklist.`,
        incomplete ? "Sign off anyway" : "Sign off"
      );
      if (!ok) return;
      try {
        await api(`/api/event-mode/checklists/${encodeURIComponent(btn.dataset.signoff)}/sign-off`, { method: "POST", body: {} });
        showToast("Turnover signed off.");
        await reload();
      } catch (err) {
        await openModal({ title: "Sign-off failed", message: err.message, confirmLabel: "OK", cancelLabel: "Close" });
      }
    });
  });
}

function renderIncidents(panel, user, ev, data, reload) {
  const incidents = data.incidents || [];
  panel.innerHTML = `
    <article class="portal-card">
      <h3>Log an incident</h3>
      <form class="portal-form" data-add-incident>
        <div class="field"><label for="inc-type">Type</label>
          <select id="inc-type" name="type">
            <option value="guest">Guest</option>
            <option value="damage">Damage</option>
            <option value="safety">Safety</option>
            <option value="supplier">Supplier</option>
            <option value="other">Other</option>
          </select>
        </div>
        <div class="field"><label for="inc-sev">Severity</label>
          <select id="inc-sev" name="severity">
            <option value="low">Low</option>
            <option value="medium" selected>Medium</option>
            <option value="high">High</option>
          </select>
        </div>
        <div class="field"><label for="inc-detail">What happened?</label><textarea id="inc-detail" name="detail" rows="3" required></textarea></div>
        <div class="field"><label for="inc-photo">Photo (optional)</label><input id="inc-photo" name="photo" type="file" accept="image/jpeg,image/png,image/webp" capture="environment"></div>
        <button class="btn btn-solid em-btn" type="submit">Save incident</button>
      </form>
    </article>
    <div class="stack-list">
      ${incidents.length ? incidents.map((inc) => `
        <article class="portal-card">
          <div class="em-step-card__head">
            <div>
              <p class="kicker">${esc(formatStatus(inc.type))} · ${esc(formatStatus(inc.severity))} severity</p>
              <p>${esc(inc.detail)}</p>
              <p class="tiny muted">Reported by ${esc(inc.reported_by_name || "staff")} · ${esc(formatDateTime(inc.created_at))}${inc.resolved_at ? ` · Resolved by ${esc(inc.resolved_by_name || "staff")} at ${esc(formatDateTime(inc.resolved_at))}` : ""}</p>
            </div>
            <span class="chip ${inc.status === "resolved" ? "chip-confirmed" : "chip-pending"}">${esc(formatStatus(inc.status))}</span>
          </div>
          ${inc.resolution_notes ? `<p class="em-resolution-note"><strong>Resolution note:</strong> ${esc(inc.resolution_notes)}</p>` : ""}
          ${(inc.attachments || []).length ? `<div class="em-thumb-row">${inc.attachments.map((a) => `<img class="em-thumb" ${photoSrcAttr(a, a.filename || "Incident photo")} >`).join("")}</div>` : ""}
          ${inc.local ? `<p class="muted">Saved on this iPad · waiting to sync</p>` : ""}
          ${inc.status === "open" && !inc.local ? `<div class="em-card-actions"><button class="btn btn-solid em-btn" type="button" data-resolve-inc="${esc(inc.id)}">Mark resolved</button></div>` : ""}
        </article>
      `).join("") : `<article class="portal-card"><p class="muted">No incidents logged for this event.</p></article>`}
    </div>
  `;

  panel.querySelector("[data-add-incident]")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const file = form.photo && form.photo.files && form.photo.files[0];
    try {
      const incidentUuid = newUuid();
      const out = await queueAndTrySync(user, "incident", {
        event_id: ev.id,
        type: fd.get("type"),
        severity: fd.get("severity"),
        detail: fd.get("detail")
      }, incidentUuid);
      if (file) {
        const shrunk = await shrinkPhotoFile(file);
        const serverId = out.result && out.result.incident && out.result.incident.id;
        // Offline, point the photo at the incident's client id; sync maps it to the server id.
        await queueAndTrySync(user, "attachment", {
          entity: "incident",
          entity_id: serverId || `client:${incidentUuid}`,
          event_id: ev.id,
          ...shrunk
        });
      }
      showToast(out.synced ? "Incident logged." : `Saved on this iPad (${out.pendingCount} waiting).`);
      await reload();
    } catch (err) {
      await openModal({ title: "Could not save incident", message: err.message, confirmLabel: "OK", cancelLabel: "Close" });
    }
  });

  panel.querySelectorAll("[data-resolve-inc]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const values = await openModal({
        title: "Resolve incident",
        confirmLabel: "Mark resolved",
        fields: [{ name: "resolution_notes", label: "Resolution note (optional)", type: "textarea", value: "" }]
      });
      if (!values) return;
      try {
        const out = await queueAndTrySync(user, "incident", { id: btn.dataset.resolveInc, status: "resolved", resolution_notes: values.resolution_notes });
        showToast(out.synced ? "Incident resolved." : `Saved on this iPad (${out.pendingCount} waiting).`);
        await reload();
      } catch (err) {
        await openModal({ title: "Could not resolve", message: err.message, confirmLabel: "OK", cancelLabel: "Close" });
      }
    });
  });
}

function renderArrivals(panel, user, ev, data, reload) {
  const arrivals = data.arrivals || [];
  panel.innerHTML = `
    <details class="portal-card em-add-details"><summary>Add expected arrival</summary>
      <form class="portal-form" data-add-arrival>
        <div class="field"><label for="ar-kind">Kind</label>
          <select id="ar-kind" name="kind">
            <option value="supplier">Supplier</option>
            <option value="coordinator">Coordinator</option>
            <option value="guest">VIP / Guest</option>
          </select>
        </div>
        <div class="field"><label for="ar-name">Name</label><input id="ar-name" name="name" required></div>
        <div class="field"><label for="ar-exp">Expected time</label><input id="ar-exp" name="expected_at" placeholder="14:00"></div>
        <div class="field"><label for="ar-notes">Notes</label><input id="ar-notes" name="notes"></div>
        <button class="btn btn-solid em-btn" type="submit">Add arrival</button>
      </form>
    </details>
    <div class="stack-list">
      ${arrivals.length ? arrivals.map((a) => `
        <article class="portal-card em-step-card">
          <div class="em-step-card__head">
            <div>
              <p class="kicker">${esc(formatStatus(a.kind))} · Expected ${esc(a.expected_at || "TBD")}</p>
              <h3>${esc(a.name)}</h3>
              ${a.notes ? `<p class="muted">${esc(a.notes)}</p>` : ""}
              ${a.arrived_at ? `<p class="tiny muted">Arrived ${esc(formatDateTime(a.arrived_at))}${a.arrived_by_name ? ` · checked in by ${esc(a.arrived_by_name)}` : ""}</p>` : ""}
            </div>
            <div>
              ${a.arrived_at
                ? `<span class="chip chip-confirmed">Arrived</span>`
                : a.local
                  ? `<span class="chip chip-pending">Waiting to sync</span>`
                  : `<button class="btn btn-solid em-btn" type="button" data-mark-arrived="${esc(a.id)}">Mark arrived</button>`}
            </div>
          </div>
        </article>
      `).join("") : `<article class="portal-card"><p class="muted">No arrivals listed yet.</p></article>`}
    </div>
  `;

  panel.querySelector("[data-add-arrival]")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.currentTarget));
    try {
      const out = await queueAndTrySync(user, "arrival", { event_id: ev.id, ...fd });
      showToast(out.synced ? "Arrival added." : `Saved on this iPad (${out.pendingCount} waiting).`);
      await reload();
    } catch (err) {
      await openModal({ title: "Could not add arrival", message: err.message, confirmLabel: "OK", cancelLabel: "Close" });
    }
  });

  panel.querySelectorAll("[data-mark-arrived]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        const out = await queueAndTrySync(user, "arrival", { id: btn.dataset.markArrived, arrived: true, arrived_at: new Date().toISOString() });
        showToast(out.synced ? "Marked arrived." : `Saved on this iPad (${out.pendingCount} waiting).`);
        await reload();
      } catch (err) {
        await openModal({ title: "Could not mark arrived", message: err.message, confirmLabel: "OK", cancelLabel: "Close" });
      }
    });
  });
}

function renderPhotos(panel, user, ev, data, reload) {
  const photos = data.attachments || [];
  panel.innerHTML = `
    <article class="portal-card">
      <h3>Add event photo</h3>
      <p class="muted tiny">Photos are shrunk to 1600 px JPEG on this device before upload and queued offline when there is no signal.</p>
      <label class="btn btn-solid em-btn">Take / choose photo<input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" data-event-photo hidden></label>
    </article>
    ${photos.length ? `<div class="card-grid cols-3">
      ${photos.map((p) => `
        <article class="portal-card">
          <img class="em-gallery-img" ${photoSrcAttr(p, p.filename || "Event photo")}>
          <p class="tiny muted">${esc(p.entity)} · ${esc(p.uploaded_by_name || "staff")} · ${esc(formatDateTime(p.taken_at || p.created_at))}</p>
        </article>
      `).join("")}
    </div>` : `<article class="portal-card"><p class="muted">No photos uploaded for this event yet.</p></article>`}
  `;

  panel.querySelector("[data-event-photo]")?.addEventListener("change", async (e) => {
    const file = e.currentTarget.files && e.currentTarget.files[0];
    if (!file) return;
    try {
      const shrunk = await shrinkPhotoFile(file);
      const out = await queueAndTrySync(user, "attachment", { entity: "event", entity_id: ev.id, event_id: ev.id, ...shrunk });
      showToast(out.synced ? "Photo uploaded." : `Photo saved on this iPad (${out.pendingCount} waiting).`);
      await reload();
    } catch (err) {
      await openModal({ title: "Photo error", message: err.message, confirmLabel: "OK", cancelLabel: "Close" });
    }
  });
}

export async function viewDevices(main, user) {
  if (!user || user.role !== "owner") {
    main.innerHTML = `<div class="portal-card"><h1>Owner only</h1><p class="muted">Device status is only available to the owner.</p></div>`;
    return;
  }
  const data = await api("/api/devices");
  const devices = data.devices || [];
  main.innerHTML = `
    <div class="page-head">
      <div>
        <p class="kicker">iPad fleet</p>
        <h1>Devices</h1>
        <p class="muted">Each iPad signs in with its own staff account. Photo storage: ${esc(storageLabel(data.storage_backend))}.</p>
      </div>
    </div>
    ${devices.length ? `<div class="table-wrap"><table class="data">
      <thead><tr><th>Device</th><th>Staff account</th><th>App version</th><th>Last sync</th><th>Pending uploads</th><th>Actions</th></tr></thead>
      <tbody>${devices.map((d) => `<tr>
        <td><strong>${esc(d.name)}</strong><br><span class="tiny muted">${esc(d.id)}</span></td>
        <td>${esc(d.user_name || d.user_id || "—")}</td>
        <td>${esc(d.app_version || "—")}</td>
        <td>${esc(formatDateTime(d.last_sync_at) || "—")}</td>
        <td><span class="chip ${Number(d.pending_count) > 0 ? "chip-pending" : "chip-confirmed"}">${esc(d.pending_count ?? 0)}</span></td>
        <td><button class="btn btn-ghost" type="button" data-device-reset="${esc(d.id)}" data-device-name="${esc(d.name)}">Reset</button></td>
      </tr>`).join("")}</tbody>
    </table></div>` : `<article class="portal-card"><p class="muted">No iPads have synced yet. Open Event Mode on an iPad to register it.</p></article>`}
  `;
  main.querySelectorAll("[data-device-reset]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const ok = await confirmAction(
        "Reset this iPad registration?",
        `"${btn.dataset.deviceName || btn.dataset.deviceReset}" will be unlinked from its staff account. The next person who syncs from that iPad registers it again.`,
        "Reset"
      );
      if (!ok) return;
      try {
        await api(`/api/devices/${encodeURIComponent(btn.dataset.deviceReset)}/reset`, { method: "POST", body: {} });
        showToast("iPad registration reset.");
        await viewDevices(main, user);
      } catch (err) {
        await openModal({ title: "Could not reset iPad", message: err.message, confirmLabel: "OK", cancelLabel: "Close" });
      }
    });
  });
}

// F12: refresh the Event Mode banner and view after any sync, including automatic syncs.
if (typeof window !== "undefined" && !window.__mg_em_sync_refresh) {
  window.__mg_em_sync_refresh = true;
  let refreshTimer = null;
  const refresh = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      if (document.querySelector(".mg-modal-backdrop")) return;
      const active = document.activeElement;
      if (active && ["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName) && active.type !== "checkbox") return;
      const bar = document.querySelector("[data-em-sync-bar]");
      if (!bar || !currentEventModeUser) return;
      const main = document.querySelector("#main");
      if (main) viewEventMode(main, currentEventModeUser).catch(() => {});
    }, 150);
  };
  window.addEventListener("mg-signing-out", () => {
    clearTimeout(refreshTimer);
    currentEventModeUser = null;
  });
  window.addEventListener("mg-sync-changed", (e) => {
    if (e.detail && e.detail.queued) return;
    refresh();
  });
  window.addEventListener("online", () => setTimeout(refresh, 2500));
  window.addEventListener("offline", refresh);
}
