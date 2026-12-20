"use strict";
/* Campus graph from OpenStreetMap */
const DP = 10;
const EARTH_R = 6371008.8;
const fmt10 = n => Number(n).toFixed(DP);
const round10 = n => Number(Number(n).toFixed(DP));
const toRad = d => d * Math.PI / 180;
const haversine = (a, b) => {                    // a, b = [lat, lng]
  const dLat = toRad(b[0] - a[0]), dLng = toRad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(h)))
};

let N = {}, E = [], adj = {}, PLACES = [], CAMPUS = null; // N: vertex id -> [lat, lng]
const dist = (a, b) => haversine(N[a], N[b]);
function setCampus(c) {
  if (!c || !c.nodes) throw new Error("Campus map has no nodes.");
  CAMPUS = c; N = {}; adj = {}; PLACES = c.places || [];
  for (const k in c.nodes) { N[k] = [round10(c.nodes[k][0]), round10(c.nodes[k][1])]; adj[k] = [] }
  const seen = new Set(); E = [];
  (c.edges || []).forEach(([a, b]) => {
    if (a === b || !N[a] || !N[b]) return;
    const key = a < b ? a + "|" + b : b + "|" + a; if (seen.has(key)) return; seen.add(key);
    const w = dist(a, b); if (!(w > 0)) return;
    E.push([a, b]); adj[a].push([b, w]); adj[b].push([a, w])
  })
}
const placeName = id => (PLACES.find(p => p.node === id) || {}).name;
const defaultFrom = () => (PLACES.find(p => /gate/i.test(p.name)) || PLACES[0] || {}).node || "";
let campusP = null;
function ensureCampus() { return campusP || (campusP = api("/api/campus").then(r => { setCampus(r.campus); state.mapError = ""; if (!state.from || !N[state.from]) state.from = defaultFrom(); if (state.gps && !N[state.gps]) state.gps = null; return loadMapCfg() }).catch(x => { state.mapError = x.message; campusP = null; return false })) }
const placeList = () => '<datalist id="places"></datalist>';
const fillPlaces = () => { const d = $("#places"); if (d) d.innerHTML = PLACES.map(p => `<option value="${esc(p.name)}">`).join("") };

/*  Shortest path: binary-heap Dijkstra and A*  */
class MinHeap {
  constructor() { this.a = [] }
  get size() { return this.a.length }
  less(x, y) { return x[0] < y[0] || (x[0] === y[0] && x[1] > y[1]) }
  push(e) { const a = this.a; a.push(e); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (!this.less(a[i], a[p])) break;[a[i], a[p]] = [a[p], a[i]]; i = p } }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) { a[0] = last; let i = 0; for (; ;) { let l = 2 * i + 1, r = l + 1, m = i; if (l < a.length && this.less(a[l], a[m])) m = l; if (r < a.length && this.less(a[r], a[m])) m = r; if (m === i) break;[a[i], a[m]] = [a[m], a[i]]; i = m } }
    return top
  }
}

function route(seeds, t, useH) {
  if (!N[t]) return null;
  const T = N[t], hc = new Map(), h = v => { if (!useH) return 0; let x = hc.get(v); if (x === undefined) { x = haversine(N[v], T); hc.set(v, x) } return x };
  const g = new Map(), prev = new Map(), closed = new Set(), order = [], heap = new MinHeap();
  for (const [id, g0] of seeds) if (N[id] && g0 < (g.get(id) ?? Infinity)) { g.set(id, g0); heap.push([g0 + h(id), g0, id]) }
  while (heap.size) {
    const [, gu, u] = heap.pop();
    if (closed.has(u) || gu > g.get(u)) continue;   // stale heap entry
    closed.add(u); order.push(u);
    if (u === t) break;
    for (const [v, w] of adj[u]) {
      if (closed.has(v)) continue;
      const nd = gu + w;
      if (nd < (g.get(v) ?? Infinity)) { g.set(v, nd); prev.set(v, u); heap.push([nd + h(v), nd, v]) }
    }
  }
  if (!closed.has(t)) return null;
  const path = []; for (let c = t; c !== undefined; c = prev.get(c)) path.unshift(c);
  return { path, m: g.get(t), explored: order, visited: order.length }
}
const search = (s, t, useH) => route([[s, 0]], t, useH);

