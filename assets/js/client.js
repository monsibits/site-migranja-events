import { formatDate, formatMoney, formatStatus } from "./format.js";
// Client document page. The private token arrives in the URL fragment, which browsers never send
// to a server. It is read once, removed from the address bar, and sent only in a POST body.
const API = "https://migranja-portal-preview.migranja-events.workers.dev";
const UNAVAILABLE = "This link is no longer available. Please contact Mi Granja Events and we will gladly send you a new one. Salamat po!";

const main = document.getElementById("client-main");

const CLIENT_TOKEN_KEY = "mg_client_link";
const validToken = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);

function forgetClientToken() {
  try { window.sessionStorage.removeItem(CLIENT_TOKEN_KEY); } catch { /* Storage may be unavailable. */ }
}

function takeToken() {
  const hasFragment = Boolean(window.location.hash);
  const raw = (window.location.hash || "").replace(/^#/, "");
  if (window.location.hash || window.location.search) {
    history.replaceState(null, "", window.location.pathname);
  }
  if (hasFragment) {
    forgetClientToken();
    if (!validToken(raw)) return "";
    try { window.sessionStorage.setItem(CLIENT_TOKEN_KEY, raw); } catch { /* The current page can still use the link. */ }
    return raw;
  }
  try {
    const saved = window.sessionStorage.getItem(CLIENT_TOKEN_KEY);
    if (validToken(saved)) return saved;
    if (saved !== null) forgetClientToken();
  } catch { /* No saved link is available. */ }
  return "";
}

function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = String(text);
  if (cls) node.className = cls;
  return node;
}

function money(value) {
  return formatMoney(Number(value || 0));
}

function showMessage(text) {
  main.replaceChildren(el("div", null, "client-card"));
  const card = main.firstChild;
  card.append(el("h2", "Sorry, we can't open this page"), el("p", text));
}

function shortDate(value) {
  if (!value) return "—";
  return formatDate(value) || String(value);
}

function statusLine(value, suffix = "") {
  const key = String(value || "").replace(/[^a-z]/gi, "").toLowerCase();
  const line = el("p", null, "client-muted client-status-row");
  line.append(el("span", "Status: "), el("span", formatStatus(value), `client-status client-status--${key}`));
  if (suffix) line.append(el("span", suffix));
  return line;
}

function scheduleList(rows) {
  const list = el("div", null, "client-schedule");
  rows.forEach((r) => {
    const item = el("div", null, "client-schedule__item");
    const head = el("div", null, "client-schedule__head");
    head.append(el("strong", formatStatus(r.kind)), el("span", formatStatus(r.status), `client-status client-status--${String(r.status || "").replace(/[^a-z]/gi, "")}`));
    const meta = el("dl", null, "client-schedule__meta");
    [["Due", shortDate(r.due_date)], ["Amount", money(r.amount)], ["Paid", money(r.paid)]].forEach(([k, v]) => {
      const field = el("div", null, "client-schedule__field");
      field.append(el("dt", k), el("dd", v));
      meta.append(field);
    });
    item.append(head, meta);
    list.append(item);
  });
  return list;
}

function table(headers, rows) {
  const t = el("table", null, "client-table");
  const thead = el("thead");
  const hr = el("tr");
  headers.forEach((h) => hr.append(el("th", h.label, h.num ? "num" : "")));
  thead.append(hr);
  const tbody = el("tbody");
  rows.forEach((cells) => {
    const tr = el("tr");
    cells.forEach((c, i) => tr.append(el("td", c, headers[i].num ? "num" : "")));
    tbody.append(tr);
  });
  t.append(thead, tbody);
  return t;
}

function card(title) {
  const c = el("section", null, "client-card");
  c.append(el("h2", title));
  return c;
}

let signedRenderer = null;
export function setSignedRenderer(fn) { signedRenderer = fn; }

