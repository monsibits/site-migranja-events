// Client document page. The private token arrives in the URL fragment, which browsers never send
// to a server. It is read once, removed from the address bar, and sent only in a POST body.
const API = "https://migranja-portal-preview.migranja-events.workers.dev";
const UNAVAILABLE = "This link is no longer available. Please contact Mi Granja Events and we will gladly send you a new one. Salamat po!";

const main = document.getElementById("client-main");

function takeToken() {
  const raw = (window.location.hash || "").replace(/^#/, "");
  if (window.location.hash || window.location.search) {
    history.replaceState(null, "", window.location.pathname);
  }
  return /^[A-Za-z0-9_-]{43}$/.test(raw) ? raw : "";
}

function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = String(text);
  if (cls) node.className = cls;
  return node;
}

function money(value) {
  return "₱" + Number(value || 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function showMessage(text) {
  main.replaceChildren(el("div", null, "client-card"));
  const card = main.firstChild;
  card.append(el("h2", "Sorry, we can't open this page"), el("p", text));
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

function render(doc) {
  const nodes = [];
  const hello = card(`Hello, ${doc.client_name || "there"}!`);
  const bits = [doc.event_date ? `Event date: ${doc.event_date}` : "", doc.venue ? `Venue: ${doc.venue}` : ""].filter(Boolean);
  hello.append(el("p", "Here are your documents from Mi Granja Events. Salamat for choosing us!"));
  if (bits.length) hello.append(el("p", bits.join(" · "), "client-muted"));
  nodes.push(hello);

  if (doc.quote) {
    const q = card(`Quote ${doc.quote.number || ""}`);
    q.append(el("p", `Status: ${doc.quote.status || ""}${doc.quote.valid_until ? ` · Valid until ${doc.quote.valid_until}` : ""}`, "client-muted"));
    if (doc.quote.lines && doc.quote.lines.length) {
      q.append(table(
        [{ label: "Item" }, { label: "Qty", num: true }, { label: "Amount", num: true }],
        doc.quote.lines.map((l) => [l.label, l.qty, money(l.amount)])
      ));
    }
    if (doc.quote.discount) q.append(el("p", `Discount: ${money(doc.quote.discount)}`));
    q.append(el("p", `Quote total: ${money(doc.quote.total)}`));
    nodes.push(q);
  }

  if (doc.contract) {
    const c = card(`Contract ${doc.contract.number || ""}`);
    c.append(el("p", `Status: ${doc.contract.status || ""}${doc.contract.signed_at ? ` · Signed ${String(doc.contract.signed_at).slice(0, 10)}` : ""}`, "client-muted"));
    c.append(el("p", `Contract total: ${money(doc.contract.total)} · Reservation: ${money(doc.contract.deposit_due)}`));
    if (doc.contract.terms) {
      c.append(el("h3", "Terms"), el("p", doc.contract.terms, "client-terms"));
    }
    nodes.push(c);
  }

  const s = card("Payment schedule");
  if (doc.schedule && doc.schedule.length) {
    s.append(table(
      [{ label: "Payment" }, { label: "Due" }, { label: "Amount", num: true }, { label: "Paid", num: true }, { label: "Status" }],
      doc.schedule.map((r) => [r.kind, r.due_date || "—", money(r.amount), money(r.paid), r.status])
    ));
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
  main.replaceChildren(...nodes);
}

async function load() {
  const token = takeToken();
  if (!token) return showMessage(UNAVAILABLE);
  try {
    const res = await fetch(`${API}/api/client/view`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
      cache: "no-store",
      referrerPolicy: "no-referrer",
      credentials: "omit"
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.document) return showMessage(data.message || UNAVAILABLE);
    render(data.document);
  } catch {
    showMessage("We couldn't load your documents right now. Please check your connection and try again.");
  }
}

load();
