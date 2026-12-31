import { formatCents, formatStatus } from "../format.js";
import { API_BASE, api, escapeHtml, formatDate, formatDateTime, getToken, todayISO } from "./api.js";
import {
  discardOp,
  enqueueOp,
  flushSyncQueue,
  getDeviceId,
  getDeviceName,
  getFailedOps,
  getPendingCount,
  getPosBundle,
  getQueuedOps,
  newUuid,
  savePosBundle
} from "./offline-db.js";
import { showToast } from "./modules.js";

const esc = escapeHtml;

function openModal({ title, body }) {
  document.querySelectorAll(".pos-modal-backdrop").forEach((el) => el.remove());
  const backdrop = document.createElement("div");
  backdrop.className = "mg-modal-backdrop pos-modal-backdrop";
  backdrop.innerHTML = `
    <div class="mg-modal" role="dialog" aria-modal="true">
      <div class="pos-flex-between" style="margin-bottom:0.75rem">
        <h2 style="margin:0">${esc(title)}</h2>
        <button type="button" class="btn btn-ghost pos-touch" data-pos-modal-close>Close</button>
      </div>
      <div>${body}</div>
    </div>`;
  const close = () => backdrop.remove();
  backdrop.querySelector("[data-pos-modal-close]")?.addEventListener("click", close);
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(); });
  document.body.append(backdrop);
  return { close, backdrop };
}

function php(cents) {
  return formatCents(cents);
}

function posCategory(value) {
  return ({ expo: "Expo", food: "Food & beverage", "add-on": "Add-on" })[value] || (value ? formatStatus(value) : "");
}

function parseCentsInput(text) {
  const raw = String(text ?? "").trim();
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(raw)) return null;
  const [w, f = ""] = raw.split(".");
  return Number(w) * 100 + Number(f.padEnd(2, "0"));
}

