"use strict";
/* Event calendar + events table (10 per page) · Add Event modal (admin) */
const cal = { y: new Date().getFullYear(), m: new Date().getMonth(), sel: null };
const dayKey = (y, m, d) => y + "-" + pad(m + 1) + "-" + pad(d);
const evParts = x => { const i = (x.detail || "").indexOf(" · "); return i < 0 ? ["—", x.detail || "—"] : [x.detail.slice(0, i), x.detail.slice(i + 3)] };
function showCalendar(box, onSel) {
  const first = new Date(cal.y, cal.m, 1).getDay(), total = new Date(cal.y, cal.m + 1, 0).getDate(), tk = today();
  let cells = '<div class="cday empty"></div>'.repeat(first);
  for (let d = 1; d <= total; d++) {
    const k = dayKey(cal.y, cal.m, d), ev = data.events.filter(x => x.ts === k);
    cells += `<button class="cday${k === tk ? " today" : ""}${k === cal.sel ? " sel" : ""}" data-k="${k}"><b>${d}</b>${ev.slice(0, 2).map(x => `<span class="chip">${esc(x.title)}</span>`).join("")}${ev.length > 2 ? `<small>+${ev.length - 2} more</small>` : ""}</button>`
  }
  box.innerHTML = `<div class="calhead"><button class="cbtn" id="cprev" aria-label="Previous month">‹</button><h2>${MONTHS[cal.m]} ${cal.y}</h2><button class="cbtn" id="ctoday">Today</button><button class="cbtn" id="cnext" aria-label="Next month">›</button></div><div class="cgrid">${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map(d => `<div class="cwk">${d}</div>`).join("")}${cells}</div>`;
  const shift = n => { cal.m += n; if (cal.m < 0) { cal.m = 11; cal.y-- } if (cal.m > 11) { cal.m = 0; cal.y++ } cal.sel = null; showCalendar(box, onSel); onSel() };
  box.querySelector("#cprev").onclick = () => shift(-1); box.querySelector("#cnext").onclick = () => shift(1);
  box.querySelector("#ctoday").onclick = () => { const n = new Date(); cal.y = n.getFullYear(); cal.m = n.getMonth(); cal.sel = null; showCalendar(box, onSel); onSel() };
  box.querySelectorAll(".cday[data-k]").forEach(b => b.onclick = () => { cal.sel = cal.sel === b.dataset.k ? null : b.dataset.k; showCalendar(box, onSel); onSel() })
}
PAGES.events = () => {
  const admin = state.role === "admin";
  return `<div class="card"><h2>${ic("calendar")} Event calendar</h2><div id="calBox"></div></div>
<div class="card"><div class="thead"><h2>${ic("list")} Events <span class="count" id="ec">0</span></h2><div class="tools"><select id="ef" aria-label="Show"><option value="">All events</option><option value="up">Upcoming</option><option value="past">Past</option></select><div class="sr">${ic("search")}<input id="eq" placeholder="Search events…" aria-label="Search events"></div></div>${admin ? `<div class="acts"><button class="btn" id="eadd">${ic("plus")} Add Event</button></div>` : ""}</div><div id="edate"></div>${tableHTML("ev", admin ? ["Date", "Event", "Time", "Location", "Status", "Actions"] : ["Date", "Event", "Time", "Location", "Status"])}</div>`
};
PAGES.events.after = () => {
  const admin = state.role === "admin";
  const T = makeTable("ev", admin ? 6 : 5, x => { const [t, p] = evParts(x), up = x.ts >= today(); return `<tr><td class="nw"><b>${esc(fmtDate(x.ts))}</b></td><td>${esc(x.title)}</td><td class="nw">${esc(t)}</td><td>${esc(p)}</td><td><span class="st ${up ? "on" : "off"}">${up ? "Upcoming" : "Past"}</span></td>${admin ? `<td class="nw"><button class="act arch" data-del="${x.id}">${ic("trash")} Delete</button></td>` : ""}</tr>` }, { empty: "No events found." });
  const draw = keep => {
    const q = $("#eq").value.trim().toLowerCase(), f = $("#ef").value, t = today();
    const rows = data.events.filter(x => (!cal.sel || x.ts === cal.sel) && (!f || (f === "up" ? x.ts >= t : x.ts < t)) && (x.title + " " + x.detail + " " + x.ts).toLowerCase().includes(q));
    $("#ec").textContent = rows.length; T.set(rows, keep);
    $("#edate").innerHTML = cal.sel ? `<div class="chip-f">Showing events on ${esc(fmtDate(cal.sel))} <button type="button" id="eclr" aria-label="Show all dates">${ic("x")}</button></div>` : "";
    const c = $("#eclr"); if (c) c.onclick = () => { cal.sel = null; showCalendar(box, draw); draw() }
  };
  const box = $("#calBox"); showCalendar(box, draw);
  $("#eq").oninput = debounce(() => draw()); $("#ef").onchange = () => draw();
  draw();
  if (!admin) return;
  $("#ev-b").onclick = async e => {
    const b = e.target.closest("[data-del]"); if (!b) return;
    const ev = data.events.find(x => String(x.id) === b.dataset.del); if (!ev) return;
    if (!await askAlert("Delete this event?", `“${ev.title}” will be removed from the calendar for everyone.`, "Yes, delete")) return;
    try { await api("/api/events/" + ev.id, { method: "DELETE" }); data.events = data.events.filter(x => x !== ev); showCalendar(box, draw); draw(true); okAlert("Event deleted", ev.title + " was removed.") }
    catch (x) { errAlert("Couldn’t delete", x.message) }
  };
  $("#eadd").onclick = () => modal({
    title: "Add New Event", icon: "calendar", submit: "Save Event", submitIcon: "check",
    body: `${field("Event name *", `<input id="en" maxlength="100" placeholder="e.g. Intramurals Opening">`)}<div class="frow"><div class="fld"><span>Date *</span>${dateField("ed", cal.sel)}</div>${field("Time *", `<input id="et" type="time">`)}</div>${field("Location *", `<input id="ep" maxlength="80" placeholder="e.g. Gymnasium 1">`)}`,
    onSubmit: async (_, M) => {
      const t = $("#en").value.trim(), d = readDate("ed"), h = $("#et").value, p = $("#ep").value.trim();
      if (d === null) { M.setErr("That date doesn’t exist. Check the day and month."); return false }
      if (!t || !d || !h || !p) { M.setErr("Fill in the name, date, time and location."); return false }
      const [H, Mi] = h.split(":").map(Number), detail = (H % 12 || 12) + ":" + pad(Mi) + " " + (H < 12 ? "AM" : "PM") + " · " + p;
      const r = await api("/api/events", { method: "POST", body: { title: t, ts: d, detail } });
      data.events.push(r.event); data.events.sort((a, b) => a.ts < b.ts ? -1 : 1); showCalendar(box, draw); draw(); okAlert("Event added", t + " was added to the calendar.")
    }
  })
};
boot("events", ["events"]);
