"use strict";
/* Archived students: their own page (restore from here) */
PAGES.studarch = () => `<a class="backlink" href="students.html">${ic("back")} Back to ${state.role === "admin" ? "Student Records" : "Student Management"}</a>
<div class="card"><div class="thead"><h2>${ic("archive")} Archived Students <span class="count" id="ac">0</span></h2><div class="tools"><div class="sr">${ic("search")}<input id="aq" placeholder="Search archived students…" aria-label="Search archived students"></div>${dfHTML("ad")}</div></div>
${tableHTML("sat", ["Student", "Program", "School year / level", "Guardian", "Date archived", "Time archived", "Actions"])}</div>`;
PAGES.studarch.after = async () => {
  let list = (await api("/api/students?archived=1")).students;
  const T = makeTable("sat", 7, r => `<tr><td><div class="ucell">${avatar(r, "lg")}<div><b>${esc(r.name)}</b><small>ID ${esc(r.id)}</small></div></div></td><td>${esc(r.program)}</td><td>${esc(r.year_level || "—")}</td><td>${esc(r.guardian || "—")}</td><td class="nw">${esc(fmtDate(r.archived_at))}</td><td class="nw">${esc(fmtTime(r.archived_at))}</td><td class="nw"><button class="act res" data-res="${esc(r.id)}" data-tip="Restore student" aria-label="Restore student">${ic("restore")}</button></td></tr>`, { empty: "Nothing is archived." });
  const draw = keep => { const q = $("#aq").value.trim().toLowerCase(), rows = list.filter(r => dfMatch("ad", r.archived_at) && [r.name, r.id, r.guardian].join(" ").toLowerCase().includes(q)); $("#ac").textContent = rows.length; T.set(rows, keep) };
  let tm; $("#aq").oninput = () => { clearTimeout(tm); tm = setTimeout(draw, 150) };
  $("#sat-b").onclick = async e => {
    const b = e.target.closest("[data-res]"); if (!b) return;
    const r = list.find(x => x.id === b.dataset.res); if (!r) return;
    if (!await askAlert("Restore this student?", r.name + " will be back in the student records.", "Yes, restore")) return;
    try { await api(`/api/students/${encodeURIComponent(r.id)}/restore`, { method: "POST" }); list = list.filter(x => x !== r); draw(true); okAlert("Student restored", r.name + " is back in the records.") }
    catch (x) { errAlert("Couldn’t restore", x.message) }
  };
  dfYears("ad", list.map(r => r.archived_at)); $("#ad-m").onchange = $("#ad-y").onchange = () => draw();
  draw()
};
boot("studarch");
