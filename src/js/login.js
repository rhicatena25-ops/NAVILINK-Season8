if ($("#thm")) { $("#thm").onclick = () => applyTheme(isDark() ? "light" : "dark"); applyTheme(state.theme) }
"use strict";
state.role = "student";
if (location.search.includes("expired")) $("#err").textContent = "Your session ended. Please log in again.";
/* Login */
const EYE = '<svg class="on" viewBox="0 0 24 24"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg><svg class="off" viewBox="0 0 24 24"><path d="M17.9 17.9A10.9 10.9 0 0 1 12 19C5 19 1 12 1 12a18.5 18.5 0 0 1 5.1-5.9M9.9 4.2A10.7 10.7 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.2 3.2M14.1 14.1a3 3 0 1 1-4.2-4.2M1 1l22 22"/></svg>';
document.querySelectorAll(".eye").forEach(b => {
    b.innerHTML = EYE; b.onclick = () => {
        const i = b.parentElement.querySelector("input"), show = i.type === "password";
        i.type = show ? "text" : "password"; b.setAttribute("aria-pressed", show); b.setAttribute("aria-label", show ? "Hide password" : "Show password"); i.focus()
    }
});
document.querySelectorAll(".role").forEach(b => b.onclick = () => {
    state.role = b.dataset.r;
    document.querySelectorAll(".role").forEach(x => x.setAttribute("aria-pressed", x === b));
    $("#cred").classList.toggle("hide", state.role === "guest"); $("#gname").classList.toggle("hide", state.role !== "guest"); $("#err").textContent = ""
});
api("/api/public-config").then(c => { if (!c.guest) { const g = document.querySelector('.role[data-r="guest"]'); if (g) g.remove(); document.querySelector(".roles").classList.add("no-guest") } }).catch(() => { });
$("#go").onclick = async () => {
    const e = $("#err"), guest = state.role === "guest"; e.textContent = "";
    const b = guest ? { role: "guest", name: $("#g").value.trim(), password: $("#gp").value } : { role: state.role, username: $("#u").value.trim(), password: $("#p").value };
    if (guest ? !b.name : !b.username) { e.textContent = guest ? "Enter your name to continue as a guest." : "Enter your username."; return }
    $("#go").disabled = true;
    try {
        const r = await api("/api/login", { method: "POST", body: b });
        sessionStorage.clear(); sessionStorage.setItem("nav_session", JSON.stringify({ me: r.user }));
        location.href = "dashboard.html"
    }
    catch (x) { e.textContent = x.status === 401 ? "Wrong username or password. Check your user type and try again." : x.status ? x.message : location.protocol === "file:" ? "Open the app through the server: run python Backend.py, then visit http://127.0.0.1:5000" : "Can’t reach the NAVILINK server. Start it with: python Backend.py"; $("#go").disabled = false }
};
document.addEventListener("keydown", e => { if (e.key === "Enter") $("#go").click() });