/*  Snap a GPS point onto the nearest path segment  */
const OFF_PATH_M = 400;      // farther than this from every path = outside the campus, too far to route
const WALK_COST = 1.25;      // crossing open ground costs a little more than following a path, so real paths win ties
const REACH_EXTRA_M = 40;    // also consider paths up to this much farther than the nearest one
const edgeKey = (a, b) => a < b ? a + "|" + b : b + "|" + a;
function proj(ll, A, B, c) {                                  // closest point to ll on the segment A-B
  const bx = (B[1] - A[1]) * c, by = B[0] - A[0], px = (ll[1] - A[1]) * c, py = ll[0] - A[0];
  const L = bx * bx + by * by; let t = L ? (px * bx + py * by) / L : 0; t = Math.max(0, Math.min(1, t));
  return { t, pt: [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t] }
}
function edgeHits(ll) {                                       // closest point on EVERY path segment
  const c = Math.cos(toRad(ll[0])), hits = [];
  for (const [a, b] of E) { const { t, pt } = proj(ll, N[a], N[b], c); hits.push({ a, b, t, pt, m: haversine(ll, pt) }) }
  return hits
}
function snapToGraph(ll) {
  let best = null;
  for (const h of edgeHits(ll)) if (!best || h.m < best.m) best = h;
  if (!best) return null;
  best.da = haversine(best.pt, N[best.a]); best.db = haversine(best.pt, N[best.b]);
  best.node = best.da <= best.db ? best.a : best.b;            // nearest vertex, used for the dropdown
  best.seeds = [[best.a, best.da], [best.b, best.db]];
  best.off = best.m > OFF_PATH_M;
  return best
}
const distToLine = (ll, pts) => { const c = Math.cos(toRad(ll[0])); let m = Infinity; for (let i = 1; i < pts.length; i++)m = Math.min(m, haversine(ll, proj(ll, pts[i - 1], pts[i], c).pt)); return m };
const lineLen = pts => pts.reduce((s, p, i) => i ? s + haversine(pts[i - 1], p) : 0, 0);
/* Freewalk Start whenever the user is off-tracked or in an open area */
function reach(ll) {
  const hits = edgeHits(ll); if (!hits.length) return null;
  const near = Math.min(...hits.map(h => h.m));
  if (near > OFF_PATH_M) return { far: true, m: near };
  const seeds = new Map(), meta = new Map();
  for (const h of hits) if (h.m <= near + REACH_EXTRA_M) {
    const open = h.m > 2 ? h.m * WALK_COST : h.m;
    for (const id of [h.a, h.b]) { const cost = open + haversine(h.pt, N[id]); if (cost < (seeds.get(id) ?? Infinity)) { seeds.set(id, cost); meta.set(id, h) } }
  }
  return { seeds: [...seeds], meta, m: near }
}
function routeFromPoint(ll, dest, useH) {                     // -> { r } on success (r.start = where you join the path, r.entryM = open-ground steps, r.len = real metres) or { err }
  const R = reach(ll);
  if (!R) return { err: "none" };
  if (R.far) return { err: "far", m: R.m };
  const r = route(R.seeds, dest, useH);
  if (!r) return { err: "none" };
  const x = R.meta.get(r.path[0]);
  r.start = x.pt; r.entryM = x.m; r.len = x.m + lineLen(routeLine(r));
  return { r }
}
const routeLine = r => (r.start ? [r.start] : []).concat(r.path.map(id => N[id]));
/* Where the blue dot is drawn, if the path lies inside the GPS uncertainty circle, the dot rides on the path or
  it stays exactly where the GPS says. */

const SNAP_MAX_M = 15, SNAP_MIN_M = 5;
function dotPos() {
  if (!state.gpsLL) return state.gps && N[state.gps] ? N[state.gps] : null;
  const s = snapToGraph(state.gpsLL);
  return s && s.m <= Math.min(SNAP_MAX_M, Math.max(SNAP_MIN_M, state.gpsAcc || 0)) ? s.pt : state.gpsLL
}
const routeFromGps = () => !!(state.gpsLL && state.from === state.gps);

