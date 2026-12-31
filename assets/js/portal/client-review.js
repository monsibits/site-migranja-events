import { formatMoney, formatStatus, statusBadge } from "../format.js";
// Owner and Admin review for client payment proofs, signed copies, follow-ups and contract versions.
// Preview only. Payment proofs are never recorded as payments here.
import { api, escapeHtml, formatDate } from "./api.js";

const esc = escapeHtml;

function onPreview() {
  const h = window.location.hostname || "";
  return h === "migranja-preview.pages.dev" || h.endsWith(".migranja-preview.pages.dev") || h === "localhost" || h === "127.0.0.1";
}

function money(value) {
  return formatMoney(Number(value || 0));
}

function day(value) {
  return value ? (formatDate(value) || "—") : "—";
}

function panelBox(panel, attr) {
  let box = panel.querySelector(`[${attr}]`);
  if (!box) {
    box = document.createElement("section");
    box.className = "portal-card";
    box.setAttribute(attr, "");
    panel.prepend(box);
  }
  return box;
}

export function addContractReviewButtons(panel, rows, roleName) {
  if (!onPreview() || (roleName !== "owner" && roleName !== "admin")) return;
  panel.querySelectorAll("[data-print-contract]").forEach((printBtn) => {
    const id = printBtn.dataset.printContract;
    const row = rows.find((r) => r.id === id);
    if (!row) return;
    const actions = printBtn.parentElement;
    if (row.status === "signed") {
      if (roleName !== "owner") return;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-ghost";
      btn.dataset.signedCopy = id;
      btn.textContent = "Signed copy";
      actions.append(btn);
      btn.addEventListener("click", () => showSignedCopy(panel, id));
    } else {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-ghost";
      btn.dataset.newVersion = id;
      btn.textContent = "New version";
      actions.append(btn);
      btn.addEventListener("click", async () => {
        if (!window.confirm("Create a new version of this contract? The client will need to review the latest version before signing.")) return;
        try {
          const res = await api(`/api/contracts/${encodeURIComponent(id)}/new-version`, { method: "POST", body: {} });
          window.alert(`Contract version ${res.version} is ready. The client will sign this version.`);
        } catch (err) {
          window.alert(err.message || "Could not create a new version.");
        }
      });
    }
  });
}

