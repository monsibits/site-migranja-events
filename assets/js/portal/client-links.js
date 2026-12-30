// Client link controls for Sales quotes and contracts. Owner and Admin only, preview only.
import { api, escapeHtml } from "./api.js";

const esc = escapeHtml;

function onPreview() {
  const h = window.location.hostname || "";
  return h === "migranja-preview.pages.dev" || h.endsWith(".migranja-preview.pages.dev") || h === "localhost" || h === "127.0.0.1";
}

function linkUrl(path) {
  return `${window.location.origin}${path}`;
}

function when(iso) {
  return iso ? String(iso).slice(0, 10) : "";
}

export function addClientLinkButtons(panel, type, rows, roleName) {
  if (!onPreview() || (roleName !== "owner" && roleName !== "admin")) return;
  const attr = type === "quote" ? "printQuote" : "printContract";
  panel.querySelectorAll(`[data-${type === "quote" ? "print-quote" : "print-contract"}]`).forEach((printBtn) => {
    const id = printBtn.dataset[attr];
    if (!rows.some((r) => r.id === id)) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-ghost";
    btn.dataset.clientLink = id;
    btn.dataset.clientLinkType = type;
    btn.textContent = "Client link";
    printBtn.insertAdjacentElement("afterend", btn);
    btn.addEventListener("click", () => openLinks(panel, type, id));
  });
}

async function openLinks(panel, type, id) {
  let box = panel.querySelector("[data-client-links-panel]");
  if (!box) {
    box = document.createElement("section");
    box.className = "portal-card";
    box.dataset.clientLinksPanel = "";
    panel.prepend(box);
  }
  box.innerHTML = `<p class="muted">Loading client links…</p>`;
  const key = type === "quote" ? "quote_id" : "contract_id";
  let links = [];
  try {
    links = (await api(`/api/client-links?${key}=${encodeURIComponent(id)}`)).links || [];
  } catch (err) {
    box.innerHTML = `<p class="form-error">${esc(err.message || "Could not load client links.")}</p>`;
    return;
  }
  box.innerHTML = `
    <h2>Client link</h2>
    <p class="muted tiny">A private link lets this client see only this ${esc(type)} and its payment schedule. It expires after 30 days, and you can turn it off anytime.</p>
    <div class="row-actions"><button class="btn btn-solid" type="button" data-create-link>Create link</button></div>
    <div data-new-link></div>
    ${links.length ? `<div class="table-wrap"><table class="data">
      <thead><tr><th>Created</th><th>Expires</th><th>Status</th><th></th></tr></thead>
      <tbody>${links.map((l) => `<tr>
        <td>${esc(when(l.created_at))}</td>
        <td>${esc(when(l.expires_at))}</td>
        <td>${esc(l.state)}</td>
        <td class="row-actions">${l.state === "active" ? `<button class="btn btn-ghost" type="button" data-revoke-link="${esc(l.id)}">Revoke</button>` : ""}</td>
      </tr>`).join("")}</tbody>
    </table></div>` : `<p class="muted tiny">No client links for this ${esc(type)} yet.</p>`}
    <p class="form-error" data-link-error hidden></p>
  `;
  box.scrollIntoView({ block: "nearest" });
  const fail = (msg) => {
    const e = box.querySelector("[data-link-error]");
    e.hidden = false;
    e.textContent = msg;
  };
  box.querySelector("[data-create-link]").addEventListener("click", async () => {
    try {
      const res = await api("/api/client-links", { method: "POST", body: { [key]: id } });
      await openLinks(panel, type, id);
      const slot = panel.querySelector("[data-new-link]");
      const url = linkUrl(res.path);
      slot.innerHTML = `<p>New link. Copy it now; it is shown only once.</p>
        <div class="field"><label for="client-link-url">Client link</label><input id="client-link-url" readonly value="${esc(url)}"></div>
        <button class="btn btn-ghost" type="button" data-copy-link>Copy link</button> <span class="muted tiny" data-copy-note></span>`;
      slot.querySelector("[data-copy-link]").addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(url);
          slot.querySelector("[data-copy-note]").textContent = "Copied.";
        } catch {
          slot.querySelector("#client-link-url").select();
          slot.querySelector("[data-copy-note]").textContent = "Press Ctrl+C or long-press to copy.";
        }
      });
    } catch (err) {
      fail(err.message || "Could not create the link.");
    }
  });
  box.querySelectorAll("[data-revoke-link]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await api(`/api/client-links/${encodeURIComponent(btn.dataset.revokeLink)}/revoke`, { method: "POST", body: {} });
        await openLinks(panel, type, id);
      } catch (err) {
        fail(err.message || "Could not revoke the link.");
      }
    });
  });
}