/*  Map + routing UI  */
const MAPNOTE = () => state.mapError ? `<p class="err">${esc(state.mapError)}</p>` : [CAMPUS && CAMPUS.estimated ? '<p class="note">OpenStreetMap has no walkways mapped inside this campus yet, so routes use straight-line links between places.</p>' : "", !state.lfOk ? '<p class="note">Couldn’t load the street map (check your internet), so the schematic map is shown.</p>' : ""].join("");
const lbl = id => placeName(id) || (id === state.gps ? "Your location" : null);
function drawSvg(el, r) {
  /* Drawn straight from lat/lng */
  const all = Object.values(N), kx = Math.cos(toRad(all.reduce((s, p) => s + p[0], 0) / all.length)), S = 1e5;
  const minLng = Math.min(...all.map(p => p[1])), maxLat = Math.max(...all.map(p => p[0]));
  const P = ll => [(ll[1] - minLng) * kx * S, (maxLat - ll[0]) * S], pad = 20;
  const pp = {}; for (const k in N) pp[k] = P(N[k]);
  const xs = Object.values(pp).map(p => p[0]), ys = Object.values(pp).map(p => p[1]);
  const x0 = Math.min(...xs) - pad, y0 = Math.min(...ys) - pad, w = Math.max(...xs) - x0 + pad, h = Math.max(...ys) - y0 + pad, u = Math.max(w, h) / 100;
  const dp = dotPos(), line = r ? (routeFromGps() && dp ? [dp] : []).concat(routeLine(r)).map(P) : [], ex = r ? r.explored : [], gp = dp ? P(dp) : null;
  el.innerHTML = `<svg class="map" viewBox="${x0} ${y0} ${w} ${h}" role="img" aria-label="BCIHS campus map"><g stroke="var(--tint2)" stroke-width="${u * 1.6}" stroke-linecap="round">${E.map(([a, b]) => `<line ${walkKeys().has(edgeKey(a, b)) ? 'stroke="#1a9a4a" ' : ""}x1="${pp[a][0]}" y1="${pp[a][1]}" x2="${pp[b][0]}" y2="${pp[b][1]}"/>`).join("")}</g>
 ${ex.map(k => `<circle cx="${pp[k][0]}" cy="${pp[k][1]}" r="${u * .9}" fill="var(--tint2)" stroke="var(--red)" stroke-width="${u * .25}"/>`).join("")}
 ${line.length ? `<polyline class="route-line" fill="none" stroke="#2f80ff" stroke-width="${u * .9}" data-s="stroke-dasharray:${u * 2.4} ${u * 1.8}" stroke-linecap="round" stroke-linejoin="round" points="${line.map(p => p.join(",")).join(" ")}"/>` : ""}
 ${PLACES.map(p => { const on = r && (r.path[0] === p.node || r.path[r.path.length - 1] === p.node); return `<g><circle cx="${pp[p.node][0]}" cy="${pp[p.node][1]}" r="${on ? u * 1.6 : u * 1.1}" fill="${on ? "var(--red)" : "var(--card)"}" stroke="var(--red)" stroke-width="${u * .4}"/><text x="${pp[p.node][0]}" y="${pp[p.node][1] + u * 3.6}" text-anchor="middle" font-size="${u * 2.2}" fill="var(--ink)">${esc(p.name)}</text></g>` }).join("")}
 ${gp ? `<circle cx="${gp[0]}" cy="${gp[1]}" r="${u * 1.6}" fill="#2a7bd8" stroke="#fff" stroke-width="${u * .4}"><title>Your GPS position</title></circle>` : ""}</svg>`
}
function showRoute(from, to, msg, mapEl) {
  if (!CAMPUS) { msg.textContent = state.mapError || "The campus map isn’t loaded."; return }
  if (!from || !N[from]) { msg.textContent = "Pick where you are first."; return }
  if (!to || !N[to]) { msg.textContent = "Pick a destination from the list."; return }
  const fromGps = from === state.gps && state.gpsLL;           // start from the exact GPS point when we have one (free-walk onto the paths)
  if (from === to && !fromGps) { msg.textContent = "You’re already there."; drawMap(mapEl, null); return }
  const REPS = 25, go = h => fromGps ? routeFromPoint(state.gpsLL, to, h) : { r: route([[from, 0]], to, h) };
  const run = h => { let r = null; const t = performance.now(); for (let i = 0; i < REPS; i++)r = go(h).r; if (r) r.ms = (performance.now() - t) / REPS; return r };
  const A = run(true), D = run(false), main = state.algo === "dijkstra" ? D : A;
  if (!A) { const e = fromGps ? go(true) : {}; msg.textContent = e.err === "far" ? `You’re about ${Math.round(e.m)} m from the campus paths, too far to route.` : "No walkable route between those two points on the campus map."; drawMap(mapEl, null); return }
  state.route = main; drawMap(mapEl, main);
  const rows = state.algo === "both" ? [["A*", A], ["Dijkstra", D]] : [[state.algo === "dijkstra" ? "Dijkstra" : "A*", main]];
  const via = main.path.map(lbl).filter((x, i, a) => x && x !== a[i - 1]), len = main.len ?? main.m;
  const destName = lbl(to) || "Destination", fromName = lbl(from) || "Your location";
  msg.innerHTML = `<div class="sumhead"><span class="pb">${ic("pin")}</span><div><small>This is the location</small><b>${esc(destName)}</b></div></div>
<div class="sumstats"><div><small>Distance</small><b>${len.toFixed(0)} m</b></div><div><small>Walk time</small><b>${Math.max(1, Math.round(len / 80))} min</b></div><div><small>Stops</small><b>${via.length}</b></div></div>
<small class="note">Route from <b>${esc(fromName)}</b></small>
<ol class="tl">${via.map((v, i) => `<li>${esc(v)}${i === 0 ? "<small>Start</small>" : i === via.length - 1 ? "<small>You arrive here</small>" : ""}</li>`).join("")}</ol>
<table class="algt"><tr><th>Algorithm</th><th>Distance</th><th>Explored</th><th>Time</th></tr>${rows.map(([n, r]) => `<tr><td>${n}</td><td>${(r.len ?? r.m).toFixed(1)} m</td><td>${r.visited}/${Object.keys(N).length}</td><td>${r.ms.toFixed(2)} ms</td></tr>`).join("")}</table>`;
  api("/api/routes", { method: "POST", body: { src: lbl(from) || from, dst: lbl(to) || to, algo: state.algo, meters: Math.round(main.m) } }).catch(() => { })
}