function signedCopyHtml(copy, includeMeta) {
  const c = copy.contract || {};
  const lines = Array.isArray(c.lines) ? c.lines : [];
  return `
    <div class="signed-copy" data-signed-copy-doc>
      <h3>Contract ${esc(c.number || "")} · Version ${esc(c.version || 1)}</h3>
      <p><strong>Client:</strong> ${esc(c.client_name || "")}</p>
      <p><strong>Event:</strong> ${esc([c.event_date && formatDate(c.event_date), c.venue].filter(Boolean).join(" · ") || "—")}</p>
      ${lines.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>Item</th><th>Qty</th><th>Amount</th></tr></thead><tbody>
        ${lines.map((l) => `<tr><td>${esc(l.label || "")}</td><td>${esc(l.qty ?? "")}</td><td>${money(l.amount)}</td></tr>`).join("")}
      </tbody></table></div>` : ""}
      <p><strong>Total:</strong> ${money(c.total)} · <strong>Reservation:</strong> ${money(c.deposit_due)}</p>
      ${c.terms ? `<p><strong>Terms</strong></p><p style="white-space:pre-wrap">${esc(c.terms)}</p>` : ""}
      <p><strong>Signed by:</strong> ${esc(copy.signer_name || "")}</p>
      <p><strong>Signed at:</strong> ${esc(copy.signed_at_manila || "")}</p>
      <p><strong>Agreement:</strong> ${esc(copy.consent_text || "")}</p>
      <p class="muted tiny"><strong>Document hash (SHA-256):</strong> <code>${esc(copy.document_hash || "")}</code></p>
      ${includeMeta ? `<p class="muted tiny">IP: ${esc(copy.ip || "—")} · Browser: ${esc(copy.user_agent || "—")}</p>` : ""}
      <img src="${esc(copy.signature_png || "")}" alt="Signature of ${esc(copy.signer_name || "")}" style="max-width:320px;height:auto;border-bottom:1px solid #999">
    </div>`;
}

async function showSignedCopy(panel, contractId) {
  const box = panelBox(panel, "data-signed-copy-panel");
  box.innerHTML = `<p class="muted">Loading signed copy…</p>`;
  try {
    const res = await api(`/api/contracts/${encodeURIComponent(contractId)}/signed-copy`);
    box.innerHTML = `<h2>Signed copy</h2>${signedCopyHtml(res.signed_copy, true)}
      <div class="row-actions"><button class="btn btn-solid" type="button" data-print-signed>Print signed copy</button></div>`;
    box.querySelector("[data-print-signed]").addEventListener("click", () => window.print());
    box.scrollIntoView({ block: "nearest" });
  } catch (err) {
    box.innerHTML = `<p class="form-error">${esc(err.message || "Could not load the signed copy.")}</p>`;
  }
}

export async function renderFollowUps(panel) {
  panel.innerHTML = `<p class="muted">Loading follow-ups…</p>`;
  let data;
  try {
    data = await api("/api/follow-ups");
  } catch (err) {
    panel.innerHTML = `<p class="form-error">${esc(err.message || "Could not load follow-ups.")}</p>`;
    return;
  }
  const leads = data.leads || [];
  const undated = data.no_follow_up_date || [];
  const quotes = data.quotes || [];
  const stateLabel = { expired: "Expired", expires_today: "Expires today", expiring_soon: "Expiring soon" };
  const leadTable = (rows, empty) => rows.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>Lead</th><th>Status</th><th>Event</th><th>Follow up on</th><th></th></tr></thead><tbody>
        ${rows.map((l) => `<tr data-followup-lead="${esc(l.id)}">
          <td>${esc(l.name || "")}</td><td>${esc(formatStatus(l.status))}</td>
          <td>${esc([l.event_date && formatDate(l.event_date), l.venue].filter(Boolean).join(" · ") || "—")}</td>
          <td>${esc(l.follow_up_on || "—")}${l.follow_up_on && l.follow_up_on <= data.today ? " · Due" : l.follow_up_on ? " · Upcoming" : ""}</td>
          <td class="row-actions"><input type="date" aria-label="Follow-up date for ${esc(l.name || "")}" value="${esc(l.follow_up_on || "")}" data-fu-date="${esc(l.id)}">
            <button class="btn btn-ghost" type="button" data-fu-save="${esc(l.id)}">Save</button></td>
        </tr>`).join("")}</tbody></table></div>` : `<p class="muted tiny">${esc(empty)}</p>`;
  panel.innerHTML = `
    <section class="portal-card">
      <h2>Follow-ups</h2>
      <p class="muted tiny">Today is ${esc(data.today)} (Manila time). A lead is due when its follow-up date is today or earlier. Quotes expiring within 7 days or already past are listed. Nothing is sent automatically; please contact the client yourself.</p>
      <div data-followups-dated>
      <h3>Leads to follow up</h3>
      ${leadTable(leads, "No leads need a follow-up right now.")}
      </div>
      <div data-followups-undated>
      <h3>No follow-up date</h3>
      ${leadTable(undated, "Every open lead has a follow-up date.")}
      </div>
      <h3>Quote expiry</h3>
      ${quotes.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>Quote</th><th>Client</th><th>Status</th><th>Valid until</th><th></th></tr></thead><tbody>
        ${quotes.map((q) => `<tr><td>${esc(q.number || "")}</td><td>${esc(q.client_name || "")}</td><td>${esc(formatStatus(q.status))}</td>
          <td>${esc(q.valid_until ? formatDate(q.valid_until) : "")}</td><td>${esc(stateLabel[q.state] || q.state || "")}</td></tr>`).join("")}</tbody></table></div>` : `<p class="muted tiny">No quotes are expiring soon.</p>`}
      <p class="form-error" data-fu-error hidden></p>
    </section>`;
  panel.querySelectorAll("[data-fu-save]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.fuSave;
      const input = panel.querySelector(`[data-fu-date="${CSS.escape(id)}"]`);
      try {
        await api(`/api/leads/${encodeURIComponent(id)}/follow-up`, { method: "POST", body: { follow_up_on: input.value } });
        await renderFollowUps(panel);
      } catch (err) {
        const e = panel.querySelector("[data-fu-error]");
        e.hidden = false;
        e.textContent = err.message || "Could not save the follow-up date.";
      }
    });
  });
}

export async function renderProofReview(panel) {
  panel.innerHTML = `<p class="muted">Loading payment proofs…</p>`;
  let proofs = [];
  try {
    proofs = (await api("/api/payment-proofs")).proofs || [];
  } catch (err) {
    panel.innerHTML = `<p class="form-error">${esc(err.message || "Could not load payment proofs.")}</p>`;
    return;
  }
  panel.innerHTML = `
    <section class="portal-card">
      <h2>Payment proofs from clients</h2>
      <p class="muted tiny">Uploading a proof never marks a payment as paid. Check each proof, record the payment manually in Payments, then mark the proof as reviewed.</p>
      ${proofs.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>Received</th><th>Client</th><th>Document</th><th>File</th><th>Status</th><th></th></tr></thead><tbody>
        ${proofs.map((p) => `<tr><td class="cell-nowrap">${esc(day(p.created_at))}</td><td>${esc(p.client_name || "—")}</td><td class="cell-nowrap">${esc(p.document_number || "—")}</td>
          <td>${esc(p.filename || p.mime || "")}</td><td>${esc(formatStatus(p.status))}</td>
          <td class="row-actions"><button class="btn btn-ghost" type="button" data-open-proof="${esc(p.id)}">Review</button></td></tr>`).join("")}
      </tbody></table></div>` : `<p class="muted tiny">No payment proofs yet.</p>`}
    </section>
    <div data-proof-detail></div>`;
  panel.querySelectorAll("[data-open-proof]").forEach((btn) => {
    btn.addEventListener("click", () => showProof(panel, btn.dataset.openProof));
  });
}

