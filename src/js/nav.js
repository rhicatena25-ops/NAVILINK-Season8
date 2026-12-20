"use strict";
PAGES.nav = function () {
    const opt = (l, v, sel) => `<option value="${esc(v)}" ${sel ? "selected" : ""}>${esc(l)}</option>`;
    const here = (state.gps && N[state.gps] ? [["📡 My GPS position", state.gps]] : []).concat(PLACES.map(p => [p.name, p.node]));
    const alg = [["astar", "A*"], ["dijkstra", "Dijkstra"], ["both", "Compare both"]].map(([v, l]) => opt(l, v, state.algo === v)).join("");
    const adminTools = state.role === "admin" ? `<div class="adminbar"><span class="note"><b>Admin Map Controls:</b> BCIHS (${fmt10(BCIHS.lat)}°N, ${fmt10(BCIHS.lng)}°E, z=${BCIHS.zoom}) · ${Object.keys(N).length} nodes, ${PLACES.length} landmarks</span><button type="button" class="btn ghost sm" id="refmap">${ic("restore")} Refresh Campus Map</button></div>
        <div class="adminbar">${state.draw ? `<span class="row"><button type="button" class="btn sm" id="wsave">${ic("check")} Save walkway</button><button type="button" class="btn ghost sm" id="wundo">${ic("restore")} Undo point</button><button type="button" class="btn ghost sm" id="wcancel">${ic("x")} Cancel</button></span><span class="note">Tap the map to trace a walkway. Tap near a path or point to connect to it.</span>` : `<span class="row"><button type="button" class="btn ghost sm" id="wdraw">${ic("edit")} Draw walkway</button><button type="button" class="btn ghost sm" id="wdel">${ic("trash")} Remove last walkway</button><button type="button" class="btn ghost sm" id="wren">${ic("edit")} Rename place</button></span><span class="note">Walkways you draw show in green and are used for routing. Click a place on the map to rename it.</span>`}</div>` : "";
    return `<div class="card"><h2>${ic("compass")} Find a place on campus</h2>${adminTools}${MAPNOTE()}
 <div class="fgrid">${field("Your location", `<select id="gps">${here.map(([l, v]) => opt(l, v, state.from === v)).join("")}</select>`)}
 ${field("Destination", `<select id="dst"><option value="">Choose…</option>${PLACES.filter(p => p.node !== state.from).map(p => opt(p.name, p.node, state.dest === p.node)).join("")}</select>`)}
 ${field("Algorithm", `<select id="alg">${alg}</select>`)}</div>
 <div class="row" data-s="margin-top:14px"><button class="btn" id="show">${ic("route")} Display path</button><button class="btn ghost" id="loc">${ic("pin")} Use my GPS</button><button class="btn ghost" id="trk">${state.tracking ? "■ Stop live tracking" : "▶ Live tracking (A*)"}</button></div></div>
 <div class="navgrid"><div class="card"><div id="map"></div></div>
 <div class="card"><h2>${ic("flag")} Route summary</h2><div id="msg" role="status"><div class="sumempty">${ic("compass")}<p>Choose a destination and the blue path will light up on the map, with a summary of the location here.</p></div></div></div></div>`
};
PAGES.nav.after = () => {
    drawMap($("#map"), state.route);
    $("#gps").onchange = e => { const x = e.target.value; if (x !== state.gps) { state.gps = null; state.gpsLL = null; state.gpsAcc = null } state.from = x; state.route = null; saveUi(); render() };
    $("#dst").onchange = e => { state.dest = e.target.value; state.route = null; saveUi(); if (state.tracking && state.lastF) updateTrack(state.lastF); else if (state.dest) showRoute(state.from, state.dest, $("#msg"), $("#map")) };
    $("#alg").onchange = e => { state.algo = e.target.value; saveUi() };
    $("#show").onclick = () => showRoute(state.from, $("#dst").value, $("#msg"), $("#map"));
    $("#loc").onclick = locate; $("#trk").onclick = toggleTrack;
    const on = (id, f) => { const b = $(id); if (b) b.onclick = f };
    on("#wdraw", () => { state.draw = { pts: [] }; render() });
    on("#wundo", () => { state.draw.pts.pop(); drawDraft() });
    on("#wcancel", () => { state.draw = null; render() });
    on("#wsave", saveWalkway); on("#wdel", removeLastWalkway); on("#wren", () => renamePlace());
    const ref = $("#refmap");
    if (ref) ref.onclick = async () => { ref.disabled = true; ref.textContent = "Refreshing…"; try { const r = await api("/api/campus?refresh=1"); setCampus(r.campus); LM = null; render() } catch (x) { $("#msg").textContent = x.message; ref.disabled = false; ref.textContent = "↻ Refresh Campus Map" } }
};
boot("nav", ["campus"]);