/*  Map layer: Leaflet (OpenStreetMap + satellite)  */
const BCIHS = { lat: 13.7553417, lng: 121.0545275, zoom: 19 };
const LEAFLET = "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/";
let LM = null;
async function loadLeaflet() {
  if (window.L) return true;
  const V = "vendor/leaflet/";
  loadCss(await libUrls([V + "leaflet.css"], [LEAFLET + "leaflet.css"]));
  return Promise.race([libUrls([V + "leaflet.js"], [LEAFLET + "leaflet.js"]).then(loadScript).then(() => !!window.L), new Promise(res => setTimeout(() => res(!!window.L), 12000))])
}
async function loadMapCfg() {
  if (state.lfOk === undefined) state.lfOk = await loadLeaflet();
  return true
}
function drawMap(el, r) {
  if (!CAMPUS) { el.innerHTML = ""; return }
  if (state.lfOk && window.L) drawLeaflet(el, r); else drawSvg(el, r)
}
function baseLayers(map, div) {
  const osm = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 21, maxNativeZoom: 19, attribution: "&copy; OpenStreetMap contributors · BCIHS" });
  const sat = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", { maxZoom: 21, maxNativeZoom: 19, attribution: "&copy; Esri" });
  osm.addTo(map);
  L.control.layers({ "Campus Street (OSM)": osm, "Aerial / Satellite": sat }, null, { collapsed: true }).addTo(map);
  map.on("baselayerchange", e => div.classList.toggle("aerial", e.name === "Aerial / Satellite"))
}
function drawLeaflet(el, r) {
  if (!LM || LM.el !== el || !el.firstChild) {
    if (LM) LM.map.remove();
    el.innerHTML = `<div class="mapwrap"><div class="gmap lmap"></div></div>`;
    const div = el.querySelector(".lmap");
    const map = L.map(div, { center: [BCIHS.lat, BCIHS.lng], zoom: BCIHS.zoom, maxZoom: 21 });
    baseLayers(map, div);
    L.control.scale({ imperial: false }).addTo(map);
    L.marker([BCIHS.lat, BCIHS.lng]).bindPopup(`<b>Batangas City Integrated High School (BCIHS)</b><br>${fmt10(BCIHS.lat)}°N, ${fmt10(BCIHS.lng)}°E`).addTo(map);
    const WK = walkKeys(), roads = E.filter(([a, c]) => !WK.has(edgeKey(a, c))), walks = E.filter(([a, c]) => WK.has(edgeKey(a, c)));
    if (roads.length) L.polyline(roads.map(([a, c]) => [N[a], N[c]]), { color: "#c5222a", weight: 3, opacity: .35, interactive: false }).addTo(map);
    if (walks.length) L.polyline(walks.map(([a, c]) => [N[a], N[c]]), { color: "#1a9a4a", weight: 4, opacity: .8, dashArray: "2 7", interactive: false }).addTo(map);   // admin-drawn walkways (green)
    PLACES.forEach(p => L.circleMarker(N[p.node], { radius: 7, color: "#c5222a", weight: 3, fillColor: "#fff", fillOpacity: 1 })
      .bindTooltip(esc(p.name), { permanent: true, direction: "top", offset: [0, -6], className: "plabel" }).addTo(map)
      .on("click", e => { if (state.role === "admin" && !state.draw) { L.DomEvent.stopPropagation(e); renamePlace(p) } }));
    map.setView([BCIHS.lat, BCIHS.lng], BCIHS.zoom);
    LM = {
      el, map, cur: null, raf: 0, route: L.polyline([], { color: "#2f80ff", weight: 6, className: "route-line" }).addTo(map),
      dest: L.marker([0, 0], { icon: L.divIcon({ className: "destpin", html: "<i></i>", iconSize: [30, 30], iconAnchor: [15, 15] }), interactive: false, keyboard: false, zIndexOffset: 900 }).bindTooltip("", { permanent: true, direction: "top", offset: [0, -14], className: "plabel dest" }),
      link: L.polyline([], { color: "#2a7bd8", weight: 4, dashArray: "2 8", interactive: false }).addTo(map),   // open-ground steps from you onto the nearest path
      draft: L.layerGroup().addTo(map),
      acc: L.circle([0, 0], { radius: 1, color: "#2a7bd8", weight: 1, fillColor: "#2a7bd8", fillOpacity: .15, interactive: false }),
      dot: L.marker([0, 0], { icon: L.divIcon({ className: "gpsdot", html: "<i></i>", iconSize: [24, 24], iconAnchor: [12, 12] }), interactive: false, keyboard: false, zIndexOffset: 1000 })
    }
    map.on("click", e => { if (state.draw) { state.draw.pts.push([round10(e.latlng.lat), round10(e.latlng.lng)]); drawDraft() } });
    drawDraft()
  }
  const rest = r ? routeLine(r) : [];
  if (r && rest.length) { LM.dest.setLatLng(rest[rest.length - 1]).addTo(LM.map); LM.dest.setTooltipContent(esc(placeName(r.path[r.path.length - 1]) || "Destination")) } else LM.dest.remove();
  if (r && r !== LM.lastR && !state.tracking) { LM.lastR = r; setTimeout(animateRoute, 0) } else if (!r) LM.lastR = null;
  const to = dotPos();
  if (to) {
    LM.dot.addTo(LM.map);
    if (state.gpsLL && state.gpsAcc) { LM.acc.setRadius(state.gpsAcc); LM.acc.addTo(LM.map) } else LM.acc.remove();
    glideDot(to, rest, routeFromGps(), r && r.entryM > 3 ? r.start : null);
    if ((state.tracking || state.locating) && !LM.map.getBounds().pad(-.3).contains(to)) LM.map.panTo(to, { animate: true, duration: DOT_MS / 1000, easeLinearity: 1 })
    else if (!state.tracking && !state.locating && r) LM.map.fitBounds(LM.route.getBounds(), { maxZoom: 20, padding: [40, 40] })
  } else {
    cancelAnimationFrame(LM.raf); LM.cur = null; LM.dot.remove(); LM.acc.remove(); LM.link.setLatLngs([]); LM.route.setLatLngs(rest);
    if (r) LM.map.fitBounds(LM.route.getBounds(), { maxZoom: 20, padding: [40, 40] })
  }
}
/* Blue route: draws itself from start to destination, then keeps flowing */
function animateRoute() {
  const p = LM && LM.route && LM.route._path; if (!p || DOT_MS === 0) return;
  p.setAttribute("pathLength", "1"); p.classList.add("draw");
  p.addEventListener("animationend", () => { p.removeAttribute("pathLength"); p.classList.remove("draw") }, { once: true })
}
/* Where the Blue Dot erases the path behind it */
const DOT_MS = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 700;
function glideDot(to, rest, follow, link) {
  const M = LM; cancelAnimationFrame(M.raf);
  const from = M.cur && haversine(M.cur, to) < 60 ? M.cur : to, t0 = performance.now();
  const step = now => {
    const k = DOT_MS ? Math.min(1, (now - t0) / DOT_MS) : 1, e = k * (2 - k);
    const pos = [from[0] + (to[0] - from[0]) * e, from[1] + (to[1] - from[1]) * e];
    M.cur = pos; M.dot.setLatLng(pos); M.acc.setLatLng(pos);
    M.route.setLatLngs(rest.length ? (follow && !link ? [pos].concat(rest) : rest) : []);
    M.link.setLatLngs(link ? [pos, link] : []);
    if (k < 1) M.raf = requestAnimationFrame(step)
  };
  step(performance.now()); if (DOT_MS) M.raf = requestAnimationFrame(step)
}

