"use strict";
/* Schedule */
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const mins = t => { const [h, m] = t.split(":").map(Number); return h * 60 + m };
const t12 = t => { const [h, m] = t.split(":").map(Number); return (h % 12 || 12) + ":" + pad(m) + " " + (h < 12 ? "AM" : "PM") };
const b64 = u => { let s = ""; u.forEach(x => s += String.fromCharCode(x)); return btoa(s) };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function makeKey(pass, salt) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" }, k, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
}
async function encryptText(text, pass) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const c = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await makeKey(pass, salt), new TextEncoder().encode(text));
  return { salt: b64(salt), iv: b64(iv), c: b64(new Uint8Array(c)) }
}
async function decryptText(o, pass) { const p = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(o.iv) }, await makeKey(pass, unb64(o.salt)), unb64(o.c)); return new TextDecoder().decode(p) }
PAGES.schedule = () => `<div class="card"><div class="thead"><h2>${ic("clock")} My Schedule <span class="count" id="sc">0</span></h2><div class="tools"><select id="sdf" aria-label="Day filter"><option value="">All days</option>${DAYS.map(d => `<option>${d}</option>`).join("")}</select><div class="sr">${ic("search")}<input id="sqs" placeholder="Search subject or place…" aria-label="Search schedule"></div></div><div class="acts"><button class="btn" id="sadd">${ic("plus")} Add Schedule</button></div></div>${tableHTML("sch", ["Day", "Time", "Subject / Activity", "Place", "Actions"])}</div>
<div class="card"><h2>${ic("image")} Schedule image</h2><input id="simg" type="file" accept="image/*" aria-label="Import schedule image"><div id="sbox" data-s="margin-top:12px"></div></div>${placeList()}`;
PAGES.schedule.after = async () => {
  ensureCampus().then(fillPlaces);
  const S = { rows: (await api("/api/schedule")).rows, img: null }, box = $("#sbox");
  const v = (await api("/api/vault/load")).vault; if (v) S.img = { enc: v };
  const save = () => api("/api/schedule", { method: "PUT", body: { rows: S.rows } });
  const T = makeTable("sch", 5, r => `<tr><td><span class="badge">${esc(r[0])}</span></td><td class="nw">${esc(r[1])}</td><td>${esc(r[2])}</td><td>${esc(r[3])}</td><td class="nw"><button class="act arch" data-i="${S.rows.indexOf(r)}">${ic("trash")} Remove</button></td></tr>`, { empty: "Nothing scheduled yet. Use Add Schedule." });
  const drawRows = keep => {
    S.rows.sort((a, b) => DAYS.indexOf(a[0]) - DAYS.indexOf(b[0]) || (a[4] || 0) - (b[4] || 0));
    const q = $("#sqs").value.trim().toLowerCase(), d = $("#sdf").value;
    const rows = S.rows.filter(r => (!d || r[0] === d) && r.slice(0, 4).join(" ").toLowerCase().includes(q));
    $("#sc").textContent = rows.length; T.set(rows, keep)
  };
  $("#sqs").oninput = debounce(() => drawRows()); $("#sdf").onchange = () => drawRows();
  $("#sch-b").onclick = async e => {
    const b = e.target.closest("[data-i]"); if (!b) return; const r = S.rows[+b.dataset.i]; if (!r) return;
    if (!await askAlert("Remove this schedule entry?", `${r[0]} ${r[1]} · ${r[2]}`, "Yes, remove")) return;
    S.rows.splice(+b.dataset.i, 1);
    try { await save(); drawRows(true); okAlert("Schedule removed") } catch (x) { errAlert("Couldn’t save", x.message) }
  };
  $("#sadd").onclick = () => modal({
    title: "Add to Schedule", icon: "clock", submit: "Add Schedule", submitIcon: "plus",
    body: `${field("Day", `<select id="sd">${DAYS.map(d => `<option>${d}</option>`).join("")}</select>`)}<div class="frow">${field("Start time", `<input id="sf" type="time" value="08:00">`)}${field("End time", `<input id="se" type="time" value="09:00">`)}</div>${field("Subject or activity *", `<input id="ss" maxlength="80" placeholder="e.g. Enhanced Science">`)}${field("Place", `<input id="sr" list="places" maxlength="80" placeholder="e.g. Building 27">`)}`,
    onSubmit: async (_, M) => {
      const s = $("#ss").value.trim(), f = $("#sf").value, e = $("#se").value;
      if (!s || !f || !e) { M.setErr("Fill in the subject and both times."); return false }
      if (e <= f) { M.setErr("End time must be after the start time."); return false }
      S.rows.push([$("#sd").value, t12(f) + "–" + t12(e), s, $("#sr").value.trim() || "—", mins(f)]);
      await save(); drawRows(); okAlert("Schedule added", s + " was added.")
    }
  });
  const drawImg = msg => {
    const im = S.img;
    box.innerHTML = (!im ? `<p class="note">No image yet. Pick a photo or screenshot of your schedule above.</p>` : im.enc ? `<p>🔒 This image is encrypted and stored on the server.</p>` : `<img src="${esc(im.data)}" alt="Imported schedule" data-s="max-width:100%;border-radius:14px">`) +
      (im ? `<div class="row" data-s="margin-top:10px"><input id="spw" type="password" placeholder="Passphrase (6+ characters)" autocomplete="off" aria-label="Passphrase"><button class="btn" id="sgo">${im.enc ? "Decrypt" : "Encrypt & save"}</button><button class="btn ghost" id="srm">Remove image</button></div>` : "") + `<p class="err" id="smsg" role="status">${msg || ""}</p>`;
    if (!im) return;
    $("#srm").onclick = async () => { await api("/api/vault", { method: "DELETE" }).catch(() => { }); S.img = null; drawImg() };
    $("#sgo").onclick = async () => {
      const pw = $("#spw").value; if (pw.length < 6) { $("#smsg").textContent = "Use a passphrase of at least 6 characters."; return }
      try {
        if (im.enc) { S.img = { data: await decryptText(im.enc, pw), plain: true } }
        else { const enc = await encryptText(im.data, pw); await api("/api/vault/save", { method: "POST", body: enc }); S.img = { enc }; okAlert("Image encrypted", "Your schedule image is saved safely.") }
        drawImg()
      }
      catch (e) { $("#smsg").textContent = im.enc ? "Wrong passphrase. The image stays locked." : (e.status ? e.message : "Encryption is not available in this browser.") }
    }
  };
  $("#simg").onchange = e => {
    const f = e.target.files[0]; if (!f) return;
    if (!f.type.startsWith("image/") || f.size > 5e6) { drawImg("Choose an image file under 5 MB."); return }
    const r = new FileReader(); r.onload = () => { S.img = { data: r.result }; drawImg() }; r.readAsDataURL(f)
  };
  drawRows(); drawImg()
};

boot("schedule");
