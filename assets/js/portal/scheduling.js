// Phase 4 slice 2: staff scheduling by event, and the staff "My schedule" view.
// Times are Asia/Manila. Assignments are saved only while connected.
import { api, escapeHtml, formatDate, formatDateTime } from "./api.js";
import { getOfflineBundle, saveOfflineBundle } from "./offline-db.js";

const esc = escapeHtml;
const day = (d) => (d ? formatDate(d, { weekday: "short", month: "short" }) : "—");
const span = (a) => `${esc(a.call_time)}–${esc(a.end_time)}${a.ends_next_day ? " (next day)" : ""}`;

function statusChip(a) {
  const s = a.attendance || {};
  const cls = { on_time: "done", late: "open", not_clocked_in: "open", upcoming: "" }[s.status] || "";
  const clock = s.clock_in ? ` · clocked in ${esc(s.clock_in)}` : "";
  return `<span class="chip ${cls ? `chip-${cls}` : ""}" data-clock-status="${esc(s.status || "")}">${esc(s.label || "")}</span>${clock}`;
}

function rosterTable(roster, { showStaff = true, actions = false } = {}) {
  if (!roster.length) return `<p class="muted">No staff assigned yet.</p>`;
  return `<div class="table-wrap roster-wrap"><table class="data" data-event-roster>
    <thead><tr>${showStaff ? "<th>Staff</th>" : ""}<th>Role</th><th>Date</th><th>Call time – end</th><th>Clock-in</th>${actions ? "<th></th>" : ""}</tr></thead>
    <tbody>${roster.map((a) => `<tr data-assignment="${esc(a.id)}">
      ${showStaff ? `<td data-label="Staff">${esc(a.staff_name)}</td>` : ""}
      <td data-label="Role">${esc(a.role || "—")}</td>
      <td class="cell-nowrap" data-label="Date">${esc(day(a.date))}</td>
      <td class="cell-nowrap" data-label="Call time – end">${span(a)}</td>
      <td data-label="Clock-in"><span class="roster-clock">${statusChip(a)}${a.leave_warning ? `<span class="muted roster-leave" data-leave-warning>${esc(a.leave_warning)}</span>` : ""}</span></td>
      ${actions ? `<td class="row-actions" data-label="Actions"><button class="btn btn-ghost" type="button" data-edit-assignment="${esc(a.id)}">Edit</button><button class="btn btn-ghost" type="button" data-remove-assignment="${esc(a.id)}">Remove</button></td>` : ""}
    </tr>`).join("")}</tbody></table></div>`;
}

