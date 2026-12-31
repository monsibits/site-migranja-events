// Shared display formatting for the staff portal and the client page.
// Do not use these display values as form values or stored data.
export function formatDate(iso, options = {}) {
  if (!iso) return "";
  let raw = String(iso).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return "";
  // Full timestamps can fall on the previous or next day in Manila.
  if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d\d:?\d\d)$/i.test(String(iso))) {
    const timestamp = new Date(iso);
    if (!Number.isFinite(timestamp.getTime())) return "";
    raw = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(timestamp);
  }
  const [y, m, d] = raw.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d, 4, 0, 0));
  if (!Number.isFinite(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    weekday: options.weekday,
    year: "numeric",
    month: "short",
    day: "numeric"
  }).format(date);
}

const currency = new Intl.NumberFormat("en-PH", {
  style: "currency", currency: "PHP", minimumFractionDigits: 2, maximumFractionDigits: 2
});

export function formatMoney(amount) {
  if (amount === null || amount === undefined || amount === "") return "TBD";
  return currency.format(amount);
}

export function formatCents(cents) {
  return formatMoney(Number(cents || 0) / 100);
}

export function formatDateTime(iso) {
  if (!iso) return "";
  let value = String(iso);
  const manila = value.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?) Asia\/Manila$/);
  if (manila) value = `${manila[1]}T${manila[2]}${manila[2].length === 5 ? ":00" : ""}+08:00`;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return String(iso);
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila", year: "numeric", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit"
  }).format(date);
}

export function formatMonth(year, month) {
  return new Intl.DateTimeFormat("en-PH", { month: "long", year: "numeric" }).format(new Date(year, month, 1));
}

const labels = {
  pending: "Pending", in_progress: "In progress", done: "Done", completed: "Completed",
  inspected: "Inspected", failed: "Needs another pass", cancelled: "Cancelled",
  canceled: "Cancelled", open: "Open", closed: "Closed", pre: "Pre-event",
  post: "Post-event", daily: "Daily", deep: "Deep clean", draft: "Draft",
  ordered: "Ordered", received: "Received", approved: "Approved", declined: "Declined",
  paid: "Paid", unpaid: "Unpaid", partial: "Partially paid", resolved: "Resolved",
  confirmed: "Confirmed", tentative: "Tentative", setup: "Setup", booked: "Booked",
  accepted: "Accepted", sent: "Sent", signed: "Signed", rejected: "Rejected",
  reviewed: "Reviewed", overdue: "Overdue"
};

export function formatStatus(value) {
  if (value === null || value === undefined || value === "") return "—";
  const key = String(value).toLowerCase().replace(/[\s-]+/g, "_");
  if (labels[key]) return labels[key];
  const text = String(value).replace(/[_-]+/g, " ").toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function statusBadge(value) {
  const text = formatStatus(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const key = String(value || "").toLowerCase().replace(/[^a-z]/g, "");
  return `<span class="format-status format-status--${key}">${text}</span>`;
}