/*  Device GPS and precise live tracking  */
const MAX_ACC_M = 40;       
const ARRIVE_M = 8;        
const LOCATE_MS = 15000;    
const LOCATE_GOOD_M = 6;    
class GpsFilter {           
  constructor() { this.reset() }
  reset() { this.lat = null; this.lng = null; this.v = 0; this.t = 0; this.bad = 0 }
  update(lat, lng, acc, t, speed) {
    acc = Math.max(acc, 3);
    if (this.lat === null) { Object.assign(this, { lat, lng, v: acc * acc, t, bad: 0 }); return this.out() }
    if (t < this.t) return null;                              // out-of-order fix
    const dt = Math.max(0, Math.min(10, (t - this.t) / 1000)); this.t = t;
    const sp = Number.isFinite(speed) ? Math.max(0.3, speed) : 1.4;   // reported speed (m/s); assume a walk if unknown
    this.v += (sp * dt) ** 2 * .5 + dt * .5;                  // uncertainty grows with how far you could have walked a standing still person stays steady
    const jump = haversine([this.lat, this.lng], [lat, lng]);
    if (jump > Math.max(30, 4 * Math.sqrt(this.v + acc * acc))) {  
      if (++this.bad < 3) return null;
      Object.assign(this, { lat, lng, v: acc * acc, bad: 0 }); return this.out()
    }
    this.bad = 0;
    const K = this.v / (this.v + acc * acc);
    this.lat += K * (lat - this.lat); this.lng += K * (lng - this.lng); this.v *= 1 - K;
    return this.out()
  }
  out() { return { lat: this.lat, lng: this.lng, acc: Math.sqrt(this.v) } }
}
const GF = new GpsFilter();
const geoErr = m => e => { m.textContent = e.code === 1 ? "Location is blocked. Allow it for this site (phones need HTTPS; computers can use localhost)." : "Couldn’t get your location." };
const viaText = r => r.path.map(lbl).filter((x, i, a) => x && x !== a[i - 1]).map(esc).join(" → ");
const coordText = (ll, acc) => `${fmt10(ll[0])}°N, ${fmt10(ll[1])}°E${acc ? " (±" + acc.toFixed(1) + " m)" : ""}`;