function assignmentForm(staff, event, a = null) {
  const v = a || {};
  return `<form class="portal-form stack-gap" data-assignment-form data-assignment-id="${esc(v.id || "")}">
    <div class="field"><label for="as-staff">Staff member</label><select id="as-staff" name="staff_id" required>${staff.map((s) => `<option value="${esc(s.id)}" ${s.id === v.staff_id ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select></div>
    <div class="field"><label for="as-role">Role</label><input id="as-role" name="role" maxlength="80" value="${esc(v.role || "")}" placeholder="Coordinator"></div>
    <div class="field"><label for="as-date">Date</label><input id="as-date" name="date" type="date" value="${esc(v.date || event.date || "")}" required></div>
    <div class="field"><label for="as-call">Call time</label><input id="as-call" name="call_time" type="time" value="${esc(v.call_time || "")}" required></div>
    <div class="field"><label for="as-end">End time</label><input id="as-end" name="end_time" type="time" value="${esc(v.end_time || "")}" required></div>
    <p class="muted">Times are Manila time. If the end time is earlier than the call time, the shift ends the next day.</p>
    <div data-form-error role="alert"></div>
    <p class="row-actions"><button class="btn btn-solid" type="submit">${a ? "Save changes" : "Assign staff"}</button>${a ? `<button class="btn btn-ghost" type="button" data-cancel-edit>Cancel</button>` : ""}</p>
  </form>`;
}

// Owner and Admin manage the roster on the event sheet. Staff never reach this screen.
let rosterRequest = 0;
function rosterRouteMatches(eventId) {
  const hash = (window.location.hash || "").replace(/^#\/?/, "");
  const split = hash.indexOf("?");
  const route = split < 0 ? hash : hash.slice(0, split);
  return route === "events" && split >= 0 && new URLSearchParams(hash.slice(split + 1)).get("sheet") === String(eventId);
}

// Remove the previous roster as soon as navigation starts, before the next event sheet loads.
window.addEventListener("hashchange", () => {
  const root = document.querySelector("#main");
  if (!root) return;
  for (const section of root.querySelectorAll("[data-event-staff]")) {
    if (!rosterRouteMatches(section.dataset.eventStaff)) {
      const next = section.nextElementSibling;
      if (next?.hasAttribute("data-event-staff-report")) next.remove();
      section.remove();
    }
  }
});

export async function mountEventStaff(main, eventId, role, isCurrentRoute = () => true) {
  if (!["owner", "admin"].includes(role)) return;
  const id = String(eventId);
  const sheetMatches = () => main.querySelector("[data-save-sheet]")?.getAttribute("data-save-sheet") === id;
  const current = () => isCurrentRoute() && rosterRouteMatches(id) && sheetMatches();
  if (!current()) return;
  const token = ++rosterRequest;
  let data;
  try { data = await api(`/api/event-staff?event_id=${encodeURIComponent(id)}`); } catch { return; }
  if (token !== rosterRequest || !current()) return;
  const belongs = (value) => String(value?.event?.id) === id && (value.roster || []).every((a) => a.event_id == null || String(a.event_id) === id);
  if (!belongs(data)) return;

  // Replace any roster already on the sheet, including one left by another event.
  for (const old of [...main.querySelectorAll("[data-event-staff], [data-event-staff-report]")]) old.remove();
  const section = document.createElement("section");
  section.className = "portal-card";
  section.setAttribute("data-event-staff", id);
  const live = () => section.isConnected && current();
  const assignment = (assignmentId) => (data.roster || []).find((a) => a.id === assignmentId && (a.event_id == null || String(a.event_id) === id));
  const refresh = async () => {
    const fresh = await api(`/api/event-staff?event_id=${encodeURIComponent(id)}`);
    if (!live() || !belongs(fresh)) return false;
    data = fresh;
    draw();
    return true;
  };
  const draw = (editing = null) => {
    section.innerHTML = `<h2>Event staff</h2>
      <p class="muted">Call times and clock-ins are in Manila time.</p>
      ${rosterTable(data.roster || [], { actions: true })}
      <details ${editing ? "open" : ""} data-assignment-details><summary>${editing ? "Edit assignment" : "Assign staff"}</summary>
        ${assignmentForm(data.staff || [], data.event || {}, editing)}
      </details>
      <p data-assignment-warning role="status"></p>`;
    const form = section.querySelector("[data-assignment-form]");
    section.querySelector("[data-cancel-edit]")?.addEventListener("click", () => { if (live()) draw(); });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!live()) return;
      const err = form.querySelector("[data-form-error]");
      err.textContent = "";
      if (!navigator.onLine) { err.textContent = "Assignment changes need a connection."; return; }
      const fd = new FormData(form);
      const body = { event_id: eventId, staff_id: fd.get("staff_id"), role: fd.get("role"), date: fd.get("date"), call_time: fd.get("call_time"), end_time: fd.get("end_time") };
      try {
        if (editing && !assignment(editing.id)) return;
        const res = editing
          ? await api(`/api/event-staff/${encodeURIComponent(editing.id)}`, { method: "PATCH", body })
          : await api("/api/event-staff", { method: "POST", body });
        if (await refresh() && res.warning) section.querySelector("[data-assignment-warning]").textContent = res.warning;
      } catch (ex) { if (live()) err.textContent = ex.message; }
    });
    section.querySelectorAll("[data-edit-assignment]").forEach((btn) => btn.addEventListener("click", () => {
      if (!live()) return;
      const a = assignment(btn.dataset.editAssignment);
      if (a) draw(a);
    }));
    section.querySelectorAll("[data-remove-assignment]").forEach((btn) => btn.addEventListener("click", async () => {
      if (!live()) return;
      const a = assignment(btn.dataset.removeAssignment);
      if (!a) return;
      if (!navigator.onLine) { section.querySelector("[data-assignment-warning]").textContent = "Assignment changes need a connection."; return; }
      if (!window.confirm("Remove this staff assignment?")) return;
      if (!live()) return;
      try {
        await api(`/api/event-staff/${encodeURIComponent(a.id)}`, { method: "DELETE" });
        await refresh();
      } catch (ex) { if (live()) section.querySelector("[data-assignment-warning]").textContent = ex.message; }
    }));
  };
  draw();
  main.querySelector("[data-legacy-staff]")?.remove();
  const reportLink = document.createElement("p");
  reportLink.setAttribute("data-event-staff-report", id);
  reportLink.innerHTML = `<a class="oversight-link" href="#/post-event-report?event=${encodeURIComponent(eventId)}">Post-event report</a>`;
  const jobs = [...main.querySelectorAll("section")].find((s) => s.querySelector("h2")?.textContent === "Housekeeping jobs");
  if (jobs) jobs.before(section); else main.appendChild(section);
  section.after(reportLink);
}

function myScheduleHtml(schedule, { offline, downloadedAt }) {
  const mine = schedule.assignments || [];
  const teams = schedule.teams || [];
  return `<section class="portal-card" data-my-schedule>
    <h2>My schedule</h2>
    <p class="muted" data-schedule-source>${offline ? "Showing the schedule downloaded to this device" : "Up to date"}${downloadedAt ? ` · downloaded ${esc(formatDateTime(downloadedAt))} Manila time` : ""}. All times are Manila time.</p>
    <p class="row-actions"><button class="btn btn-ghost" type="button" data-schedule-download>Download my schedule for offline</button></p>
    ${mine.length ? `<div class="table-wrap stack-cards"><table class="data" data-my-assignments>
      <thead><tr><th>Date</th><th>Call time – end</th><th>Role</th><th>Event</th><th>Clock-in</th></tr></thead>
      <tbody>${mine.map((a) => `<tr data-assignment="${esc(a.id)}">
        <td class="cell-nowrap">${esc(day(a.date))}</td><td class="cell-nowrap">${span(a)}</td><td>${esc(a.role || "—")}</td>
        <td><span class="schedule-event">${esc(a.event_title || "—")}${a.event_venue ? `<br><span class="muted">${esc(a.event_venue)}</span>` : ""}</span></td>
        <td><span>${statusChip(a)}${a.leave_warning ? `<br><span class="muted">${esc(a.leave_warning)}</span>` : ""}</span></td></tr>`).join("")}</tbody></table></div>` : `<p class="muted">No assignments yet.</p>`}
    ${teams.length ? `<h3>Team roster for my events</h3>${teams.map((t) => `<div data-team-event="${esc(t.event_id)}"><h4>${esc(t.event_title || "Event")} · ${esc(day(t.event_date))}</h4><p><a class="oversight-link" href="#/post-event-report?event=${encodeURIComponent(t.event_id)}">Post-event report</a></p>${rosterTable(t.roster || [])}</div>`).join("")}` : ""}
  </section>`;
}

export async function mountMySchedule(main, user) {
  if (main.querySelector("[data-my-schedule]")) return;
  let schedule = null, offline = false, downloadedAt = null;
  try {
    schedule = await api("/api/my-schedule");
    const saved = await getOfflineBundle(user.id).catch(() => null);
    downloadedAt = saved?.staff_schedule?.downloaded_at || null;
  } catch {
    const saved = await getOfflineBundle(user.id).catch(() => null);
    if (saved?.staff_schedule) { schedule = saved.staff_schedule; downloadedAt = saved.staff_schedule.downloaded_at || saved.downloaded_at; offline = true; }
  }
  const holder = document.createElement("div");
  if (!schedule) {
    holder.innerHTML = `<section class="portal-card" data-my-schedule><h2>My schedule</h2><p class="muted">You are offline and no schedule is downloaded on this device yet.</p></section>`;
  } else {
    holder.innerHTML = myScheduleHtml(schedule, { offline, downloadedAt });
  }
  main.prepend(holder.firstElementChild);
  main.querySelector("[data-schedule-download]")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const bundle = await api("/api/event-mode/offline-bundle");
      await saveOfflineBundle(user.id, bundle);
      await mountMyScheduleRefresh(main, user);
    } catch (ex) {
      main.querySelector("[data-schedule-source]").textContent = `Download failed: ${ex.message}`;
    } finally { btn.disabled = false; }
  });
}

async function mountMyScheduleRefresh(main, user) {
  main.querySelector("[data-my-schedule]")?.remove();
  await mountMySchedule(main, user);
}
