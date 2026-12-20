"use strict";
/* Announcements: table (10 per page) · Post modal with optional picture (admin) · SweetAlert confirmations */
PAGES.announce = function () {
  const admin = state.role === "admin";
  return `<div class="card"><div class="thead"><h2>${ic("speaker")} ${admin ? "Make Announcements" : "Announcements"} <span class="count" id="ac">0</span></h2><div class="tools"><div class="sr">${ic("search")}<input id="aqs" placeholder="Search announcements…" aria-label="Search announcements"></div></div>${admin ? `<div class="acts"><button class="btn" id="aadd">${ic("plus")} Post Announcement</button></div>` : ""}</div>${tableHTML("an", admin ? ["Announcement", "Date", "Actions"] : ["Announcement", "Date"])}</div>`
};
PAGES.announce.after = async () => {
  const admin = state.role === "admin";
  const reload = async () => { data.anns = (await api("/api/announcements?images=1")).announcements };
  await reload();
  const T = makeTable("an", admin ? 3 : 2, a => `<tr><td><div class="atext">${a.image ? `<img class="thumb" src="${esc(a.image)}" alt="Announcement picture – click to enlarge" loading="lazy" decoding="async" data-img="${a.id}" tabindex="0">` : ""}<p>${esc(a.text)}</p></div></td><td class="nw">${esc(fmtDate(a.date))}</td>${admin ? `<td class="nw"><button class="act arch" data-del="${a.id}">${ic("trash")} Delete</button></td>` : ""}</tr>`, { empty: "No announcements." });
  const draw = keep => { const q = $("#aqs").value.trim().toLowerCase(), rows = data.anns.filter(a => a.text.toLowerCase().includes(q)); $("#ac").textContent = rows.length; T.set(rows, keep) };
  $("#aqs").oninput = debounce(() => draw());
  draw();
  const open = e => { const t = e.target.closest("[data-img]"); if (!t) return; const a = data.anns.find(x => String(x.id) === t.dataset.img); if (a) showImage(a.image, "Announcement · " + fmtDate(a.date)) };
  $("#an-b").addEventListener("click", open);
  $("#an-b").addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(e) } });
  if (!admin) return;
  $("#aadd").onclick = () => {
    let pic = null;
    modal({
      title: "Post Announcement", icon: "speaker", submit: "Post Announcement", submitIcon: "check",
      body: `${field("Announcement *", `<textarea id="at" rows="4" maxlength="500" placeholder="Write an announcement…"></textarea>`)}${field("Picture <small>(optional)</small>", `<input id="ai" type="file" accept="image/png,image/jpeg,image/webp">`)}<div class="prev" id="aprev"><img alt="Picture preview"><button type="button" id="arm" aria-label="Remove picture">${ic("x")}</button></div>`,
      onOpen: M => {
        $("#ai").onchange = async e => {
          const f = e.target.files[0]; M.setErr(""); if (!f) return;
          try { pic = await shrinkImage(f, 1280); $("#aprev img").src = pic; $("#aprev").classList.add("on") }
          catch (x) { pic = null; e.target.value = ""; $("#aprev").classList.remove("on"); M.setErr(x.message) }
        };
        $("#arm").onclick = () => { pic = null; $("#ai").value = ""; $("#aprev").classList.remove("on") }
      },
      onSubmit: async (_, M) => {
        const t = $("#at").value.trim(); if (!t) { M.setErr("Write the announcement first."); return false }
        await api("/api/announcements", { method: "POST", body: { text: t, image: pic || "" } }); await reload(); draw(); okAlert("Announcement posted", "Everyone can see it now.")
      }
    })
  };
  $("#an-b").addEventListener("click", async e => {
    const b = e.target.closest("[data-del]"); if (!b) return;
    if (!await askAlert("Delete this announcement?", "It will disappear for everyone, including its notification.", "Yes, delete")) return;
    try { await api("/api/announcements/" + b.dataset.del, { method: "DELETE" }); await reload(); draw(true); okAlert("Announcement deleted") }
    catch (x) { errAlert("Couldn’t delete", x.message) }
  })
};
boot("announce", []);
