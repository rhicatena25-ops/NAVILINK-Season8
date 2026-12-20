"use strict";
/* Profile: picture upload + editable details (no delete) */
const PROFILE_EXTRA = u => { const a = u.details || {}; return u.role === "student" ? [["Student ID", a.id], ["Program", a.program]] : u.role === "teacher" ? [["Department", a.dept]] : u.role === "staff" ? [["Post", a.post], ["Duty location", a.spot]] : [] };
PAGES.profile = function () {
  const u = state.me, extra = PROFILE_EXTRA(u);
  return `<div class="pgrid"><div class="card pcard"><div class="avwrap" id="avw">${avatar(u, "xxl")}<button class="camb" id="cam" type="button" aria-label="Upload a profile picture" title="Change picture">${ic("camera")}</button><input id="pic" type="file" accept="image/png,image/jpeg,image/webp" class="hide" aria-label="Choose a picture"></div>
<h3 id="pname">${esc(u.name)}</h3><div class="sub2">${roleBadge(u.role)}</div>
<ul class="plist"><li>${ic("user")}<span>Username</span><b>${esc(u.username)}</b></li><li>${ic("mail")}<span>Email</span><b id="pl-mail">${esc(u.email || "—")}</b></li><li>${ic("phone")}<span>Phone</span><b id="pl-phone">${esc(u.phone || "—")}</b></li><li>${ic("pin")}<span>Address</span><b id="pl-addr">${esc(u.address || "—")}</b></li></ul></div>
<div class="stack"><div class="card"><h2>${ic("edit")} Edit profile</h2><form class="pform" id="pf" novalidate>
<label class="irow"><span>Full name</span><input id="fn" value="${esc(u.name)}" maxlength="100"></label>
<label class="irow"><span>Email</span><input id="fe" type="email" value="${esc(u.email || "")}" maxlength="120" placeholder="you@example.com"></label>
<label class="irow"><span>Phone</span><input id="fp" type="tel" value="${esc(u.phone || "")}" maxlength="20" placeholder="0917 000 0000"></label>
<label class="irow"><span>Address</span><input id="fa" value="${esc(u.address || "")}" maxlength="160" placeholder="Barangay, City"></label>
<p class="err" id="perr" role="alert"></p><div><button class="btn" type="submit">${ic("check")} Save changes</button></div></form></div>
<div class="card"><h2>${ic("lock")} Change password</h2><form class="pform" id="pw" novalidate>
<label class="irow"><span>Current password</span><input id="pc" type="password" autocomplete="current-password" maxlength="200"></label>
<label class="irow"><span>New password</span><input id="pn" type="password" autocomplete="new-password" maxlength="64" placeholder="8-64 characters, a letter and a number"></label>
<label class="irow"><span>Repeat new password</span><input id="pr" type="password" autocomplete="new-password" maxlength="64"></label>
<p class="err" id="pwerr" role="alert"></p><div><button class="btn" type="submit">${ic("check")} Change password</button></div></form></div>
<div class="card"><h2>${ic("lock")} Account information</h2><dl class="kv"><dt>Role</dt><dd>${esc(ROLE_SHORT[u.role])}</dd><dt>Username</dt><dd>${esc(u.username)}</dd>${extra.map(r => `<dt>${esc(r[0])}</dt><dd>${esc(r[1] || "—")}</dd>`).join("")}</dl></div></div></div>`
};
/* Shrink a picture to 256×256 (square crop) before uploading */
function shrink(file) {
  return new Promise((res, rej) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => { const S = 256, c = document.createElement("canvas"); c.width = c.height = S; const m = Math.min(img.width, img.height), x = (img.width - m) / 2, y = (img.height - m) / 2; c.getContext("2d").drawImage(img, x, y, m, m, 0, 0, S, S); URL.revokeObjectURL(url); res(c.toDataURL("image/jpeg", .85)) };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error("That file is not a picture we can read.")) }; img.src = url
  })
}
PAGES.profile.after = () => {
  $("#pw").onsubmit = async e => {
    e.preventDefault(); const err = $("#pwerr"); err.textContent = "";
    const cur = $("#pc").value, nw = $("#pn").value;
    if (!cur || !nw) { err.textContent = "Fill in the current and the new password."; return }
    if (nw !== $("#pr").value) { err.textContent = "The two new passwords do not match."; return }
    try { await api("/api/profile/password", { method: "POST", body: { current: cur, new: nw } }); e.target.reset(); okAlert("Password changed", "Your other logins were signed out.") }
    catch (x) { err.textContent = x.message }
  };
  const sync = () => { saveMe(); state.user = state.me.name; paintMe(); $("#pname").textContent = state.me.name; $("#pl-mail").textContent = state.me.email || "—"; $("#pl-phone").textContent = state.me.phone || "—"; $("#pl-addr").textContent = state.me.address || "—" };
  $("#cam").onclick = () => $("#pic").click();
  $("#pic").onchange = async e => {
    const f = e.target.files[0]; e.target.value = ""; if (!f) return;
    if (!/^image\//.test(f.type)) { errAlert("Choose a picture", "Pick a JPG, PNG or WebP image."); return }
    try {
      const img = await shrink(f), r = await api("/api/profile/avatar", { method: "POST", body: { image: img } });
      state.me.avatar = r.avatar; $("#avw .av").outerHTML = avatar(state.me, "xxl"); sync(); okAlert("Picture updated", "Your new profile picture is saved.")
    } catch (x) { errAlert("Couldn’t upload", x.message) }
  };
  $("#pf").onsubmit = async e => {
    e.preventDefault(); const err = $("#perr"); err.textContent = "";
    const b = { name: $("#fn").value.trim(), email: $("#fe").value.trim(), phone: $("#fp").value.trim(), address: $("#fa").value.trim() };
    if (!b.name) { err.textContent = "Enter your full name."; return }
    try { const r = await api("/api/profile", { method: "PATCH", body: b }); Object.assign(state.me, r.user); sync(); okAlert("Profile saved", "Your details were updated.") }
    catch (x) { err.textContent = x.message; errAlert("Couldn’t save", x.message) }
  }
};
boot("profile");
