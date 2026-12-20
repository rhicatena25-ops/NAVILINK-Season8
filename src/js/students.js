"use strict";
/* Student records: table (10 per page) · Add/Edit modal · archive only (history is kept) · View Archive */
const STATUS = ["Enrolled", "On leave", "Dropped"];
const PHONE = /^[0-9+()\-\s]{7,20}$/;
PAGES.manage = () => `<div class="card"><div class="thead"><h2>${ic("book")} ${state.role === "admin" ? "Student Records" : "Student Management"} <span class="count" id="smCount">0</span></h2>
<div class="tools"><select id="sp" aria-label="Program filter"></select><div class="sr">${ic("search")}<input id="sq" placeholder="Search name, ID, guardian or contact…" aria-label="Search students"></div></div>
<div class="acts"><a class="btn ghost" href="students_archive.html" title="View archived students">${ic("archive")} View Archive</a><button class="btn" id="sadd" title="Add a new student">${ic("plus")} Add Student</button></div></div>
${tableHTML("st", ["Student", "Program", "School year / level", "Guardian", "Contact", "Status", "Actions"])}</div>`;
PAGES.manage.after = () => {
  const T = makeTable("st", 7, r => `<tr><td><div class="ucell">${avatar(r, "lg")}<div><b>${esc(r.name)}</b><small>ID ${esc(r.id)}</small></div></div></td><td>${esc(r.program)}</td><td>${esc(r.year_level || "—")}</td><td>${esc(r.guardian || "—")}</td><td>${esc(r.contact || "—")}</td><td><select class="sel-s" data-id="${esc(r.id)}" aria-label="Status">${STATUS.map(s => `<option ${s === r.status ? "selected" : ""}>${s}</option>`).join("")}</select></td><td class="nw"><button class="act edit" data-edit="${esc(r.id)}" data-tip="Edit student" aria-label="Edit student">${ic("pencil")}</button><button class="act arch" data-arch="${esc(r.id)}" data-tip="Archive student" aria-label="Archive student">${ic("archive")}</button></td></tr>`, { empty: "No students match." });
  const progs = () => { const p = $("#sp"), cur = p.value; p.innerHTML = '<option value="">All programs</option>' + [...new Set(data.students.map(r => r.program))].sort().map(x => `<option>${esc(x)}</option>`).join(""); p.value = cur };
  const draw = keep => {
    const q = $("#sq").value.toLowerCase(), p = $("#sp").value;
    const rows = data.students.filter(r => (!p || r.program === p) && [r.id, r.name, r.guardian, r.contact, r.year_level].join(" ").toLowerCase().includes(q));
    $("#smCount").textContent = rows.length; T.set(rows, keep)
  };
  const form = (r, editing) => `${field("Student ID" + (editing ? " *" : ""), `<input id="si" value="${esc(r.id || "")}" maxlength="20" placeholder="${editing ? "e.g. 2026-1001" : "Leave empty for the next number"}" autocomplete="off">`)}<div class="frow">${field("Full name *", `<input id="sn" value="${esc(r.name)}" maxlength="100" placeholder="e.g. Juan Dela Cruz">`)}${field("Program *", `<input id="sg" value="${esc(r.program)}" maxlength="40" placeholder="e.g. G7">`)}</div><div class="frow">${field("School year / level", `<input id="sy" value="${esc(r.year_level)}" maxlength="40" placeholder="e.g. SY 2026–2027, Grade 7">`)}${field("Contact number", `<input id="sc" type="tel" value="${esc(r.contact)}" maxlength="20" placeholder="e.g. 0917 000 0000" autocomplete="off">`)}</div>${field("Guardian info", `<input id="sd" value="${esc(r.guardian)}" maxlength="120" placeholder="Name, relationship">`)}`;
  const read = () => ({ id: $("#si").value.trim(), name: $("#sn").value.trim(), program: $("#sg").value.trim(), year_level: $("#sy").value.trim(), guardian: $("#sd").value.trim(), contact: $("#sc").value.trim() });
  const SID = /^[A-Za-z0-9][A-Za-z0-9-]{2,19}$/;
  const check = (f, M, editing) => { if ((editing || f.id) && !SID.test(f.id)) { M.setErr("Student ID: 3-20 letters, numbers or dashes (e.g. 2026-1001)."); return false } if (!f.name || !f.program) { M.setErr("Enter the student’s name and program."); return false } if (f.contact && !PHONE.test(f.contact)) { M.setErr("Contact number can only use digits, spaces, +, - and parentheses."); return false } return true };

  $("#sadd").onclick = () => modal({
    title: "Add New Student", icon: "book", submit: "Add Student", submitIcon: "plus", body: form({ id: "", name: "", program: "", year_level: "", guardian: "", contact: "" }, false),
    onSubmit: async (_, M) => {
      const f = read(); if (!check(f, M)) return false;
      const s = (await api("/api/students", { method: "POST", body: f })).student; data.students.push(s); progs(); draw(true); okAlert("Student added", s.name + " (" + s.id + ") was added.")
    }
  });
  $("#st-b").onchange = async e => {
    const s = e.target.closest("select[data-id]"); if (!s) return;
    try { await api("/api/students/" + encodeURIComponent(s.dataset.id), { method: "PATCH", body: { status: s.value } }); data.students.find(r => r.id === s.dataset.id).status = s.value; okAlert("Status updated", "Marked as " + s.value + ".") }
    catch (x) { errAlert("Couldn’t update", x.message); draw(true) }
  };
  $("#st-b").onclick = async e => {
    const ed = e.target.closest("[data-edit]"), ar = e.target.closest("[data-arch]");
    if (ed) {
      const r = data.students.find(x => x.id === ed.dataset.edit); if (!r) return;
      modal({
        title: "Edit Student " + r.id, icon: "edit", submit: "Save Changes", body: form(r, true),
        onSubmit: async (_, M) => { const f = read(); if (!check(f, M, true)) return false; await api("/api/students/" + encodeURIComponent(r.id), { method: "PATCH", body: f }); Object.assign(r, f); progs(); draw(true); okAlert("Changes saved", r.name + " was updated.") }
      }); return
    }
    if (!ar) return;
    const r = data.students.find(x => x.id === ar.dataset.arch); if (!r) return;
    if (!await askAlert("Archive this student?", `${r.name}’s record is kept for history. You can restore it anytime from View Archive.`, "Yes, archive")) return;
    try { await api(`/api/students/${encodeURIComponent(r.id)}/archive`, { method: "POST" }); data.students = data.students.filter(x => x !== r); progs(); draw(true); okAlert("Student archived", r.name + " was moved to the archive.") }
    catch (x) { errAlert("Couldn’t archive", x.message) }
  };
  let t; $("#sq").oninput = () => { clearTimeout(t); t = setTimeout(draw, 150) }; $("#sp").onchange = () => draw();
  progs(); draw()
};
boot("manage", ["students"]);
