import { api, escapeHtml, formatMoney, formatDate } from "./api.js";

const esc = escapeHtml;

function valueText(k) {
  if (k.value === null || k.value === undefined) return "—";
  if (k.unit === "money") return formatMoney(k.value);
  if (k.unit === "percent") return `${k.value}%`;
  return String(k.value);
}

function detail(k) {
  if (k.id === "conversion") return `${k.numerator} won`;
  if (k.id === "revenue") return `Events ${formatMoney(k.event_payments)} · POS ${formatMoney(k.pos_sales)}`;
  if (k.id === "unpaid" || k.id === "overdue") return `${k.count} schedule item${k.count === 1 ? "" : "s"}`;
  if (k.id === "checklists" || k.id === "walkarounds") return `${k.completed} of ${k.total}`;
  if (k.id === "turnovers") return `of ${k.total} turnover checklist${k.total === 1 ? "" : "s"}`;
  if (k.id === "pos_sales") return `${k.count} sale${k.count === 1 ? "" : "s"}`;
  if (k.id === "attendance") return `${k.staff} staff`;
  return "";
}

function displayText(value) {
  return String(value ?? "").replace(/\b\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?\b/g, (date) => formatDate(date) || date);
}

function exceptionList(title, items, empty, extra) {
  return `<section class="portal-card oversight-exceptions" data-exception-group>
    <h2>${esc(title)} <span class="chip">${items.length}</span></h2>
    ${items.length ? `<ul class="oversight-list">${items.map((x) => `<li>
      <a class="oversight-link" href="${esc(x.href)}">${esc(displayText(x.label))}</a>
      <span class="muted">${esc(displayText(extra(x)))}</span>
    </li>`).join("")}</ul>` : `<p class="muted">${esc(empty)}</p>`}
  </section>`;
}

export async function viewOversight(main) {
  const params = new URLSearchParams(window.location.hash.split("?")[1] || "");
  const week = params.get("week");
  const data = await api(`/api/oversight${week ? `?week=${encodeURIComponent(week)}` : ""}`);
  const w = data.week;
  const ex = data.exceptions || {};
  main.innerHTML = `
    <div class="page-head"><div><p class="kicker">Owner only</p><h1>Oversight</h1><p class="muted">Week of ${esc(formatDate(w.start))} to ${esc(formatDate(w.end))} · Manila time${data.includes_sample ? " · includes SAMPLE records" : ""}</p></div></div>
    <nav class="oversight-weeks" aria-label="Week">
      <a class="btn btn-ghost" href="#/oversight?week=${esc(w.previous)}">Previous week</a>
      <a class="btn btn-ghost" href="#/oversight">This week</a>
      <a class="btn btn-ghost" href="#/oversight?week=${esc(w.next)}">Next week</a>
    </nav>
    <div class="oversight-grid" data-oversight-kpis>
      ${(data.kpis || []).map((k) => `<article class="portal-card oversight-kpi" data-kpi="${esc(k.id)}">
        <p class="kicker">${esc(k.label)}</p>
        <p class="stat">${esc(valueText(k))}</p>
        ${detail(k) ? `<p class="muted">${esc(detail(k))}</p>` : ""}
        <p class="oversight-def">${esc(k.definition)}</p>
      </article>`).join("")}
    </div>
    <h2 class="oversight-heading">Exceptions</h2>
    <div class="oversight-exceptions-grid">
      ${exceptionList("Overdue payments", ex.overdue_payments || [], "No overdue payments.", (x) => `Due ${formatDate(x.due_date)} · ${formatMoney(x.amount)}`)}
      ${exceptionList("Open incidents", ex.open_incidents || [], "No open incidents.", (x) => x.event_date ? formatDate(x.event_date) : "")}
      ${exceptionList("Missed checklists", ex.missed_checklists || [], "No missed checklists.", (x) => x.event_date ? formatDate(x.event_date) : "")}
      ${exceptionList("Unsigned contracts for upcoming events", ex.unsigned_contracts || [], "No unsigned contracts for upcoming events.", (x) => x.event_date ? formatDate(x.event_date) : "")}
    </div>
    <section class="portal-card">
      <h2>Upcoming events this week</h2>
      ${(data.upcoming_events || []).length ? `<ul class="oversight-list">${data.upcoming_events.map((e) => `<li>
        <a class="oversight-link" href="#/events?sheet=${encodeURIComponent(e.id)}">${esc(e.title || e.client || "Event")}</a>
        <span class="muted">${esc(formatDate(e.date))}${e.venue ? ` · ${esc(e.venue)}` : ""}</span></li>`).join("")}</ul>` : `<p class="muted">No upcoming events in this week.</p>`}
    </section>`;
}