/* Keeps the phone screen awake while tracking (for phone support) */
async function keepAwake(on) {
  try {
    if (on && navigator.wakeLock && !state.wl) { state.wl = await navigator.wakeLock.request("screen"); state.wl.addEventListener("release", () => { state.wl = null }) }
    else if (!on && state.wl) { await state.wl.release(); state.wl = null }
  } catch (e) { }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && (state.tracking || state.locating)) keepAwake(true) });

/* Use my GPS Improvement*/
function locate() {
  const m = $("#msg");
  if (!navigator.geolocation) { m.textContent = "This browser has no GPS support."; return }
  if (!CAMPUS) { m.textContent = "The campus map isn’t loaded."; return }
  if (state.tracking) { m.textContent = "Live tracking is already using your GPS. Stop it first to take a single reading."; return }
  if (state.locating) return;
  const F = new GpsFilter(); let id = null, timer = null, n = 0, last = null;
  state.locating = true; keepAwake(true);
  const btn = $("#loc"); if (btn) btn.disabled = true;
  m.textContent = "Locating… hold still for a few seconds.";
  const finish = err => {
    navigator.geolocation.clearWatch(id); clearTimeout(timer); state.locating = false; keepAwake(false);
    const b = $("#loc"); if (b) b.disabled = false;
    const mm = $("#msg");
    if (!last) { if (mm) { if (err) geoErr(mm)(err); else mm.textContent = "Couldn’t get a GPS fix. Try again outdoors, or pick your location from the list." } return }
    const ll = [round10(last.lat), round10(last.lng)], s = snapToGraph(ll);
    state.gpsLL = ll; state.gpsAcc = last.acc;
    if (!s || s.off) {                                       // show the real position anyway so you can see where the GPS thinks you are
      state.gps = null; drawMap($("#map"), state.route);
      if (LM && LM.map) LM.map.setView(ll, Math.max(LM.map.getZoom(), 19));
      if (mm) mm.innerHTML = `You appear to be about ${Math.round(s ? s.m : 0)} m from the nearest mapped campus path. Pick your location from the list instead.<br>📍 ${coordText(ll, last.acc)}`;
      return
    }
    Object.assign(state, { gps: s.node, from: s.node, route: null }); saveUi(); render();
    if (LM && LM.map) LM.map.setView(dotPos() || ll, Math.max(LM.map.getZoom(), 19));
    const m2 = $("#msg"); if (m2) m2.textContent = "📍 " + coordText(ll, last.acc) + " · " + n + " readings combined"
  };
  id = navigator.geolocation.watchPosition(p => {
    const acc = p.coords.accuracy;
    if (!(acc <= 150)) { const mm = $("#msg"); if (mm) mm.textContent = "Waiting for a GPS signal (±" + Math.round(acc) + " m)…"; return }
    const f = F.update(p.coords.latitude, p.coords.longitude, acc, p.timestamp || Date.now(), p.coords.speed);
    if (!f) return;
    n++; last = f;
    state.gpsLL = [round10(f.lat), round10(f.lng)]; state.gpsAcc = f.acc;   // draw the dot while it is still refining
    drawMap($("#map"), state.route);
    const mm = $("#msg"); if (mm) mm.textContent = "Refining your position… ±" + f.acc.toFixed(1) + " m";
    if (f.acc <= LOCATE_GOOD_M && n >= 3) finish()
  }, e => { if (e.code === 1 || !last) finish(e) }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  timer = setTimeout(() => finish(), LOCATE_MS)
}
function stopTrack() {
  if (state.watch != null && navigator.geolocation) navigator.geolocation.clearWatch(state.watch);
  state.watch = null; state.tracking = false; state.lastF = null; state.reroutedAt = 0; GF.reset(); keepAwake(false);
  const b = $("#trk"); if (b) b.textContent = "▶ Live tracking (A*)"
}
function toggleTrack() {
  if (state.tracking) { stopTrack(); return }
  const m = $("#msg");
  if (!navigator.geolocation) { m.textContent = "This browser has no GPS support."; return }
  if (!CAMPUS) { m.textContent = "The campus map isn’t loaded."; return }
  if (state.locating) { m.textContent = "Still getting your GPS position. Try again in a moment."; return }
  if (!state.dest) { m.textContent = "Choose a destination first."; return }
  GF.reset(); state.route = null; state.tracking = true; keepAwake(true); $("#trk").textContent = "■ Stop live tracking"; m.textContent = "Locating…";
  api("/api/routes", { method: "POST", body: { src: "live GPS", dst: placeName(state.dest) || state.dest, algo: "astar-live", meters: 0 } }).catch(() => { });
  state.watch = navigator.geolocation.watchPosition(onFix, e => { geoErr(m)(e); if (e.code === 1) stopTrack() }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 })
}
const OFFROUTE_M = 12;      // farther than this from the previous route = you left it, so the path is recalculated and you are told
function onFix(p) {
  const m = $("#msg"); if (!m || !CAMPUS) { stopTrack(); return }
  const acc = p.coords.accuracy;
  if (!(acc <= MAX_ACC_M)) { m.textContent = "Waiting for a better GPS signal (±" + Math.round(acc) + " m)…"; return }
  const f = GF.update(p.coords.latitude, p.coords.longitude, acc, p.timestamp || Date.now(), p.coords.speed);
  if (!f) return;                                            // outlier fix, wait for the next one
  state.lastF = f; updateTrack(f)
}
/* Runs on EVERY accepted GPS fix (and when the destination changes): the shortest path is recalculated from where you really are now,
   so going off-track, taking a shortcut or walking the other way just gives a new route straight away. */