async function showProof(panel, id) {
  const slot = panel.querySelector("[data-proof-detail]");
  slot.innerHTML = `<p class="muted">Loading proof…</p>`;
  let data;
  try {
    data = await api(`/api/payment-proofs/${encodeURIComponent(id)}`);
  } catch (err) {
    slot.innerHTML = `<p class="form-error">${esc(err.message || "Could not load the proof.")}</p>`;
    return;
  }
  const p = data.proof || {};
  const schedule = data.schedule || [];
  const file = p.file_data_url || "";
  const preview = p.mime === "application/pdf"
    ? `<p><button class="btn btn-ghost" type="button" data-download-proof>Download PDF proof</button></p>`
    : `<img src="${esc(file)}" alt="Payment proof" style="max-width:100%;height:auto;border:1px solid #eadfd3;border-radius:8px">`;
  slot.innerHTML = `
    <section class="portal-card">
      <h2 class="proof-review-title">Proof for ${esc(p.client_name || "client")} ${esc(p.contract_number || "")}</h2>
      <div class="proof-review-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:16px">
        <div>
          <h3>Uploaded proof</h3>
          <p class="muted tiny">${esc(p.filename || "")} · ${esc(p.mime || "")} · ${esc(day(p.created_at))} · ${esc(formatStatus(p.status))}</p>
          ${p.note ? `<p>Client note: ${esc(p.note)}</p>` : ""}
          ${preview}
        </div>
        <div>
          <h3>Payment schedule</h3>
          ${schedule.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>Item</th><th>Due</th><th>Amount</th><th>Paid</th><th>Status</th></tr></thead><tbody>
            ${schedule.map((s) => `<tr><td>${esc(s.kind ? formatStatus(s.kind) : "")}</td><td>${esc(s.due_date ? formatDate(s.due_date) : "—")}</td><td>${money(s.amount)}</td><td>${money(s.paid)}</td><td>${esc(s.status ? formatStatus(s.status) : "")}</td></tr>`).join("")}
          </tbody></table></div>` : `<p class="muted tiny">No payment schedule yet.</p>`}
        </div>
      </div>
      <p><strong>Next step:</strong> ${esc(data.next_step || "Record the payment manually in Sales → Payments.")}</p>
      ${p.status !== "reviewed" ? `<button class="btn btn-solid" type="button" data-mark-reviewed>Mark proof as reviewed</button>` : `<p class="muted tiny">This proof is marked as reviewed.</p>`}
      <p class="form-error" data-proof-error hidden></p>
    </section>`;
  const dl = slot.querySelector("[data-download-proof]");
  if (dl) {
    dl.addEventListener("click", () => {
      const bin = atob(file.split(",")[1] || "");
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = p.filename || "payment-proof.pdf";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    });
  }
  const mark = slot.querySelector("[data-mark-reviewed]");
  if (mark) {
    mark.addEventListener("click", async () => {
      try {
        await api(`/api/payment-proofs/${encodeURIComponent(id)}/reviewed`, { method: "POST", body: {} });
        await renderProofReview(panel);
      } catch (err) {
        const e = slot.querySelector("[data-proof-error]");
        e.hidden = false;
        e.textContent = err.message || "Could not update the proof.";
      }
    });
  }
  slot.scrollIntoView({ block: "nearest" });
}
