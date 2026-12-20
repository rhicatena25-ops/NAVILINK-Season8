"use strict";
/* Archived accounts: their own page (restore from here) */
PAGES.usersarch = () => `<a class="backlink" href="users.html">${ic("back")} Back to User Management</a>
<div class="card"><div class="thead"><h2>${ic("archive")} Archived Users <span class="count" id="ac">0</span></h2><div class="tools"><select id="ar" aria-label="Role filter"><option value="">All roles</option><option value="teacher">Teaching</option><option value="staff">Non-Teaching</option><option value="student">Student</option></select><div class="sr">${ic("search")}<input id="aq" placeholder="Search archived accounts…" aria-label="Search archived accounts"></div>${dfHTML("ad")}</div></div>
${tableHTML("at", ["User details", "Role", "Details", "Date archived", "Time archived", "Actions"])}</div>`;
PAGES.usersarch.after = async () => {
  let list = (await api("/api/users?archived=1")).users;
  const detail = u => Object.values(u.details || {}).join(" · ") || "—";
  const T = makeTable("at", 6, u => `<tr><td><div class="ucell">${avatar(u, "lg")}<div><b>${esc(u.name)}</b><small>@${esc(u.username)}</small></div></div></td><td>${roleBadge(u.role)}</td><td>${esc(detail(u))}</td><td class="nw">${esc(fmtDate(u.archived_at))}</td><td class="nw">${esc(fmtTime(u.archived_at))}</td><td class="nw"><button class="act res" data-res="${esc(u.username)}" data-tip="Restore user" aria-label="Restore user">${ic("restore")}</button></td></tr>`, { empty: "Nothing is archived." });
  const draw = keep => { const q = $("#aq").value.trim().toLowerCase(), r = $("#ar").value, rows = list.filter(u => (!r || u.role === r) && dfMatch("ad", u.archived_at) && (u.name + " " + u.username).toLowerCase().includes(q)); $("#ac").textContent = rows.length; T.set(rows, keep) };
  let tm; $("#aq").oninput = () => { clearTimeout(tm); tm = setTimeout(draw, 150) }; $("#ar").onchange = () => draw();
  $("#at-b").onclick = async e => {
    const b = e.target.closest("[data-res]"); if (!b) return;
    const u = list.find(x => x.username === b.dataset.res); if (!u) return;
    if (!await askAlert("Restore this account?", u.name + " will be able to log in again.", "Yes, restore")) return;
    try { await api(`/api/users/${encodeURIComponent(u.username)}/restore`, { method: "POST" }); list = list.filter(x => x !== u); draw(true); okAlert("Account restored", u.name + " can log in again.") }
    catch (x) { errAlert("Couldn’t restore", x.message) }
  };
  dfYears("ad", list.map(u => u.archived_at)); $("#ad-m").onchange = $("#ad-y").onchange = () => draw();
  draw()
};
boot("usersarch");