function updateTrack(f) {
  const m = $("#msg"); if (!m || !CAMPUS) { stopTrack(); return }
  const ll = [round10(f.lat), round10(f.lng)], s = snapToGraph(ll);
  state.gpsLL = ll; state.gpsAcc = f.acc;
  if (!s || s.off) { state.gps = null; state.route = null; m.innerHTML = `You’re about ${Math.round(s ? s.m : 0)} m from the campus paths, too far to route. Still tracking…<br>📍 ${coordText(ll, f.acc)}`; drawMap($("#map"), null); return }
  state.gps = s.node; state.from = s.node;
  if (!state.dest || !N[state.dest]) { m.textContent = "Choose a destination first."; drawMap($("#map"), null); return }
  const prev = state.route ? routeLine(state.route) : null;
  if (prev && prev.length > 1 && distToLine(ll, prev) > Math.max(OFFROUTE_M, f.acc)) state.reroutedAt = Date.now();
  const r = routeFromPoint(ll, state.dest, true).r;           // free-walk start + A*, every time
  state.route = r;
  if (!r) { m.textContent = "No walkable route from here."; drawMap($("#map"), null); return }
  const left = r.len;                                        // real metres: open-ground steps + path distance
  if (haversine(ll, N[state.dest]) <= ARRIVE_M || left <= ARRIVE_M) { m.innerHTML = "✅ You’ve arrived at <b>" + esc(placeName(state.dest) || "your destination") + "</b>.<br>📍 " + coordText(ll, f.acc); drawMap($("#map"), null); stopTrack(); return }
  const note = Date.now() - (state.reroutedAt || 0) < 6000 ? "↪ You left the route, so the shortest path was recalculated.<br>" : "";
  const open = r.entryM > 3 ? `<br><small>Cross open ground for about ${Math.round(r.entryM)} m to reach the nearest path.</small>` : "";
  m.innerHTML = `${note}<b>${viaText(r)}</b><br>📍 Live: about ${left.toFixed(1)} m left, ${Math.max(1, Math.round(left / 80))} min walk. A* explored ${r.visited} of ${Object.keys(N).length} points.${open}<br><small>${coordText(ll, f.acc)}</small>`;
  drawMap($("#map"), r)
}