function render(doc, data) {
  const nodes = [];
  const hello = card(`Hello, ${doc.client_name || "there"}!`);
  const bits = [doc.event_date ? `Event date: ${shortDate(doc.event_date)}` : "", doc.venue ? `Venue: ${doc.venue}` : ""].filter(Boolean);
  hello.append(el("p", "Here are your documents from Mi Granja Events. Salamat for choosing us!"));
  if (bits.length) hello.append(el("p", bits.join(" · "), "client-muted"));
  nodes.push(hello);

  if (doc.quote) {
    const q = card(`Quote ${doc.quote.number || ""}`);
    q.append(statusLine(doc.quote.status, doc.quote.valid_until ? ` · Valid until ${shortDate(doc.quote.valid_until)}` : ""));
    if (doc.quote.lines && doc.quote.lines.length) {
      q.append(table(
        [{ label: "Item" }, { label: "Qty", num: true }, { label: "Amount", num: true }],
        doc.quote.lines.map((l) => [l.label, l.qty, money(l.amount)])
      ));
    }
    if (doc.quote.discount) q.append(el("p", `Discount: ${money(doc.quote.discount)}`));
    q.append(el("p", `Quote total: ${money(doc.quote.total)}`));
    if (data && data.signing && data.signing.signed && doc.contract) {
      const details = el("details", null, "client-quote-details");
      details.append(el("summary", `Original quote ${doc.quote.number || ""}`.trim()));
      details.append(...[...q.children].slice(1));
      const collapsed = el("section", null, "client-card");
      collapsed.append(details);
      nodes.push(collapsed);
    } else {
      nodes.push(q);
    }
  }

  if (doc.contract) {
    const isSigned = Boolean(signedRenderer && data && data.signing && data.signing.signed);
    const c = card(`Contract ${doc.contract.number || ""}`);
    c.append(statusLine(doc.contract.status, doc.contract.signed_at ? ` · Signed ${shortDate(doc.contract.signed_at)}` : ""));
    c.append(el("p", `Contract total: ${money(doc.contract.total)} · Reservation: ${money(doc.contract.deposit_due)}`));
    if (doc.contract.terms && !isSigned) {
      c.append(el("h3", "Terms"), el("p", doc.contract.terms, "client-terms"));
    }
    if (isSigned) {
      c.classList.add("client-signed-card");
      c.querySelector("h2").textContent = `Signed contract ${doc.contract.number || ""}`.trim();
      const signed = signedRenderer(data.signing);
      // Combine the contract summary and signed copy into one card.
      for (const child of [...signed.children].slice(1)) c.append(child);
    }
    nodes.push(c);
  }

  const s = card("Payment schedule");
  if (doc.schedule && doc.schedule.length) {
    s.append(scheduleList(doc.schedule));
  } else {
    s.append(el("p", "No payment schedule has been set yet.", "client-muted"));
  }
  nodes.push(s);

  const b = card("Your balance");
  const grid = el("div", null, "client-balance");
  [["Total", doc.balance.total], ["Paid so far", doc.balance.paid], ["Balance", doc.balance.balance]].forEach(([label, value]) => {
    const d = el("div");
    d.append(el("span", label), el("strong", money(value)));
    grid.append(d);
  });
  b.append(grid);
  nodes.push(b);
  if (extras) nodes.push(...extras(doc, data || {}));
  main.replaceChildren(...nodes);
}

// Slice 2 adds payment proof upload, signing and the signed copy.
let extras = null;
export function setExtras(fn) { extras = fn; }

let token = "";
let showingDocument = false;
let lastState = "";
let checking = false;
const POLL_MS = 60000;

async function fetchDocument() {
  const res = await fetch(`${API}/api/client/view`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
    cache: "no-store",
    referrerPolicy: "no-referrer",
    credentials: "omit"
  });
  const data = await res.json().catch(() => ({}));
  return { res, data };
}

function clearDocument(text) {
  showingDocument = false;
  token = "";
  forgetClientToken();
  showMessage(text);
}

// Checks the link again, so a link revoked while the page is open stops showing the documents.
async function recheck() {
  if (!token || !showingDocument || checking) return;
  checking = true;
  try {
    const { res, data } = await fetchDocument();
    if (res.status === 404 || res.status === 403 || (res.ok && !data.document)) {
      clearDocument(data.message || UNAVAILABLE);
    } else if (res.ok && data.document) {
      const state = JSON.stringify([data.document, data.signing, data.proofs]);
      if (state !== lastState) {
        lastState = state;
        render(data.document, data);
      }
    }
  } catch {
    // Keep the current view when the connection drops; the next check tries again.
  } finally {
    checking = false;
  }
}

async function load() {
  token = takeToken();
  if (!token) return showMessage(UNAVAILABLE);
  try {
    const { res, data } = await fetchDocument();
    if (!res.ok || !data.document) {
      if ([401, 403, 404, 410].includes(res.status) || res.ok) {
        token = "";
        forgetClientToken();
      }
      return showMessage(data.message || UNAVAILABLE);
    }
    lastState = JSON.stringify([data.document, data.signing, data.proofs]);
    render(data.document, data);
    showingDocument = true;
  } catch {
    showMessage("We couldn't load your documents right now. Please check your connection and try again.");
  }
}

window.addEventListener("focus", recheck);
window.addEventListener("pageshow", recheck);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") recheck();
});
const pollTimer = setInterval(recheck, POLL_MS);
if (typeof pollTimer.unref === "function") pollTimer.unref();

// Started by the page entry module after the extra sections are registered.
export function startClient() { return load(); }

export function clientContext() {
  return { api: API, token: () => token, unavailable: UNAVAILABLE, clear: clearDocument, el, card, money, shortDate, reload: recheck, showing: () => showingDocument };
}