async function downloadPosExport(report, format, from, to) {
  const path = `/api/pos/reports/export?report=${encodeURIComponent(report)}&format=${encodeURIComponent(format)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  const token = getToken();
  const res = await fetch(`${API_BASE}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new Error(d.error || "Could not download report.");
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `pos-${report}-${from}-to-${to}.${format === "xlsx" ? "xlsx" : "csv"}`;
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function viewPos(main, user) {
  const isOwner = user.role === "owner";
  const isAdmin = user.role === "admin";
  const canDiscount = isOwner || isAdmin;
  const canSchedules = isOwner || isAdmin;
  const canApproveCount = isOwner || isAdmin;
  const deviceId = getDeviceId();
  const deviceName = getDeviceName();

  let activeTab = "sell";
  let bundle = null;
  let cart = []; // { item_id, version_id, name, price_cents, qty }
  let channel = "expo";
  let eventId = "";
  let method = "cash";
  let tenderedText = "";
  let payRef = "";
  let discType = "none"; // none | fixed | percent
  let discVal = "";
  let discReason = "";
  let submitting = false;
  let reportFrom = `${todayISO().slice(0, 8)}01`;
  let reportTo = todayISO();
  let lastLocalSales = [];
  let offlineMode = false;

  const tabs = [
    { id: "sell", label: "Sell" },
    { id: "shift", label: "Cash shift" },
    { id: "counts", label: "Stock counts" },
    ...(canSchedules ? [{ id: "schedules", label: "Payment schedules" }] : []),
    ...(isOwner ? [{ id: "catalog", label: "Catalog" }, { id: "reports", label: "Reports & reviews" }] : [])
  ];

  async function loadBootstrap(register = true) {
    try {
      const pending = await getPendingCount(user.id);
      const data = register
        ? await api("/api/pos/bootstrap", { method: "POST", body: { device_id: deviceId, device_name: deviceName, pending_count: pending } })
        : await api(`/api/pos/bootstrap?device_id=${encodeURIComponent(deviceId)}`);
      bundle = data;
      offlineMode = false;
      await savePosBundle(user.id, data);
    } catch (err) {
      if (err.code === "network" || navigator.onLine === false) {
        offlineMode = true;
        bundle = await getPosBundle(user.id);
      } else {
        throw err;
      }
    }
  }

  function cartSubtotal() {
    return cart.reduce((s, l) => s + l.price_cents * l.qty, 0);
  }
  function cartDiscount(sub) {
    if (!canDiscount || discType === "none") return 0;
    if (discType === "fixed") {
      const c = parseCentsInput(discVal);
      return c !== null ? Math.min(c, sub) : 0;
    }
    if (discType === "percent") {
      const bp = parseCentsInput(discVal);
      if (bp === null || bp > 10000) return 0;
      return Math.min(sub, Number((BigInt(sub) * BigInt(bp) + 5000n) / 10000n));
    }
    return 0;
  }

  function openSlipModal(sale, reprint = false) {
    const linesHtml = (sale.lines || []).map((l) => `
      <tr>
        <td>${esc(l.name)}</td>
        <td>${l.qty}</td>
        <td>${esc(php(l.price_cents))}</td>
        <td>${esc(php(l.line_total_cents))}</td>
      </tr>`).join("");
    openModal({
      title: `Sales slip ${sale.receipt_no || sale.local_ref || ""}`,
      body: `
        <div class="pos-slip" data-sales-slip>
          <p class="pos-slip__banner"><strong>Sales slip — not an official receipt</strong>${sale.is_sample ? ' <span class="chip">SAMPLE</span>' : ""}${reprint ? ' <span class="chip">REPRINT</span>' : ""}</p>
          <p class="tiny muted">Official BIR receipts and invoices are issued outside this system.</p>
          <p><strong>Number:</strong> ${esc(sale.receipt_no || sale.local_ref || "Pending")}<br>
             <strong>Time (Manila):</strong> ${esc(sale.created_at_manila || formatDateTime(sale.created_at) || "Saved offline")}<br>
             <strong>Cashier:</strong> ${esc(sale.cashier_name || user.name)} · <strong>Channel:</strong> ${esc(formatStatus(sale.channel))}</p>
          ${sale.voided_at ? `<p class="error-box"><strong>VOIDED</strong> by ${esc(sale.voided_by_name || sale.voided_by || "Owner")} (${esc(sale.voided_at_manila || sale.voided_at)}) — ${esc(sale.void_reason || "")}</p>` : ""}
          <table class="data">
            <thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Total</th></tr></thead>
            <tbody>${linesHtml}</tbody>
          </table>
          <p><strong>Subtotal:</strong> ${esc(php(sale.subtotal_cents))}<br>
             ${sale.discount_cents ? `<strong>Discount:</strong> −${esc(php(sale.discount_cents))} (${esc(sale.discount_reason || "")})<br>` : ""}
             <strong>Total:</strong> ${esc(php(sale.total_cents))}<br>
             <strong>Payment:</strong> ${esc((sale.payment && sale.payment.method || "").toUpperCase())}
             ${sale.payment && sale.payment.method === "cash" ? ` · Tendered ${esc(php(sale.payment.tendered_cents))} · Change ${esc(php(sale.payment.change_cents))}` : ""}
             ${sale.payment && sale.payment.reference ? ` · Ref ${esc(sale.payment.reference)}` : ""}</p>
          <p class="row-actions">
            <button class="btn btn-solid" type="button" data-print-slip>Print sales slip</button>
          </p>
        </div>`
    });
    document.querySelector("[data-print-slip]")?.addEventListener("click", () => window.print());
  }

  async function renderSyncBar() {
    const pending = await getPendingCount(user.id);
    const failed = await getFailedOps(user.id);
    const bar = main.querySelector("[data-pos-sync-bar]");
    if (!bar) return;
    const statusText = pending > 0
      ? `Saved on this iPad · ${pending} waiting to sync`
      : (offlineMode || navigator.onLine === false ? "Offline mode · catalog ready on this iPad" : "All sales synced");
    bar.innerHTML = `
      <div class="em-sync-bar__row">
        <span data-pos-sync-status>${esc(statusText)}</span>
        <div class="row-actions">
          <button class="btn btn-ghost pos-touch" type="button" data-pos-download>Download for offline</button>
          <button class="btn btn-solid pos-touch" type="button" data-pos-sync-now>Sync now</button>
        </div>
      </div>
      ${failed.length ? `
        <div class="em-failed" data-pos-failed>
          <strong>Failed or rejected offline items (${failed.length})</strong>
          <ul class="em-failed__list">
            ${failed.map((f) => `
              <li>
                <span>${esc(f.entity === "pos_sale" ? (f.payload?.local_ref || "Offline sale") : "Offline stock count")}: ${esc(f.error || "Rejected by server")}</span>
                <button class="btn btn-ghost" type="button" data-discard-op="${esc(f.client_uuid)}">Dismiss</button>
              </li>`).join("")}
          </ul>
        </div>` : ""}`;
    bar.querySelector("[data-pos-download]")?.addEventListener("click", async () => {
      try {
        await loadBootstrap(true);
        showToast("POS catalog downloaded for offline use.");
        await render();
      } catch (err) {
        showToast(err.message || "Could not download catalog.", "error");
      }
    });
    bar.querySelector("[data-pos-sync-now]")?.addEventListener("click", async () => {
      try {
        const res = await flushSyncQueue(user.id, api);
        if (res.offline) showToast("Still offline — items remain saved on this iPad.");
        else {
          showToast(res.synced > 0 ? `Synced ${res.synced} item(s).` : "Sync complete.");
          await loadBootstrap(true).catch(() => {});
          await render();
        }
      } catch (err) {
        showToast(err.message || "Sync failed.", "error");
      }
    });
    bar.querySelectorAll("[data-discard-op]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await discardOp(user.id, btn.dataset.discardOp);
        await renderSyncBar();
      });
    });
  }

  async function renderSell(panel) {
    const items = (bundle && bundle.items) || [];
    const events = (bundle && bundle.events) || [];
    const shift = bundle && bundle.shift;
    const blocked = bundle && bundle.blocked_shift;
    const queued = (await getQueuedOps(user.id)).filter((o) => o.entity === "pos_sale");
    let recentSales = [];
    if (!offlineMode && navigator.onLine !== false) {
      try {
        const r = await api("/api/pos/sales");
        recentSales = r.sales || [];
      } catch {}
    }

    const sub = cartSubtotal();
    const disc = cartDiscount(sub);
    const total = Math.max(0, sub - disc);
    const tenderedCents = method === "cash" ? parseCentsInput(tenderedText) : total;
    const changeCents = method === "cash" && tenderedCents !== null && tenderedCents >= total ? tenderedCents - total : 0;

    panel.innerHTML = `
      <div class="portal-card pos-shift-banner" data-shift-banner>
        ${blocked ? `
          <p class="error-box"><strong>Another cashier has an open shift on this iPad (${esc(blocked.user_name || "Cashier")}).</strong> One open shift per iPad. Changing cashier requires closing that shift and opening a new one.</p>
        ` : shift ? `
          <div class="pos-flex-between">
            <div>
              <strong>Open shift:</strong> ${esc(shift.user_name || user.name)} · Float ${esc(php(shift.opening_cents))} · Expected cash ${esc(php(shift.expected_cents))}
              <div class="tiny muted">One open shift per iPad. Changing cashier requires closing this shift and opening a new one.</div>
            </div>
            <button class="btn btn-ghost pos-touch" type="button" data-goto-tab="shift">Close shift</button>
          </div>
        ` : `
          <div class="pos-flex-between">
            <div>
              <strong>No open cash shift on this iPad.</strong>
              <div class="tiny muted">One open shift per iPad. Changing cashier requires closing the current shift and opening a new one.</div>
            </div>
            <button class="btn btn-solid pos-touch" type="button" data-goto-tab="shift">Open cash shift</button>
          </div>
        `}
      </div>

      <div class="pos-grid">
        <section class="portal-card">
          <h2>Catalog</h2>
          <div class="pos-channel-row">
            ${["expo", "event", "walk-in"].map((ch) => `
              <button type="button" class="btn ${channel === ch ? "btn-solid" : "btn-ghost"} pos-touch" data-pos-channel="${ch}">
                ${ch === "expo" ? "Expo" : ch === "event" ? "Event" : "Walk-in"}
              </button>`).join("")}
          </div>
          ${channel === "event" ? `
            <label class="field" style="margin-top:0.75rem">
              <span>Link to event</span>
              <select data-pos-event>
                <option value="">Choose an event…</option>
                ${events.map((e) => `<option value="${esc(e.id)}" ${eventId === e.id ? "selected" : ""}>${esc(formatDate(e.date))} — ${esc(e.title)}</option>`).join("")}
              </select>
            </label>` : ""}
          <div class="pos-items" data-pos-items>
            ${items.filter((i) => i.active !== 0).map((i) => `
              <button type="button" class="pos-item-btn pos-touch" data-add-item="${esc(i.id)}">
                <span class="pos-item-btn__name">${esc(i.name)}</span>
                <span class="pos-item-btn__meta">${esc(posCategory(i.category))} · ${esc(php(i.price_cents))}</span>
              </button>`).join("") || `<p class="muted">No active POS items yet.</p>`}
          </div>
        </section>

        <section class="portal-card">
          <h2>Cart</h2>
          ${cart.length ? `
            <ul class="pos-cart">
              ${cart.map((l) => `
                <li class="pos-cart__line">
                  <div>
                    <strong>${esc(l.name)}</strong>
                    <div class="tiny muted">${esc(php(l.price_cents))} each</div>
                  </div>
                  <div class="pos-cart__qty">
                    <button type="button" class="btn btn-ghost pos-touch" data-qty-dec="${esc(l.item_id)}">−</button>
                    <span>${l.qty}</span>
                    <button type="button" class="btn btn-ghost pos-touch" data-qty-inc="${esc(l.item_id)}">+</button>
                  </div>
                  <strong>${esc(php(l.price_cents * l.qty))}</strong>
                </li>`).join("")}
            </ul>
          ` : `<p class="muted">Tap items to add to the cart.</p>`}

          ${canDiscount ? `
            <div class="pos-discount">
              <label class="field">
                <span>Discount (Owner / Admin)</span>
                <select data-disc-type>
                  <option value="none" ${discType === "none" ? "selected" : ""}>No discount</option>
                  <option value="fixed" ${discType === "fixed" ? "selected" : ""}>Fixed amount (PHP)</option>
                  <option value="percent" ${discType === "percent" ? "selected" : ""}>Percentage (%)</option>
                </select>
              </label>
              ${discType !== "none" ? `
                <label class="field">
                  <span>${discType === "fixed" ? "Discount amount (PHP)" : "Discount % (0–100)"}</span>
                  <input type="text" inputmode="decimal" value="${esc(discVal)}" data-disc-val placeholder="${discType === "fixed" ? "50.00" : "10"}">
                </label>
                <label class="field">
                  <span>Discount reason (required)</span>
                  <input type="text" value="${esc(discReason)}" data-disc-reason placeholder="Reason for discount">
                </label>` : ""}
            </div>` : ""}

          <div class="pos-totals">
            <div><span>Subtotal</span><strong>${esc(php(sub))}</strong></div>
            ${disc > 0 ? `<div><span>Discount</span><strong>−${esc(php(disc))}</strong></div>` : ""}
            <div class="pos-totals__grand"><span>Total</span><strong>${esc(php(total))}</strong></div>
          </div>

          <div class="pos-methods">
            ${["cash", "gcash", "card", "bank"].map((m) => `
              <button type="button" class="btn ${method === m ? "btn-solid" : "btn-ghost"} pos-touch" data-pay-method="${m}">
                ${m === "gcash" ? "GCash" : m[0].toUpperCase() + m.slice(1)}
              </button>`).join("")}
          </div>

          ${method === "cash" ? `
            <label class="field" style="margin-top:0.75rem">
              <span>Cash received (PHP)</span>
              <input type="text" inputmode="decimal" value="${esc(tenderedText)}" data-cash-tendered placeholder="${(total / 100).toFixed(2)}">
            </label>
            <p class="tiny muted">Change: <strong>${esc(php(changeCents))}</strong></p>
          ` : `
            <label class="field" style="margin-top:0.75rem">
              <span>Short transaction reference (never a card or account number)</span>
              <input type="text" maxlength="60" value="${esc(payRef)}" data-pay-ref placeholder="e.g. GC-1234">
            </label>`}

          <p class="row-actions" style="margin-top:1rem">
            <button type="button" class="btn btn-solid pos-touch" data-pos-checkout ${submitting || !cart.length || !shift || blocked ? "disabled" : ""}>
              ${submitting ? "Saving…" : `Complete sale (${esc(php(total))})`}
            </button>
            <button type="button" class="btn btn-ghost pos-touch" data-pos-clear ${!cart.length ? "disabled" : ""}>Clear</button>
          </p>
        </section>
      </div>

      ${queued.length ? `
        <section class="portal-card" data-pos-queued-list>
          <h2>Queued offline sales (${queued.length})</h2>
          <table class="data">
            <thead><tr><th>Temp ref</th><th>Channel</th><th>Method</th><th>Saved</th></tr></thead>
            <tbody>
              ${queued.map((o) => `<tr><td>${esc(o.payload?.local_ref || o.client_uuid.slice(0, 8))}</td><td>${esc(formatStatus(o.payload?.channel))}</td><td>${esc(formatStatus(o.payload?.payment?.method))}</td><td>${esc(formatDateTime(o.created_at))}</td></tr>`).join("")}
            </tbody>
          </table>
        </section>` : ""}

      <section class="portal-card">
        <h2>Recent sales</h2>
        <p class="tiny muted">POS slips are non-official sales slips. Official BIR receipts and invoices are outside this system.</p>
        ${recentSales.length ? `
          <div class="table-wrap pos-recent-sales" role="region" aria-label="Recent sales" tabindex="0">
            <table class="data">
              <thead><tr><th>Sales slip</th><th>Time (Manila)</th><th>Channel</th><th>Method</th><th>Total</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>
                ${recentSales.slice(0, 30).map((s) => `
                  <tr>
                    <td data-label="Sales slip">${esc(s.receipt_no)}</td>
                    <td data-label="Time (Manila)">${esc(formatDateTime(s.created_at))}</td>
                    <td data-label="Channel">${esc(formatStatus(s.channel))}</td>
                    <td data-label="Method">${esc(s.payment ? formatStatus(s.payment.method) : "")}</td>
                    <td data-label="Total">${esc(php(s.total_cents))}</td>
                    <td data-label="Status">${s.voided_at ? `<span class="chip">Voided</span>` : `<span class="chip">Completed</span>`}</td>
                    <td class="row-actions" data-label="Actions">
                      <button type="button" class="btn btn-ghost pos-touch" data-view-slip="${esc(s.id)}">Sales slip</button>
                      ${!s.voided_at ? (isOwner
                        ? `<button type="button" class="btn btn-ghost pos-touch" data-void-sale="${esc(s.id)}">Void</button>`
                        : `<button type="button" class="btn btn-ghost pos-touch" data-void-req="${esc(s.id)}">Request void</button>`) : ""}
                    </td>
                  </tr>`).join("")}
              </tbody>
            </table>
          </div>` : `<p class="muted">No synced sales to show yet.</p>`}
      </section>`;

    panel.querySelectorAll("[data-goto-tab]").forEach((b) => b.addEventListener("click", () => { activeTab = b.dataset.gotoTab; render(); }));
    panel.querySelectorAll("[data-pos-channel]").forEach((b) => b.addEventListener("click", () => { channel = b.dataset.posChannel; render(); }));
    panel.querySelector("[data-pos-event]")?.addEventListener("change", (e) => { eventId = e.target.value; });
    panel.querySelectorAll("[data-add-item]").forEach((b) => b.addEventListener("click", () => {
      const it = items.find((x) => x.id === b.dataset.addItem);
      if (!it) return;
      const ex = cart.find((x) => x.item_id === it.id);
      if (ex) ex.qty += 1;
      else cart.push({ item_id: it.id, version_id: it.version_id, name: it.name, price_cents: it.price_cents, qty: 1 });
      render();
    }));
    panel.querySelectorAll("[data-qty-inc]").forEach((b) => b.addEventListener("click", () => {
      const ex = cart.find((x) => x.item_id === b.dataset.qtyInc);
      if (ex) ex.qty += 1;
      render();
    }));
    panel.querySelectorAll("[data-qty-dec]").forEach((b) => b.addEventListener("click", () => {
      const idx = cart.findIndex((x) => x.item_id === b.dataset.qtyDec);
      if (idx >= 0) {
        cart[idx].qty -= 1;
        if (cart[idx].qty <= 0) cart.splice(idx, 1);
      }
      render();
    }));
    panel.querySelector("[data-disc-type]")?.addEventListener("change", (e) => { discType = e.target.value; render(); });
    panel.querySelector("[data-disc-val]")?.addEventListener("input", (e) => { discVal = e.target.value; });
    panel.querySelector("[data-disc-reason]")?.addEventListener("input", (e) => { discReason = e.target.value; });
    panel.querySelectorAll("[data-pay-method]").forEach((b) => b.addEventListener("click", () => { method = b.dataset.payMethod; render(); }));
    panel.querySelector("[data-cash-tendered]")?.addEventListener("input", (e) => { tenderedText = e.target.value; });
    panel.querySelector("[data-pay-ref]")?.addEventListener("input", (e) => { payRef = e.target.value; });
    panel.querySelector("[data-pos-clear]")?.addEventListener("click", () => { cart = []; discType = "none"; discVal = ""; discReason = ""; tenderedText = ""; payRef = ""; render(); });

    panel.querySelector("[data-pos-checkout]")?.addEventListener("click", async () => {
      if (submitting || !cart.length || !shift) return;
      if (channel === "event" && !eventId) { showToast("Select an event first.", "error"); return; }
      const subNow = cartSubtotal();
      let discount = null;
      if (canDiscount && discType !== "none") {
        if (!discReason.trim()) { showToast("Enter a discount reason.", "error"); return; }
        if (discType === "fixed") {
          const c = parseCentsInput(discVal);
          if (c === null || c > subNow) { showToast("Enter a valid discount amount up to the subtotal.", "error"); return; }
          discount = { type: "fixed", amount_cents: c, reason: discReason.trim() };
        } else {
          const bp = parseCentsInput(discVal);
          if (bp === null || bp > 10000) { showToast("Enter a valid percentage (0–100).", "error"); return; }
          discount = { type: "percent", basis_points: bp, reason: discReason.trim() };
        }
      }
      const discNow = cartDiscount(subNow);
      const totNow = subNow - discNow;
      let payment;
      if (method === "cash") {
        const t = parseCentsInput(tenderedText || (totNow / 100).toFixed(2));
        if (t === null || t < totNow) { showToast("Cash received must cover the total.", "error"); return; }
        payment = { method: "cash", tendered_cents: t };
      } else {
        payment = { method, reference: payRef.trim() };
      }
      submitting = true;
      await render();
      const saleUuid = newUuid();
      const localRef = `LOCAL-${saleUuid.slice(0, 8).toUpperCase()}`;
      const payload = {
        uuid: saleUuid,
        device_id: deviceId,
        device_name: deviceName,
        shift_id: shift.id,
        channel,
        ...(channel === "event" ? { event_id: eventId } : {}),
        lines: cart.map((l) => ({ item_id: l.item_id, version_id: l.version_id, qty: l.qty })),
        ...(discount ? { discount } : {}),
        payment
      };
      try {
        if (navigator.onLine === false || offlineMode) throw Object.assign(new Error("offline"), { code: "network" });
        const out = await api("/api/pos/sales", { method: "POST", body: payload });
        cart = []; discType = "none"; discVal = ""; discReason = ""; tenderedText = ""; payRef = "";
        showToast(`Sale saved: ${out.sale.receipt_no}`);
        await loadBootstrap(false).catch(() => {});
        submitting = false;
        await render();
        openSlipModal(out.sale, false);
      } catch (err) {
        if (err.code === "network" || navigator.onLine === false) {
          offlineMode = true;
          const offlinePayload = { ...payload, offline: true, local_ref: localRef, client_created_at: new Date().toISOString() };
          await enqueueOp(user.id, "pos_sale", offlinePayload, saleUuid);
          const localSlip = {
            local_ref: localRef, channel, subtotal_cents: subNow, discount_cents: discNow, total_cents: totNow,
            discount_reason: discount ? discount.reason : null,
            lines: cart.map((l) => ({ ...l, line_total_cents: l.price_cents * l.qty })),
            payment: { ...payment, amount_cents: totNow, change_cents: method === "cash" ? payment.tendered_cents - totNow : 0 },
            created_at: offlinePayload.client_created_at, is_sample: 1
          };
          lastLocalSales.unshift(localSlip);
          cart = []; discType = "none"; discVal = ""; discReason = ""; tenderedText = ""; payRef = "";
          showToast(`Saved on this iPad (${localRef}). Will sync when online.`);
          submitting = false;
          await render();
          openSlipModal(localSlip, false);
        } else {
          submitting = false;
          showToast(err.message || "Could not complete sale.", "error");
          await render();
        }
      }
    });

    panel.querySelectorAll("[data-view-slip]").forEach((b) => b.addEventListener("click", async () => {
      try {
        const d = await api(`/api/pos/sales/${encodeURIComponent(b.dataset.viewSlip)}/receipt?reprint=1`);
        openSlipModal(d.receipt, true);
      } catch (err) { showToast(err.message, "error"); }
    }));
    panel.querySelectorAll("[data-void-sale]").forEach((b) => b.addEventListener("click", () => {
      const sid = b.dataset.voidSale;
      openModal({
        title: "Void whole sale",
        body: `
          <p class="muted" data-void-hint>There are no line-item voids. To correct part of a sale, void the whole sale and ring up a new sale (the replacement gets a new sales slip number).</p>
          <form data-void-form>
            <label class="field"><span>Reason for void (required)</span><input name="reason" required maxlength="500"></label>
            <p class="row-actions"><button class="btn btn-solid pos-touch" type="submit">Confirm void</button></p>
          </form>`
      });
      document.querySelector("[data-void-form]")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const reason = new FormData(e.target).get("reason");
        try {
          await api(`/api/pos/sales/${encodeURIComponent(sid)}/void`, { method: "POST", body: { uuid: newUuid(), device_id: deviceId, reason } });
          showToast("Sale voided. Ring up a new sale if needed.");
          document.querySelector(".pos-modal-backdrop")?.remove();
          await loadBootstrap(false).catch(() => {});
          await render();
        } catch (err) { showToast(err.message, "error"); }
      });
    }));
    panel.querySelectorAll("[data-void-req]").forEach((b) => b.addEventListener("click", () => {
      const sid = b.dataset.voidReq;
      openModal({
        title: "Request sale void",
        body: `
          <p class="muted" data-void-hint>There are no line-item voids. To correct part of a sale, request a void of the whole sale and ring it again once the Owner voids it (the new sale receives a new sales slip number).</p>
          <form data-void-req-form>
            <label class="field"><span>Reason for void request (required)</span><input name="reason" required maxlength="500"></label>
            <p class="row-actions"><button class="btn btn-solid pos-touch" type="submit">Send void request</button></p>
          </form>`
      });
      document.querySelector("[data-void-req-form]")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const reason = new FormData(e.target).get("reason");
        try {
          await api(`/api/pos/sales/${encodeURIComponent(sid)}/void-request`, { method: "POST", body: { uuid: newUuid(), device_id: deviceId, reason } });
          showToast("Void request sent to the Owner.");
          document.querySelector(".pos-modal-backdrop")?.remove();
        } catch (err) { showToast(err.message, "error"); }
      });
    }));
  }

  async function renderShift(panel) {
    const shift = bundle && bundle.shift;
    const blocked = bundle && bundle.blocked_shift;
    const shifts = (bundle && bundle.shifts) || [];
    const pending = await getPendingCount(user.id);
    panel.innerHTML = `
      <section class="portal-card">
        <h2>Cash shift</h2>
        <p class="muted"><strong>Shift rule:</strong> One open shift per iPad. Changing cashier requires closing the current shift and opening a new one.</p>
        ${blocked ? `<p class="error-box">This iPad currently has an open shift for ${esc(blocked.user_name || "another cashier")}. Close it before opening a new shift.</p>` : ""}
        ${shift ? `
          <div class="pos-totals">
            <div><span>Cashier</span><strong>${esc(shift.user_name)}</strong></div>
            <div><span>Opened (Manila)</span><strong>${esc(formatDateTime(shift.opened_at))}</strong></div>
            <div><span>Opening float</span><strong>${esc(php(shift.opening_cents))}</strong></div>
            <div><span>Cash net</span><strong>${esc(php(shift.methods.cash.net_cents))}</strong></div>
            <div><span>Expected cash</span><strong>${esc(php(shift.expected_cents))}</strong></div>
            <div><span>GCash</span><strong>${esc(php(shift.methods.gcash.net_cents))}</strong></div>
            <div><span>Card</span><strong>${esc(php(shift.methods.card.net_cents))}</strong></div>
            <div><span>Bank</span><strong>${esc(php(shift.methods.bank.net_cents))}</strong></div>
          </div>
          ${pending > 0 ? `<p class="error-box">Warning: ${pending} unsynced item(s) remain on this iPad. Sync before closing${isOwner ? ", or enter an Owner exception reason below." : "."}</p>` : ""}
          <form data-close-shift-form style="margin-top:1rem">
            <label class="field"><span>Counted cash (PHP)</span><input name="counted" inputmode="decimal" required placeholder="${(shift.expected_cents / 100).toFixed(2)}"></label>
            <label class="field"><span>Variance note (required if counted cash differs from expected)</span><input name="note" maxlength="500"></label>
            ${pending > 0 && isOwner ? `<label class="field"><span>Owner close exception reason</span><input name="owner_exception" maxlength="500" required></label>` : ""}
            <p class="row-actions"><button class="btn btn-solid pos-touch" type="submit">Close cash shift</button></p>
          </form>
        ` : (!blocked ? `
          <form data-open-shift-form style="margin-top:1rem">
            <label class="field"><span>Opening cash float (PHP)</span><input name="opening" inputmode="decimal" required value="1000.00"></label>
            <p class="row-actions"><button class="btn btn-solid pos-touch" type="submit">Open cash shift</button></p>
          </form>` : "")}
      </section>
      <section class="portal-card">
        <h2>Recent shifts</h2>
        <div class="table-wrap">
          <table class="data">
            <thead><tr><th>Cashier</th><th>Opened</th><th>Closed</th><th>Expected cash</th><th>Counted</th><th>Variance</th><th>Status</th></tr></thead>
            <tbody>
              ${shifts.map((s) => `
                <tr>
                  <td>${esc(s.user_name)}</td>
                  <td>${esc(formatDateTime(s.opened_at))}</td>
                  <td>${s.closed_at ? esc(formatDateTime(s.closed_at)) : "—"}</td>
                  <td>${esc(php(s.expected_cents))}</td>
                  <td>${s.counted_cents != null ? esc(php(s.counted_cents)) : "—"}</td>
                  <td>${s.variance_cents != null ? esc(php(s.variance_cents)) : "—"}</td>
                  <td>${esc(formatStatus(s.status))}</td>
                </tr>`).join("") || `<tr><td colspan="7" class="muted">No shifts yet.</td></tr>`}
            </tbody>
          </table>
        </div>
      </section>`;

    panel.querySelector("[data-open-shift-form]")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const opening = String(new FormData(e.target).get("opening") || "").trim();
      try {
        await api("/api/pos/shifts/open", { method: "POST", body: { uuid: newUuid(), device_id: deviceId, device_name: deviceName, opening } });
        showToast("Cash shift opened.");
        await loadBootstrap(true);
        await render();
      } catch (err) { showToast(err.message, "error"); }
    });
    panel.querySelector("[data-close-shift-form]")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await api(`/api/pos/shifts/${encodeURIComponent(shift.id)}/close`, {
          method: "POST",
          body: {
            uuid: newUuid(), device_id: deviceId,
            counted: String(fd.get("counted") || "").trim(),
            note: String(fd.get("note") || "").trim(),
            pending_count: pending,
            ...(fd.get("owner_exception") ? { owner_exception: String(fd.get("owner_exception")).trim() } : {})
          }
        });
        showToast("Cash shift closed.");
        await loadBootstrap(true);
        await render();
      } catch (err) { showToast(err.message, "error"); }
    });
  }

  async function renderCounts(panel) {
    let sheet = { locations: [], items: [] };
    let counts = [];
    if (!offlineMode && navigator.onLine !== false) {
      try {
        const [s, c] = await Promise.all([api("/api/stock-counts/sheet"), api("/api/stock-counts")]);
        sheet = s; counts = c.counts || [];
      } catch {}
    }
    panel.innerHTML = `
      <section class="portal-card">
        <h2>Submit stock &amp; ingredient count</h2>
        <p class="muted">Submitting a count does not change stock until an Admin or the Owner approves it.</p>
        <form data-stock-count-form>
          <label class="field">
            <span>Location</span>
            <select name="location_id">
              <option value="">All locations</option>
              ${(sheet.locations || []).map((l) => `<option value="${esc(l.id)}">${esc(l.name)}</option>`).join("")}
            </select>
          </label>
          <label class="field"><span>Notes</span><input name="notes" maxlength="500" placeholder="Optional count notes"></label>
          <div class="table-wrap">
            <table class="data">
              <thead><tr><th>Item</th><th>Category</th><th>Expected</th><th>Counted</th></tr></thead>
              <tbody>
                ${(sheet.items || []).slice(0, 60).map((it) => `
                  <tr>
                    <td>${esc(it.name)} (${esc(it.unit)})</td>
                    <td>${esc(posCategory(it.category))}</td>
                    <td>${it.expected_qty}</td>
                    <td><input type="number" min="0" step="1" class="pos-num-input" data-count-item="${esc(it.id)}" data-expected="${it.expected_qty}" placeholder="${it.expected_qty}"></td>
                  </tr>`).join("") || `<tr><td colspan="4" class="muted">No inventory items loaded.</td></tr>`}
              </tbody>
            </table>
          </div>
          <p class="row-actions" style="margin-top:1rem"><button class="btn btn-solid pos-touch" type="submit">Submit count</button></p>
        </form>
      </section>
      <section class="portal-card">
        <h2>Submitted stock counts</h2>
        <div class="table-wrap">
          <table class="data">
            <thead><tr><th>Time (Manila)</th><th>Location</th><th>Counted by</th><th>Status</th><th>Items</th>${isOwner ? "<th>Cost impact</th>" : ""}<th>Actions</th></tr></thead>
            <tbody>
              ${counts.map((c) => `
                <tr>
                  <td>${esc(formatDateTime(c.created_at))}</td>
                  <td>${esc(c.location_name)}</td>
                  <td>${esc(c.counted_by_name || "")}</td>
                  <td>${esc(formatStatus(c.status))}</td>
                  <td>${(c.lines || []).map((l) => `${esc(l.name)}: ${l.counted_qty} (exp ${l.expected_qty})`).join("; ")}</td>
                  ${isOwner ? `<td>${esc(php(c.cost_impact_cents || 0))}</td>` : ""}
                  <td class="row-actions">
                    ${canApproveCount && c.status === "submitted" ? `
                      <button type="button" class="btn btn-solid pos-touch" data-sc-approve="${esc(c.id)}">Approve</button>
                      <button type="button" class="btn btn-ghost pos-touch" data-sc-reject="${esc(c.id)}">Reject</button>` : "—"}
                  </td>
                </tr>`).join("") || `<tr><td colspan="${isOwner ? 7 : 6}" class="muted">No stock counts yet.</td></tr>`}
            </tbody>
          </table>
        </div>
      </section>`;

    panel.querySelector("[data-stock-count-form]")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const lines = [];
      panel.querySelectorAll("[data-count-item]").forEach((inp) => {
        if (inp.value === "") return;
        lines.push({
          inventory_item_id: inp.dataset.countItem,
          expected_qty: Number(inp.dataset.expected),
          counted_qty: Number(inp.value)
        });
      });
      if (!lines.length) { showToast("Enter at least one counted quantity.", "error"); return; }
      const opUuid = newUuid();
      const body = {
        uuid: opUuid, device_id: deviceId,
        location_id: String(fd.get("location_id") || "") || null,
        notes: String(fd.get("notes") || "").trim(),
        lines
      };
      try {
        if (navigator.onLine === false || offlineMode) throw Object.assign(new Error("offline"), { code: "network" });
        await api("/api/stock-counts", { method: "POST", body });
        showToast("Stock count submitted for approval.");
        await render();
      } catch (err) {
        if (err.code === "network" || navigator.onLine === false) {
          await enqueueOp(user.id, "stock_count", { ...body, offline: true, client_created_at: new Date().toISOString() }, opUuid);
          showToast("Stock count saved on this iPad and will sync when online.");
          await renderSyncBar();
        } else showToast(err.message, "error");
      }
    });
    panel.querySelectorAll("[data-sc-approve]").forEach((b) => b.addEventListener("click", async () => {
      try {
        await api(`/api/stock-counts/${encodeURIComponent(b.dataset.scApprove)}/approve`, { method: "POST", body: { uuid: newUuid(), note: "Approved" } });
        showToast("Stock adjustment approved.");
        await render();
      } catch (err) { showToast(err.message, "error"); }
    }));
    panel.querySelectorAll("[data-sc-reject]").forEach((b) => b.addEventListener("click", async () => {
      try {
        await api(`/api/stock-counts/${encodeURIComponent(b.dataset.scReject)}/reject`, { method: "POST", body: { uuid: newUuid(), note: "Rejected" } });
        showToast("Stock count rejected.");
        await render();
      } catch (err) { showToast(err.message, "error"); }
    }));
  }

  async function renderSchedules(panel) {
    const [schedData, overdueData] = await Promise.all([
      api("/api/payment-schedules"),
      api("/api/payment-schedules/overdue")
    ]);
    const installments = schedData.installments || [];
    const overdue = overdueData.overdue || [];
    let contracts = [];
    if (isOwner) {
      try { contracts = (await api("/api/contracts")).contracts || []; } catch {}
    }
    panel.innerHTML = `
      <section class="portal-card">
        <h2>Overdue installments (Manila date: ${esc(schedData.today)})</h2>
        ${overdue.length ? `
          <div class="table-wrap">
            <table class="data">
              <thead><tr><th>Client / Event</th><th>Type</th><th>Due date</th><th>Remaining</th></tr></thead>
              <tbody>
                ${overdue.map((i) => `<tr><td>${esc(i.client_name || i.event_title)}</td><td>${esc(i.kind ? formatStatus(i.kind) : "")}</td><td>${esc(formatDate(i.due_date))}</td><td>${esc(php(i.remaining_cents))}</td></tr>`).join("")}
              </tbody>
            </table>
          </div>` : `<p class="muted">No overdue installments.</p>`}
      </section>
      ${isOwner ? `
        <section class="portal-card">
          <h2>Generate payment schedule from contract</h2>
          <form data-gen-sched-form>
            <label class="field">
              <span>Contract</span>
              <select name="contract_id" required>
                <option value="">Choose a contract…</option>
                ${contracts.map((c) => `<option value="${esc(c.id)}">${esc(c.number)} — ${esc(c.client_name)}</option>`).join("")}
              </select>
            </label>
            <p class="row-actions"><button class="btn btn-solid pos-touch" type="submit">Generate deposit / progress / balance</button></p>
          </form>
        </section>` : ""}
      <section class="portal-card">
        <h2>Payment schedules</h2>
        <div class="table-wrap">
          <table class="data">
            <thead><tr><th>Client / Event</th><th>Type</th><th>Due date</th><th>Amount</th><th>Paid</th><th>Remaining</th><th>Status</th>${isOwner ? "<th>Actions</th>" : ""}</tr></thead>
            <tbody>
              ${installments.map((i) => `
                <tr>
                  <td>${esc(i.client_name || i.event_title)}</td>
                  <td>${esc(i.kind ? formatStatus(i.kind) : "")}</td>
                  <td class="cell-nowrap">${esc(i.due_date ? formatDate(i.due_date) : "—")}</td>
                  <td>${esc(php(i.amount_cents))}</td>
                  <td>${esc(php(i.paid_cents))}</td>
                  <td>${esc(php(i.remaining_cents))}</td>
                  <td>${i.overdue ? `<span class="chip">Overdue</span>` : (i.due_today ? `<span class="chip">Due today</span>` : esc(i.status))}</td>
                  ${isOwner ? `<td>${i.remaining_cents > 0 ? `<button type="button" class="btn btn-solid pos-touch" data-pay-sched="${esc(i.id)}" data-rem="${i.remaining_cents}" data-contract="${esc(i.contract_id || "")}" data-event="${esc(i.event_id || "")}">Record payment</button>` : "Paid"}</td>` : ""}
                </tr>`).join("") || `<tr><td colspan="${isOwner ? 8 : 7}" class="muted">No payment schedules yet.</td></tr>`}
            </tbody>
          </table>
        </div>
      </section>`;

    panel.querySelector("[data-gen-sched-form]")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const contract_id = String(new FormData(e.target).get("contract_id") || "");
      try {
        await api("/api/payment-schedules", { method: "POST", body: { uuid: newUuid(), contract_id } });
        showToast("Payment schedule generated.");
        await render();
      } catch (err) { showToast(err.message, "error"); }
    });
    panel.querySelectorAll("[data-pay-sched]").forEach((b) => b.addEventListener("click", () => {
      const sid = b.dataset.paySched;
      const rem = Number(b.dataset.rem || 0);
      openModal({
        title: "Record event payment",
        body: `
          <form data-rec-pay-form>
            <label class="field"><span>Amount (PHP)</span><input name="amount" inputmode="decimal" required value="${(rem / 100).toFixed(2)}"></label>
            <label class="field"><span>Method</span>
              <select name="method"><option value="bank">Bank</option><option value="gcash">GCash</option><option value="cash">Cash</option><option value="card">Card</option></select>
            </label>
            <label class="field"><span>Short reference</span><input name="reference" maxlength="60"></label>
            <p class="row-actions"><button class="btn btn-solid pos-touch" type="submit">Save payment</button></p>
          </form>`
      });
      document.querySelector("[data-rec-pay-form]")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const amount = String(fd.get("amount") || "").trim();
        try {
          await api("/api/payment-schedules/payments", {
            method: "POST",
            body: {
              uuid: newUuid(),
              contract_id: b.dataset.contract || null,
              event_id: b.dataset.event || null,
              amount,
              method: String(fd.get("method") || "bank"),
              reference: String(fd.get("reference") || "").trim(),
              allocations: [{ schedule_id: sid, amount }]
            }
          });
          showToast("Payment recorded and allocated.");
          document.querySelector(".pos-modal-backdrop")?.remove();
          await render();
        } catch (err) { showToast(err.message, "error"); }
      });
    }));
  }

  async function renderCatalog(panel) {
    const [catData, invData] = await Promise.all([api("/api/pos/catalog"), api("/api/inventory/items")]);
    const items = catData.items || [];
    const invItems = invData.items || [];
    panel.innerHTML = `
      <section class="portal-card">
        <h2>Add POS item (Owner only)</h2>
        <form data-add-cat-form class="pos-form-grid">
          <label class="field"><span>Item name</span><input name="name" required maxlength="160"></label>
          <label class="field"><span>Category</span>
            <select name="category"><option value="expo">Expo</option><option value="food">Food &amp; beverage</option><option value="add-on">Add-on</option></select>
          </label>
          <label class="field"><span>Selling price (PHP)</span><input name="price" inputmode="decimal" required placeholder="100.00"></label>
          <label class="field"><span>Unit cost (PHP, Owner-only)</span><input name="cost" inputmode="decimal" placeholder="40.00"></label>
          <label class="field"><span>Linked stock item (optional)</span>
            <select name="inventory_item_id">
              <option value="">None</option>
              ${invItems.map((i) => `<option value="${esc(i.id)}">${esc(i.name)} (on hand: ${i.qty_on_hand})</option>`).join("")}
            </select>
          </label>
          <p class="row-actions"><button class="btn btn-solid pos-touch" type="submit">Add item</button></p>
        </form>
      </section>
      <section class="portal-card">
        <h2>POS catalog</h2>
        <div class="table-wrap">
          <table class="data">
            <thead><tr><th>Name</th><th>Category</th><th>Price</th><th>Cost</th><th>Active</th><th>Actions</th></tr></thead>
            <tbody>
              ${items.map((i) => `
                <tr>
                  <td>${esc(i.name)}</td>
                  <td>${esc(posCategory(i.category))}</td>
                  <td>${esc(php(i.price_cents))}</td>
                  <td>${esc(php(i.cost_cents))}</td>
                  <td>${i.active ? "Active" : "Inactive"}</td>
                  <td><button type="button" class="btn btn-ghost pos-touch" data-toggle-cat="${esc(i.id)}" data-active="${i.active ? 0 : 1}">${i.active ? "Deactivate" : "Activate"}</button></td>
                </tr>`).join("")}
            </tbody>
          </table>
        </div>
      </section>`;
    panel.querySelector("[data-add-cat-form]")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await api("/api/pos/catalog", {
          method: "POST",
          body: {
            uuid: newUuid(),
            name: String(fd.get("name") || "").trim(),
            category: String(fd.get("category") || "expo"),
            price: String(fd.get("price") || "").trim(),
            cost: String(fd.get("cost") || "0").trim() || "0",
            inventory_item_id: String(fd.get("inventory_item_id") || "") || null
          }
        });
        showToast("POS item added.");
        await loadBootstrap(false);
        await render();
      } catch (err) { showToast(err.message, "error"); }
    });
    panel.querySelectorAll("[data-toggle-cat]").forEach((b) => b.addEventListener("click", async () => {
      try {
        await api(`/api/pos/catalog/${encodeURIComponent(b.dataset.toggleCat)}`, {
          method: "PATCH",
          body: { uuid: newUuid(), active: Number(b.dataset.active) }
        });
        showToast("Item updated.");
        await loadBootstrap(false);
        await render();
      } catch (err) { showToast(err.message, "error"); }
    }));
  }

  async function renderReports(panel) {
    const q = `from=${encodeURIComponent(reportFrom)}&to=${encodeURIComponent(reportTo)}`;
    const [sum, disc, rec, revs, devs] = await Promise.all([
      api(`/api/pos/reports/summary?${q}`),
      api(`/api/pos/reports/discounts?${q}`),
      api(`/api/pos/reports/reconciliation?${q}`),
      api("/api/pos/reviews?status=open"),
      api("/api/pos/devices")
    ]);
    panel.innerHTML = `
      <section class="portal-card">
        <h2>Owner POS reports (Asia/Manila dates)</h2>
        <form data-rep-range class="pos-form-grid">
          <label class="field"><span>From</span><input type="date" name="from" value="${esc(reportFrom)}"></label>
          <label class="field"><span>To</span><input type="date" name="to" value="${esc(reportTo)}"></label>
          <p class="row-actions">
            <button class="btn btn-solid pos-touch" type="submit">Update</button>
            <button class="btn btn-ghost pos-touch" type="button" data-exp="sales:csv">Sales CSV</button>
            <button class="btn btn-ghost pos-touch" type="button" data-exp="sales:xlsx">Sales XLSX</button>
            <button class="btn btn-ghost pos-touch" type="button" data-exp="discounts:csv">Discounts CSV</button>
            <button class="btn btn-ghost pos-touch" type="button" data-exp="reconciliation:xlsx">Reconciliation XLSX</button>
          </p>
        </form>
        <div class="pos-totals" style="margin-top:1rem">
          <div><span>Net POS sales</span><strong>${esc(php(sum.totals.net_cents))}</strong></div>
          <div><span>Discounts</span><strong>${esc(php(sum.totals.discount_cents))}</strong></div>
          <div><span>Voids (${sum.totals.void_count})</span><strong>${esc(php(sum.totals.voided_cents))}</strong></div>
          <div><span>Cost</span><strong>${esc(php(sum.totals.cost_cents))}</strong></div>
          <div><span>Margin</span><strong>${esc(php(sum.totals.margin_cents))}</strong></div>
          <div><span>Event / Expo / Walk-in</span><strong>${esc(php(sum.by_channel.event.net_cents))} / ${esc(php(sum.by_channel.expo.net_cents))} / ${esc(php(sum.by_channel["walk-in"].net_cents))}</strong></div>
        </div>
      </section>

      <section class="portal-card">
        <h2>Discounts report (${disc.count} active · ${esc(php(disc.total_discount_cents))})</h2>
        <div class="table-wrap">
          <table class="data">
            <thead><tr><th>Sales slip</th><th>Date</th><th>Given by</th><th>Reason</th><th>Discount</th><th>Final total</th></tr></thead>
            <tbody>
              ${(disc.discounts || []).map((d) => `
                <tr>
                  <td>${esc(d.receipt_no)}</td><td>${esc(formatDate(d.business_date))}</td><td>${esc(d.discount_by_name || "")}</td>
                  <td>${esc(d.discount_reason || "")}</td><td>${esc(php(d.discount_cents))}</td><td>${esc(php(d.total_cents))}</td>
                </tr>`).join("") || `<tr><td colspan="6" class="muted">No discounts in this date range.</td></tr>`}
            </tbody>
          </table>
        </div>
      </section>

      <section class="portal-card">
        <h2>Reconciliation — ${rec.balanced ? "Balanced (₱0.00 difference)" : "Mismatch detected"}</h2>
        <div class="table-wrap">
          <table class="data">
            <thead><tr><th>Check</th><th>Expected</th><th>Actual</th><th>Difference</th></tr></thead>
            <tbody>
              ${(rec.differences || []).map((d) => `
                <tr>
                  <td>${esc(d.check)}</td>
                  <td>${d.expected_cents !== undefined ? esc(php(d.expected_cents)) : d.expected_qty}</td>
                  <td>${d.actual_cents !== undefined ? esc(php(d.actual_cents)) : d.actual_qty}</td>
                  <td>${d.diff_cents !== undefined ? esc(php(d.diff_cents)) : d.diff_qty}</td>
                </tr>`).join("")}
            </tbody>
          </table>
        </div>
      </section>

      <section class="portal-card">
        <h2>Owner review queue (${(revs.reviews || []).length} open)</h2>
        <div class="table-wrap">
          <table class="data">
            <thead><tr><th>Kind</th><th>Message</th><th>Time</th><th>Actions</th></tr></thead>
            <tbody>
              ${(revs.reviews || []).map((r) => `
                <tr>
                  <td>${esc(formatStatus(r.kind))}</td><td>${esc(r.message || "")}</td><td>${esc(formatDateTime(r.created_at))}</td>
                  <td><button type="button" class="btn btn-ghost pos-touch" data-ack-rev="${esc(r.id)}">Acknowledge</button></td>
                </tr>`).join("") || `<tr><td colspan="4" class="muted">No open review items.</td></tr>`}
            </tbody>
          </table>
        </div>
      </section>

      <section class="portal-card">
        <h2>POS devices (lost / stolen iPad revocation)</h2>
        <p class="tiny muted">Policy: Revoking an iPad ends its sessions immediately. Queued offline sales remain on the iPad and are rejected by the server until the Owner restores the device and the same user signs in again.</p>
        <div class="table-wrap">
          <table class="data">
            <thead><tr><th>Device</th><th>Last seen</th><th>Pending</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              ${(devs.devices || []).map((d) => `
                <tr>
                  <td>${esc(d.name)} <span class="tiny muted">(${esc(d.id)})</span></td>
                  <td>${esc(formatDateTime(d.last_seen_at))}</td>
                  <td>${d.pending_count || 0}</td>
                  <td>${d.revoked_at ? `Revoked (${esc(d.revoke_reason || "")})` : "Active"}</td>
                  <td>${d.revoked_at
                    ? `<button type="button" class="btn btn-solid pos-touch" data-restore-dev="${esc(d.id)}">Restore</button>`
                    : `<button type="button" class="btn btn-ghost pos-touch" data-revoke-dev="${esc(d.id)}">Revoke lost iPad</button>`}</td>
                </tr>`).join("") || `<tr><td colspan="5" class="muted">No POS devices registered yet.</td></tr>`}
            </tbody>
          </table>
        </div>
      </section>`;

    panel.querySelector("[data-rep-range]")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      reportFrom = String(fd.get("from") || reportFrom);
      reportTo = String(fd.get("to") || reportTo);
      render();
    });
    panel.querySelectorAll("[data-exp]").forEach((b) => b.addEventListener("click", async () => {
      const [rep, fmt] = b.dataset.exp.split(":");
      try { await downloadPosExport(rep, fmt, reportFrom, reportTo); }
      catch (err) { showToast(err.message, "error"); }
    }));
    panel.querySelectorAll("[data-ack-rev]").forEach((b) => b.addEventListener("click", async () => {
      try {
        await api(`/api/pos/reviews/${encodeURIComponent(b.dataset.ackRev)}/resolve`, { method: "POST", body: { uuid: newUuid(), action: "acknowledge", note: "Reviewed by Owner" } });
        showToast("Review resolved.");
        await render();
      } catch (err) { showToast(err.message, "error"); }
    }));
    panel.querySelectorAll("[data-revoke-dev]").forEach((b) => b.addEventListener("click", async () => {
      try {
        await api(`/api/pos/devices/${encodeURIComponent(b.dataset.revokeDev)}/revoke`, { method: "POST", body: { uuid: newUuid(), reason: "Revoked by Owner" } });
        showToast("iPad revoked and sessions terminated.");
        await render();
      } catch (err) { showToast(err.message, "error"); }
    }));
    panel.querySelectorAll("[data-restore-dev]").forEach((b) => b.addEventListener("click", async () => {
      try {
        await api(`/api/pos/devices/${encodeURIComponent(b.dataset.restoreDev)}/restore`, { method: "POST", body: { uuid: newUuid(), reason: "Restored by Owner" } });
        showToast("iPad restored.");
        await render();
      } catch (err) { showToast(err.message, "error"); }
    }));
  }

  async function render() {
    main.innerHTML = `
      <div class="pos-shell">
        <header class="portal-head">
          <div>
            <p class="kicker">Point of Sale</p>
            <h1>POS &amp; Money Tracking</h1>
          </div>
          <nav class="pos-tabs" aria-label="POS sections">
            ${tabs.map((t) => `<button type="button" class="btn ${activeTab === t.id ? "btn-solid" : "btn-ghost"} pos-touch" data-pos-tab="${t.id}">${esc(t.label)}</button>`).join("")}
          </nav>
        </header>
        <div class="portal-card em-sync-bar" data-pos-sync-bar></div>
        <div data-pos-panel></div>
      </div>`;
    main.querySelectorAll("[data-pos-tab]").forEach((b) => {
      b.addEventListener("click", () => { activeTab = b.dataset.posTab; render(); });
    });
    await renderSyncBar();
    const panel = main.querySelector("[data-pos-panel]");
    if (!panel) return;
    if (activeTab === "sell") await renderSell(panel);
    else if (activeTab === "shift") await renderShift(panel);
    else if (activeTab === "counts") await renderCounts(panel);
    else if (activeTab === "schedules" && canSchedules) await renderSchedules(panel);
    else if (activeTab === "catalog" && isOwner) await renderCatalog(panel);
    else if (activeTab === "reports" && isOwner) await renderReports(panel);
  }

  const onOnline = async () => {
    try {
      const res = await flushSyncQueue(user.id, api);
      if (res && !res.offline) {
        offlineMode = false;
        await loadBootstrap(true).catch(() => {});
        await render();
      }
    } catch {}
  };
  const onSyncChanged = () => { renderSyncBar().catch(() => {}); };
  window.addEventListener("online", onOnline);
  window.addEventListener("mg-sync-changed", onSyncChanged);
  const cleanup = () => {
    window.removeEventListener("online", onOnline);
    window.removeEventListener("mg-sync-changed", onSyncChanged);
  };
  window.addEventListener("hashchange", cleanup, { once: true });
  window.addEventListener("mg-signing-out", cleanup, { once: true });

  await loadBootstrap(true);
  await render();
}