/* ---------- Admin walkway editor: trace real footpaths on the map so routes can use them, not just roads ---------- */
const WALK_SNAP_NODE_M = 8, WALK_SNAP_EDGE_M = 6;
const walkKeys = () => new Set(((CAMPUS && CAMPUS.walkways) || []).flatMap(w => w.edges.map(([a, b]) => edgeKey(a, b))));
function drawDraft() {
  if (!LM) return; LM.draft.clearLayers();
  LM.map.getContainer().style.cursor = state.draw ? "crosshair" : "";
  const pts = state.draw ? state.draw.pts : []; if (!pts.length) return;
  L.polyline(pts, { color: "#1a9a4a", weight: 5, dashArray: "4 8", interactive: false }).addTo(LM.draft);
  pts.forEach(p => L.circleMarker(p, { radius: 5, color: "#fff", weight: 2, fillColor: "#1a9a4a", fillOpacity: 1, interactive: false }).addTo(LM.draft))
}
const saveCampus = () => api("/api/campus", { method: "POST", body: { campus: CAMPUS } });
async function saveWalkway() {
  const m = $("#msg"), d = state.draw;
  if (!d || d.pts.length < 2) { m.textContent = "Tap at least two points on the map to trace a walkway."; return }
  const w = { id: "w" + Date.now().toString(36), nodes: {}, edges: [], restore: [] }, ids = [];
  d.pts.forEach((ll, i) => {
    let near = null, nd = WALK_SNAP_NODE_M;
    for (const k in N) { const x = haversine(ll, N[k]); if (x < nd) { nd = x; near = k } }
    if (near) { ids.push(near); return }                     // joins an existing point
    const hit = edgeHits(ll).reduce((b, h) => !b || h.m < b.m ? h : b, null), id = w.id + "_" + i;
    if (hit && hit.m <= WALK_SNAP_EDGE_M) {                  // joins the middle of an existing path: split that path in two
      const pt = [round10(hit.pt[0]), round10(hit.pt[1])];
      w.nodes[id] = pt; CAMPUS.nodes[id] = pt;
      CAMPUS.edges = CAMPUS.edges.filter(([a, b]) => edgeKey(a, b) !== edgeKey(hit.a, hit.b));
      w.restore.push([hit.a, hit.b]); w.edges.push([hit.a, id], [id, hit.b]); CAMPUS.edges.push([hit.a, id], [id, hit.b])
    } else { w.nodes[id] = ll; CAMPUS.nodes[id] = ll }
    ids.push(id); setCampus(CAMPUS)
  });
  for (let i = 1; i < ids.length; i++) if (ids[i] !== ids[i - 1]) { CAMPUS.edges.push([ids[i - 1], ids[i]]); w.edges.push([ids[i - 1], ids[i]]) }
  CAMPUS.walkways = (CAMPUS.walkways || []).concat([w]); setCampus(CAMPUS);
  try { await saveCampus() } catch (x) { m.textContent = "Couldn’t save the walkway: " + x.message; return }
  state.draw = null; LM = null; render(); okAlert("Walkway saved", "Routes can now use the new path.")
}
async function removeLastWalkway() {
  const m = $("#msg"), list = (CAMPUS && CAMPUS.walkways) || [];
  if (!list.length) { errAlert("Nothing to remove", "There are no drawn walkways."); return }
  if (!await askAlert("Remove the last walkway?", "Routes will stop using it.", "Yes, remove")) return;
  const w = list.pop(), gone = new Set(w.edges.map(([a, b]) => edgeKey(a, b)));
  CAMPUS.edges = CAMPUS.edges.filter(([a, b]) => !gone.has(edgeKey(a, b)) && !(a in w.nodes) && !(b in w.nodes));
  for (const k in w.nodes) delete CAMPUS.nodes[k];
  w.restore.forEach(([a, b]) => { if (CAMPUS.nodes[a] && CAMPUS.nodes[b]) CAMPUS.edges.push([a, b]) });   // put split paths back together
  setCampus(CAMPUS);
  try { await saveCampus() } catch (x) { m.textContent = "Couldn’t save: " + x.message; return }
  LM = null; render(); okAlert("Walkway removed")
}

/* Admin: rename a place on the map (click its dot, or use the "Rename place" button) */
function renamePlace(first) {
  if (!PLACES.length) return;
  const p0 = first || PLACES[0];
  modal({
    title: "Rename a place", icon: "edit", submit: "Save name",
    body: `${field("Place", `<select id="rp">${PLACES.map((p, i) => `<option value="${i}" ${p === p0 ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select>`)}${field("New name *", `<input id="rn" maxlength="60" autocomplete="off" value="${esc(p0.name)}">`)}<p class="note">Everyone sees the new name in the destination list, on the map and in route summaries.</p>`,
    onOpen: () => { $("#rp").onchange = () => { $("#rn").value = PLACES[+$("#rp").value].name; $("#rn").select() } },
    onSubmit: async (_, M) => {
      const p = PLACES[+$("#rp").value], name = $("#rn").value.trim().replace(/\s+/g, " ");
      if (!name) { M.setErr("Type the new name."); return false }
      if (name === p.name) return;
      const old = p.name, r = await api("/api/campus/places", { method: "PATCH", body: { node: p.node, name: old, new_name: name } });
      if (!p.orig) p.orig = old; p.name = r.name; LM = null; render(); okAlert("Place renamed", `“${old}” is now “${r.name}”.`)
    }
  })
}
