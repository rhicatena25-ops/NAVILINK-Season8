"use strict";
/* Dashboard: admin sees totals + pie/bar charts; everyone else gets a simple welcome page (no map here any more) */
const ALGO_NAME = { astar: "A*", dijkstra: "Dijkstra", both: "Compare both", "astar-live": "Live tracking (A*)", other: "Other" };
PAGES.home = function () {
  const s = state.role, admin = s === "admin";
  const hero = `<div class="hero"><div><small class="hi">${greet},</small><h1>${esc(state.user)}!</h1><p>Let’s make your school day easier with NAVILINK.</p></div>${s === "guest" ? "" : `<a class="me" href="profile.html" title="My profile">${avatar(state.me, "xl")}<span><b>${esc(state.user)}</b><br><span class="rb">${esc(ROLE_SHORT[s])}</span></span></a>`}</div>`;
  if (admin) return `${hero}
<div class="stats" id="stats">${'<div class="sk sk-tile"></div>'.repeat(4)}</div>
<div class="charts">
 <div class="card span4"><h2>${ic("users")} Users by role</h2><div id="c-users"><div class="sk sk-chart"></div></div></div>
 <div class="card span4"><h2>${ic("book")} Students by status</h2><div id="c-status"><div class="sk sk-chart"></div></div></div>
 <div class="card span4"><h2>${ic("route")} Route searches</h2><div id="c-routes"><div class="sk sk-chart"></div></div></div>
 <div class="card span6"><h2>${ic("bar")} Students per grade / program</h2><div id="c-prog"><div class="sk sk-chart"></div></div></div>
 <div class="card span6"><h2>${ic("clock")} Schedules per day <span class="sub" id="c-own"></span></h2><div id="c-sched"><div class="sk sk-chart"></div></div></div>
 <div class="card span8"><h2>${ic("calendar")} Events per month</h2><div id="c-ev"><div class="sk sk-chart"></div></div></div>
 <div class="card span4"><h2>${ic("calendar")} Upcoming events</h2>${evHTML()}</div>
 <div class="card span6"><h2>${ic("activity")} Recent activity</h2><div id="act">${'<div class="sk sk-line" data-s="margin:14px 0"></div>'.repeat(5)}</div></div>
 <div class="card span6"><h2>${ic("speaker")} Announcements</h2>${annHTML()}</div>
</div>`;
  const quick = MENUS[s].filter(m => m[0] !== "home").slice(0, 5).map(m => `<button class="q" data-go="${m[0]}" type="button">${ic(m[1])}${esc(m[2])}</button>`).join("");
  const mine = s === "guest" ? "" : `<div class="card"><h2>${ic("clock")} My schedule this week</h2><div id="c-mine"><div class="sk sk-chart"></div></div></div>`;
  return `${hero}<div class="charts"><div class="stack span8"><div class="card"><h2>${ic("compass")} Quick access</h2><div class="quick">${quick}</div></div>${mine}</div><div class="stack span4"><div class="card"><h2>${ic("calendar")} Upcoming events</h2>${evHTML()}</div><div class="card"><h2>${ic("speaker")} Announcements</h2>${annHTML()}</div></div></div>`
};
PAGES.home.after = async () => {
  $("#view").addEventListener("click", e => { const b = e.target.closest("[data-go]"); if (b) go(b.dataset.go) });      // (inline onclick is refused by the Content-Security-Policy)
  if (state.role === "admin") {
    const [s, c, a] = await Promise.all([api("/api/stats"), api("/api/charts"), api("/api/activity?limit=6")]);
    $("#stats").innerHTML = [["s1", "users", s.users, "Total users"], ["s2", "book", s.students, "Total students"], ["s3", "clock", s.schedules, "Total schedules"], ["s4", "calendar", s.events, "Upcoming events"]].map(([k, i, v, l]) => `<div class="stat ${k}"><span class="si">${ic(i)}</span><div><strong>${v}</strong><span>${l}</span></div></div>`).join("");
    $("#c-users").innerHTML = pieHTML(c.users_by_role.map(([r, n]) => [ROLE_SHORT[r] || r, n]), { pie: true, label: "Users by role" });
    $("#c-status").innerHTML = pieHTML(c.students_by_status, { center: "Students", label: "Students by status" });
    $("#c-routes").innerHTML = pieHTML(c.routes_by_algo.map(([r, n]) => [ALGO_NAME[r] || r, n]), { pie: true, label: "Route searches by algorithm" });
    $("#c-prog").innerHTML = barsHTML(c.students_by_program, { label: "Students per program" });
    $("#c-sched").innerHTML = barsHTML(c.schedules_by_day, { label: "Schedule entries per day" });
    $("#c-own").textContent = c.schedule_owners + " with a schedule";
    $("#c-ev").innerHTML = barsHTML(c.events_by_month, { label: "Events per month" });
    $("#act").innerHTML = a.activity.map(x => `<div class="ann"><span><span class="dot">●</span> <b>${esc(x.actor || "system")}</b> · ${esc(x.msg)}</span><small>${esc(fmtDateTime(x.at))}</small></div>`).join("") || '<p class="note">No activity yet.</p>'
  } else if ($("#c-mine")) {
    const rows = (await api("/api/schedule")).rows, DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    $("#c-mine").innerHTML = barsHTML(DAYS.map(d => [d, rows.filter(r => r[0] === d).length]), { label: "My classes per day" })
  }
};
boot("home", ["events", "anns"]);
