import { formatDateTime } from "./format.js";
// Payment proof upload, contract signing and signed copy for the client page.
import { setExtras, setSignedRenderer, clientContext, startClient } from "./client.js";

const ctx = clientContext();
const { el, card, money } = ctx;

async function post(path, body) {
  const res = await fetch(`${ctx.api}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: ctx.token(), ...body }),
    cache: "no-store",
    referrerPolicy: "no-referrer",
    credentials: "omit"
  });
  const data = await res.json().catch(() => ({}));
  return { res, data };
}

function note(text, cls) {
  return el("p", text, cls || "client-muted");
}

function readFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || "").split(",")[1] || "");
    reader.onerror = () => reject(new Error("read"));
    reader.readAsDataURL(file);
  });
}

function proofCard(data) {
  const c = card("Send your payment proof");
  c.append(note("Already paid? Upload a photo or PDF of your payment proof here. JPG, PNG or PDF, up to 5 MB. Salamat po!"));
  c.append(note("Sending a proof does not mark your payment as paid yet. Our team will check it and record your payment."));
  const proofs = data.proofs || [];
  if (proofs.length) {
    const list = el("ul", null, "client-proofs");
    proofs.forEach((p) => {
      const label = p.status === "reviewed" ? "Checked by our team" : "Received, waiting for review";
      list.append(el("li", `${ctx.shortDate(p.created_at)} · ${p.mime === "application/pdf" ? "PDF" : "Image"} · ${label}`));
    });
    c.append(list);
  }
  const form = el("form", null, "client-form");
  const fileLabel = el("label", "Choose file", "client-label");
  fileLabel.htmlFor = "proof-file";
  const file = el("input");
  file.type = "file";
  file.id = "proof-file";
  file.className = "client-file";
  file.accept = "image/jpeg,image/png,application/pdf";
  const noteLabel = el("label", "Note (optional)", "client-label");
  noteLabel.htmlFor = "proof-note";
  const noteInput = el("input");
  noteInput.type = "text";
  noteInput.id = "proof-note";
  noteInput.maxLength = 200;
  const send = el("button", "Send proof", "client-btn");
  send.type = "submit";
  const status = note("", "client-status-line");
  status.setAttribute("role", "status");
  form.append(fileLabel, file, noteLabel, noteInput, send, status);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const chosen = file.files && file.files[0];
    if (!chosen) { status.textContent = "Please choose a JPG, PNG or PDF file first."; return; }
    if (chosen.size > 5 * 1024 * 1024) { status.textContent = "That file is larger than 5 MB. Please send a smaller file."; return; }
    send.disabled = true;
    status.textContent = "Sending your proof… Sandali lang po.";
    try {
      const { res, data: out } = await post("/api/client/proof", { file_base64: await readFile(chosen), mime: chosen.type || undefined, filename: chosen.name, note: noteInput.value });
      if (res.status === 404 || res.status === 403) return ctx.clear(out.message || ctx.unavailable);
      status.textContent = res.ok ? (out.message || "Salamat! We received your payment proof.") : (out.error || out.message || "We couldn't send your proof. Please try again.");
      if (res.ok) { file.value = ""; noteInput.value = ""; }
    } catch {
      status.textContent = "We couldn't send your proof. Please check your connection and try again.";
    } finally {
      send.disabled = false;
    }
  });
  c.append(form);
  return c;
}

function setupCanvas(canvas) {
  const g = canvas.getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.strokeStyle = "#1d1d1d";
  g.lineWidth = 3;
  g.lineCap = "round";
  g.lineJoin = "round";
  let drawing = false;
  let drew = false;
  const point = (e) => {
    const r = canvas.getBoundingClientRect();
    return [(e.clientX - r.left) * canvas.width / r.width, (e.clientY - r.top) * canvas.height / r.height];
  };
  canvas.addEventListener("pointerdown", (e) => {
    drawing = true;
    canvas.setPointerCapture(e.pointerId);
    const [x, y] = point(e);
    g.beginPath();
    g.moveTo(x, y);
    e.preventDefault();
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!drawing) return;
    const [x, y] = point(e);
    g.lineTo(x, y);
    g.stroke();
    drew = true;
    e.preventDefault();
  });
  const stop = () => { drawing = false; };
  canvas.addEventListener("pointerup", stop);
  canvas.addEventListener("pointercancel", stop);
  canvas.addEventListener("pointerleave", stop);
  return {
    drew: () => drew,
    clear() {
      g.fillStyle = "#fff";
      g.fillRect(0, 0, canvas.width, canvas.height);
      drew = false;
    },
    png: () => canvas.toDataURL("image/png")
  };
}

function signCard(signing) {
  const c = card("Sign your contract");
  if (!signing.available) {
    c.append(note(signing.reason || "Your contract is not ready for signing yet. Please contact Mi Granja Events."));
    return c;
  }
  c.append(note(`Please review Contract ${signing.contract_number || ""} (version ${signing.version || 1}) above, then sign below. Pakibasa muna po ang contract bago pumirma.`));
  const form = el("form", null, "client-form");
  const nameLabel = el("label", "Your full name", "client-label");
  nameLabel.htmlFor = "signer-name";
  const name = el("input");
  name.type = "text";
  name.id = "signer-name";
  name.maxLength = 120;
  name.autocomplete = "name";
  const canvasLabel = el("p", "Sign in the box with your finger or mouse.", "client-label");
  const canvas = el("canvas", null, "client-canvas");
  canvas.width = 600;
  canvas.height = 220;
  canvas.setAttribute("aria-label", "Signature box");
  const pad = setupCanvas(canvas);
  const clear = el("button", "Clear signature", "client-btn client-btn--ghost");
  clear.type = "button";
  clear.addEventListener("click", () => pad.clear());
  const consentRow = el("label", null, "client-consent");
  const consent = el("input");
  consent.type = "checkbox";
  consentRow.append(consent, el("span", signing.consent_text || ""));
  const submit = el("button", "Sign contract", "client-btn");
  submit.type = "submit";
  const status = note("", "client-status-line");
  status.setAttribute("role", "status");
  form.append(nameLabel, name, canvasLabel, canvas, clear, consentRow, submit, status);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (name.value.trim().length < 2) { status.textContent = "Please type your full name."; return; }
    if (!pad.drew()) { status.textContent = "Please sign in the signature box."; return; }
    if (!consent.checked) { status.textContent = "Please tick the box to agree to sign."; return; }
    submit.disabled = true;
    status.textContent = "Saving your signature… Sandali lang po.";
    try {
      const { res, data } = await post("/api/client/sign", {
        signer_name: name.value,
        consent: true,
        consent_text: signing.consent_text,
        document_hash: signing.document_hash,
        version_id: signing.version_id,
        signature_png: pad.png()
      });
      if (res.status === 404 || res.status === 403) return ctx.clear(data.message || ctx.unavailable);
      if (res.ok || res.status === 409) {
        status.textContent = res.ok ? (data.message || "Salamat! Your contract is signed.") : (data.error || "");
        await ctx.reload();
        return;
      }
      status.textContent = data.error || data.message || "We couldn't save your signature. Please try again.";
    } catch {
      status.textContent = "We couldn't save your signature. Please check your connection and try again.";
    } finally {
      submit.disabled = false;
    }
  });
  c.append(form);
  return c;
}

function signedCard(signing) {
  const c = card("Your signed contract");
  c.classList.add("client-signed-card");
  if (signing.contract_number) c.querySelector("h2").textContent = `Signed contract ${signing.contract_number}`;
  const s = signing.signed || {};
  c.append(note(`Signed by ${s.signer_name || "you"}${s.signed_at_manila ? ` on ${formatDateTime(s.signed_at_manila)} Manila time` : ""}. Salamat po!`));
  const btn = el("button", "View and print signed copy", "client-btn");
  btn.type = "button";
  const slot = el("div", null, "client-signed-copy");
  const status = note("", "client-status-line");
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      const { res, data } = await post("/api/client/signed-copy", {});
      if (res.status === 404 && data.message && /no longer available/.test(data.message)) return ctx.clear(data.message);
      if (!res.ok) { status.textContent = data.message || "Your signed copy is not available right now."; return; }
      slot.replaceChildren(signedCopy(data.signed_copy));
      const print = el("button", "Print or save as PDF", "client-btn");
      print.type = "button";
      print.addEventListener("click", () => {
        document.body.classList.add("client-printing");
        window.print();
        setTimeout(() => document.body.classList.remove("client-printing"), 500);
      });
      slot.append(print);
    } catch {
      status.textContent = "We couldn't load your signed copy. Please check your connection and try again.";
    } finally {
      btn.disabled = false;
    }
  });
  c.append(btn, status, slot);
  return c;
}

function signedCopy(copy) {
  const wrap = el("div", null, "signed-copy");
  const c = copy.contract || {};
  wrap.append(el("h3", `Contract ${c.number || ""} · Version ${c.version || 1}`));
  wrap.append(el("p", `Client: ${c.client_name || ""}`));
  const ev = [c.event_date ? ctx.shortDate(c.event_date) : "", c.venue || ""].filter(Boolean).join(" · ");
  if (ev) wrap.append(el("p", `Event: ${ev}`));
  (c.lines || []).forEach((l) => wrap.append(el("p", `${l.label || ""} × ${l.qty ?? ""}: ${money(l.amount)}`)));
  wrap.append(el("p", `Total: ${money(c.total)} · Reservation: ${money(c.deposit_due)}`));
  if (c.terms) wrap.append(el("p", c.terms, "client-terms"));
  wrap.append(el("p", `Signed by: ${copy.signer_name || ""}`));
  wrap.append(el("p", `Signed at: ${copy.signed_at_manila ? `${formatDateTime(copy.signed_at_manila)} Manila time` : ""}`));
  wrap.append(el("p", `Agreement: ${copy.consent_text || ""}`));
  const img = el("img", null, "client-signature-img");
  img.src = copy.signature_png || "";
  img.alt = `Signature of ${copy.signer_name || "the client"}`;
  wrap.append(img);
  const details = el("details", null, "client-technical");
  details.append(el("summary", "Document verification details"), el("p", `SHA-256: ${copy.document_hash || ""}`, "client-muted client-hash"));
  wrap.append(details);
  return wrap;
}

setSignedRenderer(signedCard);
setExtras((doc, data) => {
  const nodes = [];
  const signing = data.signing;
  if (signing && doc.contract && !signing.signed) nodes.push(signCard(signing));
  if (doc.contract || doc.quote) nodes.push(proofCard(data));
  return nodes;
});

startClient();
