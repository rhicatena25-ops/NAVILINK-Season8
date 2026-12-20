"use strict";
/* All notifications: table (10 per page) with type and month/year filters */
PAGES.notifs = () => `<div class="card"><div class="thead"><h2>${ic("bell")} All Notifications <span class="count" id="nc">0</span></h2><div class="tools"><div class="sr">${ic("search")}<input id="nq" placeholder="Search notifications…" aria-label="Search notifications"></div><select id="nk" aria-label="Type"><option value="">All types</option><option value="event">Events</option><option value="announcement">Announcements</option></select>${dfHTML("nd")}</div></div>${tableHTML("nt", ["Notification", "Type", "Date", "Time"])}</div>`;
PAGES.notifs.after = async () => {
  const r = await api("/api/notifications?all=1"), items = r.items;
  if (r.unread) api("/api/notifications/read", { method: "POST" }).catch(() => { });
  const T = makeTable("nt", 4, n => `<tr><td><a class="nlink${n.unread ? " new" : ""}" href="${esc(n.link)}">${ic(n.kind === "event" ? "calendar" : "speaker")}<span>${esc(n.text)}</span></a></td><td><span class="badge">${n.kind === "event" ? "Event" : "Announcement"}</span></td><td class="nw">${esc(fmtDate(n.at))}</td><td class="nw">${esc(fmtTime(n.at))}</td></tr>`, { empty: "No notifications found." });
  const draw = () => { const q = $("#nq").value.trim().toLowerCase(), k = $("#nk").value; const rows = items.filter(n => (!k || n.kind === k) && dfMatch("nd", n.at) && n.text.toLowerCase().includes(q)); $("#nc").textContent = rows.length; T.set(rows) };
  dfYears("nd", items.map(n => n.at));
  let tm; $("#nq").oninput = () => { clearTimeout(tm); tm = setTimeout(draw, 150) }; $("#nk").onchange = $("#nd-m").onchange = $("#nd-y").onchange = draw;
  draw()
};
boot("notifs");
