// Printable post-event report. All dates and times are shown in Manila time.
import { api, downloadPostEventCsv, escapeHtml, formatDate, formatDateTime } from "./api.js";
import { deleteOfflineReport, getOfflineReport, getPendingOps, saveOfflineReport } from "./offline-db.js";

const esc = escapeHtml;
const money = (cents) => new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(cents || 0) / 100);
const when = (value) => {
  if (!value) return "—";
  if (/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return value;
  let v = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return formatDate(v, { month: "short" });
  if (!/(Z|[+-]\d\d:?\d\d)$/i.test(v)) {
    // Values without a zone are UTC timestamps, as stored by the server.
    if (v.includes("T") || v.includes(" ")) v = v.replace(" ", "T") + "Z";
  }
  return formatDateTime(v);
};
// Keep dates, times and clock ranges on one line when the report is printed.
const dateParts = /((?:(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\s+)?(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+\d{4}(?:,?\s+(?:at\s+)?\d{1,2}:\d{2}(?:\s?[AP]M)?)?|\b\d{1,2}\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{4}(?:,?\s+(?:at\s+)?\d{1,2}:\d{2}(?:\s?[AP]M)?)?|\b\d{4}-\d{2}-\d{2}\b|\b\d{2}:\d{2}(?:–\d{2}:\d{2})?\b)/gi;
const reportCell = (value) => String(value ?? "—").split(dateParts).map((part, i) => i % 2 ? `<span class="per-nowrap">${esc(part)}</span>` : esc(part)).join("");
const table = (headers, rows, empty = "None recorded.") => rows.length
  ? `<div class="table-wrap"><table class="data"><thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, index) => `<td data-label="${esc(headers[index])}">${reportCell(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
  : `<p class="muted">${esc(empty)}</p>`;
const section = (title, summary, body, key = "") => `<section class="portal-card per-section" ${key ? `data-report-section="${esc(key)}"` : ""}><h2>${esc(title)}</h2>${summary ? `<p>${esc(summary)}</p>` : ""}${body}</section>`;

function checkSection(title, data, key) {
  return section(title, `${data.completed} of ${data.total} ${key === "turnovers" ? "signed off" : "completed"}`,
    table(["Checklist", "Status", "Items", "Signed off"], data.items.map((c) => [
      c.title, c.status, `${c.items_done} of ${c.items_total}`, c.signed_off_at ? `${when(c.signed_off_at)}${c.signed_off_by ? ` · ${c.signed_off_by}` : ""}` : "—"
    ])), key);
}

function statusHtml(r, pending) {
  const reasons = [...r.incomplete_reasons];
  if (pending) reasons.push(`${pending} unsynced change${pending === 1 ? "" : "s"} on this device`);
  const status = reasons.length ? "Incomplete" : "Complete";
  return `<p><strong class="chip" data-report-status="${status}">${status}</strong>${reasons.length ? ` ${esc(reasons.join("; "))}` : ""}</p>`;
}

async function pendingFor(user, eventId) {
  try {
    const ops = await getPendingOps(user.id);
    return ops.filter((op) => {
      const id = op.payload?.event_id || op.event_id;
      return !id || id === eventId;
    }).length;
  } catch { return 0; }
}

export async function viewPostEventReport(main, user, eventId) {
  const manager = user.role === "owner" || user.role === "admin";
  if (!eventId) {
    main.innerHTML = `<div class="per"><div class="page-head"><div><h1>Post-event reports</h1></div></div><p class="muted">Loading…</p></div>`;
    try {
      const { events } = await api("/api/post-event-report");
      main.innerHTML = `<div class="per"><div class="page-head"><div><h1>Post-event reports</h1></div></div>
        ${events.length ? `<section class="portal-card"><ul class="stack-list per-list">${events.map((e) => `<li><a class="per-link" href="#/post-event-report?event=${encodeURIComponent(e.id)}">${esc(formatDate(e.date, { month: "short" }))} · ${esc(e.title || "Event")}</a></li>`).join("")}</ul></section>` : `<p>No events available.</p>`}</div>`;
    } catch (err) {
      main.innerHTML = `<div class="per"><h1>Post-event reports</h1><p role="alert">${esc(err.message)}</p></div>`;
    }
    return;
  }
  const path = `/api/post-event-report/${encodeURIComponent(eventId)}`;
  let report = null, offlineAt = null;
  try {
    report = (await api(path)).report;
  } catch (err) {
    if (err.status === 403 || err.status === 404) await deleteOfflineReport(user.id, eventId).catch(() => {});
    else if (!err.status) {
      const saved = await getOfflineReport(user.id, eventId).catch(() => null);
      if (saved) { report = saved.report; offlineAt = saved.saved_at; }
    }
    if (!report) {
      main.innerHTML = `<div class="per"><h1>Post-event report</h1><section class="portal-card"><p role="alert">${esc(err.status ? err.message : "You are offline and this report is not downloaded on this device.")}</p></section></div>`;
      return;
    }
  }
  const pending = await pendingFor(user, eventId);
  const e = report.event;
  const f = user.role === "owner" && !offlineAt ? report.finances : null;
  const incidentRows = (list) => list.map((i) => [i.type, i.severity, i.detail, i.resolved_at ? `${when(i.resolved_at)}${i.resolution_notes ? ` · ${i.resolution_notes}` : ""}` : when(i.created_at)]);
  const fb = report.feedback || {};

  main.innerHTML = `<div class="per" data-post-event-report="${esc(e.id)}">
    <div class="page-head"><div><p class="kicker">Post-event report</p><h1>${esc(e.title || e.client || "Event")}</h1></div></div>
    <div class="per-actions">
      <a class="btn btn-ghost" href="#/post-event-report">All reports</a>
      <button class="btn btn-solid" type="button" data-report-print>Print</button>
      <button class="btn btn-ghost" type="button" data-report-csv ${offlineAt ? "disabled" : ""}>Download CSV</button>
      <button class="btn btn-ghost" type="button" data-report-download ${offlineAt ? "disabled" : ""}>Download operational copy for offline</button>
    </div>
    <p class="per-message" data-report-message role="status">${offlineAt ? `Offline operational copy downloaded ${esc(when(offlineAt))} Manila time.` : ""}</p>
    <div class="per-stack">
      ${section("Event", "", `<div data-report-status-wrap>${statusHtml(report, pending)}</div>
        <dl class="per-details">
          <div><dt>Date</dt><dd><span class="per-nowrap">${esc(new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" }).format(new Date(`${String(e.date).slice(0, 10)}T12:00:00Z`)))}</span></dd></div>
          <div><dt>Client</dt><dd>${esc(e.client || "—")}</dd></div>
          <div><dt>Venue</dt><dd>${esc(e.venue || "—")}</dd></div>
          <div><dt>Type</dt><dd>${esc(e.type || "—")}</dd></div>
          <div><dt>Guests</dt><dd>${esc(e.headcount ?? "—")}</dd></div>
          <div><dt>Coordinator</dt><dd>${esc(e.coordinator || "—")}</dd></div>
          <div><dt>Event status</dt><dd>${esc(e.status)}</dd></div>
        </dl><p class="muted">All times are Manila time. Report generated <span class="per-nowrap">${esc(when(report.generated_at))}</span>.</p>`, "event")}
      ${section("Staff and attendance", `${report.staff.total} assigned · ${report.staff.on_time} on time · ${report.staff.late} late · ${report.staff.not_clocked_in} not clocked in`,
        table(["Staff", "Role", "Date", "Call time – end", "Clock-in", "Clock-out"], report.staff.items.map((s) => [s.staff_name, s.role || "—", formatDate(s.date, { month: "short" }), `${s.call_time}–${s.end_time}`, `${s.attendance.label}${s.attendance.clock_in ? ` · ${s.attendance.clock_in}` : ""}`, s.attendance.clock_out || "—"])), "staff")}
      ${section("Run sheet", `${report.run_sheet.completed} of ${report.run_sheet.total} completed`,
        table(["Time", "Step", "Status", "Completed at"], report.run_sheet.items.map((s) => [s.time || "—", s.title, s.status, when(s.done_at)])), "run-sheet")}
      ${checkSection("Checklists", report.checklists, "checklists")}
      ${checkSection("Walkarounds", report.walkarounds, "walkarounds")}
      ${checkSection("Turnover sign-off", report.turnovers, "turnovers")}
      ${section("Incidents", `${report.incidents.open_count} open · ${report.incidents.resolved_count} resolved`,
        `<h3>Open</h3>${table(["Type", "Severity", "Details", "Reported"], incidentRows(report.incidents.open))}
         <h3>Resolved</h3>${table(["Type", "Severity", "Details", "Resolved"], incidentRows(report.incidents.resolved))}`, "incidents")}
      ${section("Arrivals", `${report.arrivals.completed} of ${report.arrivals.total} arrived`,
        table(["Name", "Type", "Expected", "Arrived"], report.arrivals.items.map((a) => [a.name, a.kind, when(a.expected_at), a.arrived_at ? when(a.arrived_at) : "Not arrived"])), "arrivals")}
      ${section("Photos and signatures", `${report.photos.count} photo${report.photos.count === 1 ? "" : "s"} · ${report.signatures.count} signature${report.signatures.count === 1 ? "" : "s"}`,
        table(["Contract", "Signature status", "Signed by", "Signed at"], report.signatures.contracts.map((c) => [c.number, c.signature_status, c.signatures.map((s) => s.signer_name).join(", ") || "—", when(c.signed_at)]), "No contracts recorded."), "signatures")}
      ${f ? section("Payments and refunds", "", `<dl class="per-details">
          <div><dt>Payments</dt><dd>${money(f.payments_cents)}</dd></div>
          <div><dt>Refunds</dt><dd>${money(f.refunds_cents)}</dd></div>
          <div><dt>Net payments</dt><dd>${money(f.net_payments_cents)}</dd></div>
          ${f.profit ? `<div><dt>Contract total</dt><dd>${money(f.profit.contract_total_cents)}</dd></div><div><dt>Balance</dt><dd>${money(f.profit.balance_cents)}</dd></div>` : ""}
        </dl>${table(["Receipt", "Type", "Received", "Method", "Amount"], [...f.payments, ...f.refunds].map((p) => [p.receipt_no, p.kind, when(p.received_at), p.method || "—", money(p.amount_cents)]))}`, "payments") : ""}
      ${f ? section("POS sales", `${f.pos_count} sale${f.pos_count === 1 ? "" : "s"} · ${money(f.pos_total_cents)}. Voided sales are excluded.`,
        table(["Receipt", "Date", "Amount"], f.pos_sales.map((p) => [p.receipt_no, when(p.business_date), money(p.total_cents)])), "pos") : ""}
      ${f ? section("Event profit", "", f.profit ? `<dl class="per-details">
          <div><dt>Direct expenses</dt><dd>${money(f.profit.direct_expenses_cents)}</dd></div>
          <div><dt>Labor</dt><dd>${money(f.profit.labor_cents)}</dd></div>
          <div><dt>Total collected, including POS</dt><dd>${money(f.profit.collected_cents)}</dd></div>
          <div><dt>Profit</dt><dd><strong>${money(f.profit.profit_cents)}</strong></dd></div>
        </dl>` : "<p>Event profit is not available for this event.</p>", "profit") : ""}
      ${manager ? section("Internal feedback", "", `<p>${fb.rating ? `Rating: ${esc(fb.rating)} of 5` : "No rating recorded."}</p><p class="per-note">${esc(fb.note || "No feedback note recorded.")}</p>
        ${fb.saved_by ? `<p class="muted" data-feedback-saved-by>Saved by ${esc(fb.saved_by)}${fb.updated_at ? ` · <span class="per-nowrap">${esc(when(fb.updated_at))}</span>` : ""}</p>` : ""}
        ${offlineAt ? "" : `<form class="portal-form stack-gap per-no-print" data-report-feedback>
          <div class="field"><label for="per-rating">Rating (optional)</label><select id="per-rating" name="rating"><option value="">No rating</option>${[1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${Number(fb.rating) === n ? "selected" : ""}>${n}</option>`).join("")}</select></div>
          <div class="field"><label for="per-note">Feedback note (optional, internal only)</label><textarea id="per-note" name="note" rows="3" maxlength="2000">${esc(fb.note || "")}</textarea></div>
          <button class="btn btn-solid" type="submit">Save feedback</button>
        </form>`}`, "feedback") : ""}
    </div>
  </div>`;

  const message = main.querySelector("[data-report-message]");
  main.querySelector("[data-report-print]").addEventListener("click", async () => {
    main.querySelector("[data-report-status-wrap]").innerHTML = statusHtml(report, await pendingFor(user, eventId));
    window.print();
  });
  main.querySelector("[data-report-csv]").addEventListener("click", async () => {
    message.textContent = "";
    try { await downloadPostEventCsv(eventId); } catch (err) { message.textContent = err.message; }
  });
  main.querySelector("[data-report-download]").addEventListener("click", async () => {
    try {
      const fresh = (await api(`${path}?operational=1`)).report;
      const saved = await saveOfflineReport(user.id, eventId, fresh);
      message.textContent = `Operational copy downloaded ${when(saved)} Manila time.`;
    } catch (err) { message.textContent = err.message; }
  });
  main.querySelector("[data-report-feedback]")?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!navigator.onLine) { message.textContent = "Saving feedback needs a connection."; return; }
    const fd = new FormData(ev.currentTarget);
    try {
      await api(`${path}/feedback`, { method: "PUT", body: { note: fd.get("note"), rating: fd.get("rating") ? Number(fd.get("rating")) : null } });
      await viewPostEventReport(main, user, eventId);
      const m = main.querySelector("[data-report-message]");
      if (m) m.textContent = "Feedback saved.";
    } catch (err) { message.textContent = err.message; }
  });
}
