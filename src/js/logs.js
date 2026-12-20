"use strict";
/* System logs: table, 10 rows per page */
PAGES.logs = () => `<div class="card"><div class="thead"><h2>${ic("file")} System Logs <span class="count" id="lc">0</span></h2><div class="tools"><select id="lr" aria-label="Role filter"><option value="">All roles</option><option value="admin">Admin</option><option value="teacher">Teaching</option><option value="staff">Non-Teaching</option><option value="student">Student</option><option value="guest">Guest</option></select><div class="sr">${ic("search")}<input id="lq" placeholder="Search by user, role or action…" aria-label="Search logs"></div></div><div class="acts"><button class="btn ghost" id="lverify" type="button">${ic("lock")} Verify log integrity</button></div></div>${tableHTML("lg", ["Date & time", "User", "Role", "Action", "Address"])}</div>`;
PAGES.logs.after = async () => {
  const { activity } = await api("/api/activity?limit=500");
  const T = makeTable("lg", 5, x => `<tr><td class="nw">${esc(fmtDateTime(x.at))}</td><td><div class="ucell">${avatar({ name: x.actor || "system" })}<b>${esc(x.actor || "system")}</b></div></td><td>${x.role ? roleBadge(x.role) : "—"}</td><td>${esc(x.msg)}</td><td class="nw note">${esc(x.ip || "—")}</td></tr>`, { empty: "No matching activity." });
  const draw = () => {
    const q = $("#lq").value.trim().toLowerCase(), r = $("#lr").value;
    const rows = activity.filter(x => (!r || x.role === r) && ((x.actor || "system") + " " + x.role + " " + x.msg).toLowerCase().includes(q));
    $("#lc").textContent = rows.length; T.set(rows)
  };
  let tm; $("#lq").oninput = () => { clearTimeout(tm); tm = setTimeout(draw, 150) }; $("#lr").onchange = draw;
  $("#lverify").onclick = async () => {
    try {
      const r = await api("/api/audit/verify"), S = await SW();
      if (r.ok) S.fire({ icon: "success", title: "The system log is intact", text: `${r.verified} entries are chained and unaltered` + (r.legacy ? ` (${r.legacy} older entries pre-date the chain).` : "."), confirmButtonText: "OK", ...swalLook() });
      else S.fire({ icon: "error", title: "The system log was changed", text: `The chain breaks at entry ${r.broken_at}. Entries were edited or removed.`, confirmButtonText: "OK", ...swalLook() })
    } catch (x) { errAlert("Couldn’t verify", x.message) }
  };
  draw()
};
boot("logs");
