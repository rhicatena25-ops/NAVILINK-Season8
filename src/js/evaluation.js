"use strict";
/* System Evaluation (admin): measures the study's indicators on the live system and tests each null hypothesis.
   Nothing here changes stored data: the database tests run inside a transaction that is rolled back. */

/* ── statistics ── */
function lgamma(x) {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x, t = x + 5.5; t -= (x + .5) * Math.log(t); let s = 1.000000000190015; for (const k of c) s += k / ++y;
  return -t + Math.log(2.5066282746310005 * s / x)
}
const logChoose = (n, k) => lgamma(n + 1) - lgamma(k + 1) - lgamma(n - k + 1);
const logAdd = (a, b) => a === -Infinity ? b : b === -Infinity ? a : Math.max(a, b) + Math.log1p(Math.exp(-Math.abs(a - b)));
/* exact binomial tails, computed in logs so tiny probabilities do not underflow; returns the natural log of the probability */
function logBinomLower(k, n, p) { let s = -Infinity; for (let i = 0; i <= k; i++) s = logAdd(s, logChoose(n, i) + i * Math.log(p) + (n - i) * Math.log(1 - p)); return s }
function logBinomUpper(k, n, p) { let s = -Infinity; for (let i = k; i <= n; i++) s = logAdd(s, logChoose(n, i) + i * Math.log(p) + (n - i) * Math.log(1 - p)); return s }
function betacf(a, b, x) {
  const T = 1e-30; let c = 1, d = 1 - (a + b) * x / (a + 1); if (Math.abs(d) < T) d = T; d = 1 / d; let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m; let aa = m * (b - m) * x / ((a + m2 - 1) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < T) d = T; c = 1 + aa / c; if (Math.abs(c) < T) c = T; d = 1 / d; h *= d * c;
    aa = -(a + m) * (a + b + m) * x / ((a + m2) * (a + m2 + 1));
    d = 1 + aa * d; if (Math.abs(d) < T) d = T; c = 1 + aa / c; if (Math.abs(c) < T) c = T; d = 1 / d; const del = d * c; h *= del;
    if (Math.abs(del - 1) < 3e-12) break
  }
  return h
}
function ibeta(x, a, b) {
  if (x <= 0) return 0; if (x >= 1) return 1;
  const bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? bt * betacf(a, b, x) / a : 1 - bt * betacf(b, a, 1 - x) / b
}
const tCdf = (t, df) => { const p = .5 * ibeta(df / (df + t * t), df / 2, .5); return t > 0 ? 1 - p : p };
const tQuantile95 = df => { let lo = 0, hi = 50; for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; tCdf(m, df) < .95 ? lo = m : hi = m } return (lo + hi) / 2 };
const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
const sd = a => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)) };
const fmtP = lp => { const p = Math.exp(lp); return p < 1e-4 ? (lp < -2.302585 * 300 ? "< 1e-300" : "< 0.0001") : p.toFixed(4) };
const pc = x => (100 * x).toFixed(x >= .9999 || x === 0 ? 2 : 3) + "%";
const verdict = (reject, text) => `<div class="verdict ${reject ? "ok" : "bad"}"><b>${reject ? "H₀ rejected" : "H₀ not rejected"}</b> ${esc(text)}</div>`;
const row = (a, b) => `<tr><td>${a}</td><td><b>${b}</b></td></tr>`;
const wait = () => new Promise(r => setTimeout(r, 0));
const RES = {}, SEC = { metrics: null, probes: null };
/* dropdown holding the raw data behind a result: head = column titles, rows = arrays of already-escaped cell html */
const rawBox = (title, head, rows) => `<details class="rawdata"><summary>${esc(title)}</summary><div class="tblwrap"><table class="algt"><tr>${head.map(h => `<th>${esc(h)}</th>`).join("")}</tr>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join("")}</tr>`).join("")}</table></div></details>`;
const mark = v => v ? "✓" : "✗";

/* ── H1: routing paths: 100 tests = 50 building → building + 50 gate → building ── */
function pathValid(path, s, t) {
  if (!path || !path.length || (s !== null && path[0] !== s) || path[path.length - 1] !== t) return false;
  for (let i = 1; i < path.length; i++) if (!(adj[path[i - 1]] || []).some(([v, w]) => v === path[i] && w > 0)) return false;
  return true
}
const isGate = p => /\bgate\b/i.test(p.orig || p.name);                       // judged by the original name, so renaming a gate does not change its type
function sample(list, n) { const a = list.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] } return a.slice(0, n) }
async function testRoutes(set) {
  const gates = PLACES.filter(isGate), buildings = PLACES.filter(p => !isGate(p));
  const pairs = (A, B) => { const out = []; for (const a of A) for (const b of B) if (a !== b && a.node !== b.node) out.push([a, b]); return out };
  const groups = [["Building → Building", sample(pairs(buildings, buildings), 50)], ["Gate → Building", sample(pairs(gates, buildings), 50)]];
  const t0 = performance.now(), all = [], per = [];
  for (const [label, list] of groups) {
    let bad = 0;
    for (const [a, b] of list) {
      const r = search(a.node, b.node, true), d = search(a.node, b.node, false), valid = pathValid(r && r.path, a.node, b.node);
      if (!valid) bad++;
      all.push({ category: label, from: a.name, to: b.name, valid, metres: r ? Math.round(r.m * 10) / 10 : null, dijkstraSameLength: !!(r && d && Math.abs(r.m - d.m) < 1e-6) })
    }
    per.push({ label, n: list.length, invalid: bad }); await wait()
  }
  const total = all.length, bad = all.filter(x => !x.valid).length, same = all.filter(x => x.dijkstraSameLength).length, lp = logBinomLower(bad, total, .05);
  RES.h1 = { total, invalid: bad, rate: total ? bad / total : 0, pValue: Math.exp(lp), categories: per, dijkstraSameLength: same, gates: gates.length, buildings: buildings.length, tests: all, ms: Math.round(performance.now() - t0) };
  const short = per.filter(c => c.n < 50).map(c => `${c.label}: only ${c.n} possible pairs`);
  set(`<table class="kv2">${per.map(c => row(c.label, `${c.n} tests · ${c.n - c.invalid} valid · ${c.invalid} invalid`)).join("")}${row("Total routes tested", total)}${row("Invalid / non-traversable", bad)}${row("Failure rate", pc(total ? bad / total : 0))}${row("A* and Dijkstra found the same length", `${same} of ${total}`)}${row("Exact binomial test, H₁: p < 0.05", "p = " + fmtP(lp))}</table>
${short.length ? `<p class="err">${esc(short.join("; "))} (the map has ${gates.length} gate(s) and ${buildings.length} other places).</p>` : ""}${bad ? `<p class="err">Invalid: ${esc(all.filter(x => !x.valid).slice(0, 5).map(x => x.from + " → " + x.to).join("; "))}</p>` : ""}
${verdict(Math.exp(lp) < .05, `Failure rate ${pc(total ? bad / total : 0)} over ${total} tests is significantly below the 5% threshold (α = 0.05).`)}
${rawBox(`Show the ${total} routes that were tested`, ["#", "Type", "From", "To", "Metres", "Valid"], all.map((x, i) => [i + 1, esc(x.category), esc(x.from), esc(x.to), x.metres ?? "—", mark(x.valid)]))}`)
}

/* ── H2: student information retrieval accuracy: one test per mock student account ── */
async function testRetrieval(set) {
  const r = await api("/api/evaluation/retrieval", { method: "POST", body: {} });
  const lp = logBinomUpper(r.passed, r.tests, .95), s = r.steps;
  RES.h2 = { tests: r.tests, passed: r.passed, accuracy: r.accuracy, pValue: Math.exp(lp), steps: s, failures: r.failures, rows: r.rows };
  set(`<table class="kv2">${row("Student mock accounts tested", "student001 to student100 (" + r.tests + ")")}${row("Correct in every step", `${r.passed} of ${r.tests}`)}${row("Retrieval accuracy", pc(r.accuracy))}${row("Record found by its ID", `${s.found} of ${r.tests}`)}${row("Identical to the account (ID, name, program)", `${s.identical} of ${r.tests}`)}${row("Record complete and valid", `${s.valid} of ${r.tests}`)}${row("Same data in the student list", `${s.listed} of ${r.tests}`)}${row("Write and read-back (rolled back)", `${s.write_read} of ${r.tests}`)}${row("Exact binomial test, H₁: p > 0.95", "p = " + fmtP(lp))}</table>
${(r.rows || []).some(x => x.id === null && !x.found) && r.steps.found < r.tests ? `<p class="err">${r.tests - r.steps.found} of the accounts student001 to student100 have no student record (missing or archived); they count as failed.</p>` : ""}${r.failures.length ? `<p class="err">Failed: ${esc(r.failures.join("; "))}</p>` : ""}${verdict(r.tests > 0 && Math.exp(lp) < .05, `Accuracy ${pc(r.accuracy)} over ${r.tests} tests is significantly above 95% (α = 0.05).`)}
${rawBox(`Show the ${r.tests} student accounts that were tested`, ["#", "Account", "Student ID", "Name", "Found", "Identical", "Valid", "Listed", "Write/read", "Result"], (r.rows || []).map((x, i) => [i + 1, esc(x.username), esc(x.id ?? "—"), esc(x.name), mark(x.found), mark(x.identical), mark(x.valid), mark(x.listed), mark(x.write_read), x.passed ? "Pass" : "<b>Fail</b>"]))}`)
}

/* ── H9–H11: response times, 100 measurements each (H₁: mean < 0.8 s) ── */
const N_TIMES = 100;
async function timeIt(n, fn) { const out = []; await fn(); for (let i = 0; i < n; i++) { const t = performance.now(); await fn(); out.push((performance.now() - t) / 1000) } return out }
function timeCard(xs, what = "measurement") {
  const n = xs.length, m = mean(xs), s = sd(xs) || 1e-9, t = (m - .8) / (s / Math.sqrt(n)), p = tCdf(t, n - 1), upper = m + tQuantile95(n - 1) * s / Math.sqrt(n);
  return { n, mean: m, sd: s, t, df: n - 1, pValue: p, upper95: upper, html: `<table class="kv2">${row("Measurements (n)", n)}${row("Mean response time", m.toFixed(4) + " s")}${row("Standard deviation", s.toFixed(4) + " s")}${row("Fastest / slowest", Math.min(...xs).toFixed(4) + " / " + Math.max(...xs).toFixed(4) + " s")}${row("95% upper bound of the mean", upper.toFixed(4) + " s")}${row("One-sample t-test vs 0.8 s", `t(${n - 1}) = ${t.toFixed(2)}, p ${p < 1e-4 ? "< 0.0001" : "= " + p.toFixed(4)}`)}</table>${verdict(p < .05, `Mean of ${m.toFixed(4)} s is significantly below 0.8 s, which is the "Good" level (α = 0.05).`)}${rawBox(`Show the ${n} ${what}s`, ["#", "Time (s)", "Under 0.8 s"], xs.map((x, i) => [i + 1, x.toFixed(4), mark(x < .8)]))}`, raw: xs }
}
const post = path => fetch(path, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: "{}" }).then(r => r.json());
async function testTimes(setL, setS, setU) {
  const login = await timeIt(N_TIMES, () => post("/api/evaluation/login-probe"));
  RES.h9 = timeCard(login, "log-in test"); setL(RES.h9.html);
  const get = await timeIt(N_TIMES, async () => { const r = await fetch("/api/students?quiet=1", { credentials: "same-origin", cache: "no-store" }); await r.json() });
  RES.h10 = timeCard(get, "retrieval test"); setS(RES.h10.html);
  const upd = await timeIt(N_TIMES, () => post("/api/evaluation/update-probe"));
  RES.h11 = timeCard(upd, "update test"); setU(RES.h11.html)
}

/* ── Security (ISO/IEC 25010): the server's own checks plus live probes from this browser ── */
async function liveProbes() {
  const out = { confidentiality: [], resistance: [], stats: {} }, mk = (name, ok, detail) => ({ name, ok, detail, kind: "measured" });
  const pages = ["/dashboard.html", "/users.html", "/students.html", "/logs.html", "/evaluation.html", "/profile.html"];
  const data = ["/api/students", "/api/users", "/api/activity", "/api/stats", "/api/schedule", "/api/audit/verify", "/api/evaluation/security"];
  const files = ["/Backend.py", "/config.py", "/db.py", "/schema.sql", "/.env", "/demo/accounts.demo.json", "/manage.py"];
  let refused = 0;
  for (const u of pages) { const r = await fetch(u, { credentials: "omit", redirect: "manual" }); if (r.type === "opaqueredirect" || [302, 401, 403].includes(r.status)) refused++ }
  for (const u of data) { const r = await fetch(u, { credentials: "omit" }); if (r.status === 401) refused++ }
  for (const u of files) { const r = await fetch(u, { credentials: "omit" }); if (r.status === 404) refused++ }
  const total = pages.length + data.length + files.length; out.stats.forcedRefused = refused; out.stats.forcedTotal = total;
  out.confidentiality.push(mk("Forced browsing without a login is refused", refused === total, `${refused} of ${total} restricted pages, data calls and private files were refused (redirect, 401 or 404).`));
  const need = ["content-security-policy", "x-content-type-options", "x-frame-options", "referrer-policy", "permissions-policy", "cross-origin-opener-policy", "cross-origin-resource-policy", "cross-origin-embedder-policy"].concat(location.protocol === "https:" ? ["strict-transport-security"] : []);
  const h = (await fetch("/api/health")).headers, have = need.filter(x => h.has(x)); out.stats.headersHave = have.length; out.stats.headersNeed = need.length;
  out.resistance.push(mk("Security headers are present on answers", have.length === need.length, `${have.length} of ${need.length} headers present` + (have.length < need.length ? ": missing " + need.filter(x => !have.includes(x)).join(", ") : ".")));
  let clean = 0, sent = 0;
  for (const u of ["/api/students", "/api/events", "/api/announcements", "/api/users"]) for (const b of ["{}", "[]", "null", '{"name":["x"],"program":{"a":1},"ts":[1],"text":["y"]}', "{broken json"]) {
    sent++; const r = await fetch(u, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: b }); if (r.status < 500) clean++
  }
  out.stats.hostileClean = clean; out.stats.hostileSent = sent;
  out.resistance.push(mk("Malformed requests do not cause server errors", clean === sent, `${clean} of ${sent} hostile or malformed requests were answered without an HTTP 500.`));
  return out
}
const checkHTML = c => `<li class="${c.ok ? "ok" : "bad"}"><span>${c.ok ? "✓" : "!"}</span><div><b>${esc(c.name)}</b> <em class="tag">${c.kind === "measured" ? "measured" : "built-in"}</em><small>${esc(c.detail)}</small></div></li>`;
function renderSecurity(groups, probes) {
  const all = groups.map(g => ({ ...g, checks: g.checks.concat(probes && probes[g.key] || []) })), ok = all.reduce((s, g) => s + g.checks.filter(c => c.ok).length, 0), n = all.reduce((s, g) => s + g.checks.length, 0);
  RES.security = all;
  $("#ev-sec").innerHTML = `<p class="note"><b>${ok} of ${n}</b> checks pass. Items marked <em class="tag">measured</em> were tested right now; <em class="tag">built-in</em> items are protections that exist in the code (they are exercised by tools/security_selftest.py).</p>` + all.map(g => `<section class="secgrp"><h3>${esc(g.title)} <span class="count">${g.checks.filter(c => c.ok).length}/${g.checks.length}</span></h3><p class="note">${esc(g.meaning)}</p><p class="scored">Scored with: ${esc(g.scored_with)}</p><ul class="checks">${g.checks.map(checkHTML).join("")}</ul></section>`).join("")
}
async function loadSecurity(withProbes) {
  const r = await api("/api/evaluation/security"); SEC.metrics = r.metrics;
  if (withProbes) SEC.probes = await liveProbes();
  RES.probes = SEC.probes; renderSecurity(r.groups, SEC.probes); renderGrades()
}


/* ── Grading: the study's 1–5 rubric per ISO category, and the weighted mean ── */
const LEVEL = { 5: "Very High Security", 4: "High Security", 3: "Moderate Security", 2: "Low Security", 1: "Very Low Security" };
const meanLevel = m => m >= 4.21 ? "Very High Security" : m >= 3.41 ? "High Security" : m >= 2.61 ? "Moderate Security" : m >= 1.81 ? "Low Security" : "Very Low Security";
const CATS = [["confidentiality", "Confidentiality"], ["integrity", "Integrity"], ["accountability", "Accountability"], ["authenticity", "Authenticity"], ["non-repudiation", "Non-repudiation"], ["resistance", "Resistance"]];
let EXT = { ssl: "", zapUnauth: 0, minorWarn: 0, leakage: false, integDone: false, iHigh: 0, iMed: 0, iLow: 0, authDone: false, authBypass: 0, cookieWarn: 0, sessWarn: 0, resDone: false, rHigh: 0, rMedCve: 0, rMedWarn: 0, rLow: 0, burst: "", crash: false, acctOverride: "", w: { confidentiality: 1, integrity: 1, accountability: 1, authenticity: 1, "non-repudiation": 1, resistance: 1 } };
try { EXT = { ...EXT, ...JSON.parse(localStorage.getItem("nav_eval_ext") || "{}") }; EXT.w = { ...{ confidentiality: 1, integrity: 1, accountability: 1, authenticity: 1, "non-repudiation": 1, resistance: 1 }, ...EXT.w } } catch (e) { }
const num = v => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : 0 };
function gradePct(p) { return p >= 100 ? 5 : p >= 95 ? 4 : p >= 85 ? 3 : p >= 70 ? 2 : 1 }
/* each function returns { g: 1-5 or null, why: text } following the rubric word for word */
function gradeAll() {
  const M = SEC.metrics || {}, P = (SEC.probes && SEC.probes.stats) || {}, out = {};
  const forcedFail = P.forcedTotal ? P.forcedTotal - P.forcedRefused : 0;
  // Confidentiality: SSL Labs grade + unauthorized-access alerts
  { const unauth = num(EXT.zapUnauth) + forcedFail; let g = null, why;
    if (M.https === false || EXT.ssl === "F") { g = 1; why = M.https === false ? "this site is on plain http" : "SSL Labs grade F" }
    else if (["D", "E"].includes(EXT.ssl) || EXT.leakage || unauth > 0) { g = 2; why = EXT.leakage || unauth > 0 ? `${unauth} unauthorized-access alert(s) / partial leakage` : `SSL Labs grade ${EXT.ssl}` }
    else if (EXT.ssl === "C" || num(EXT.minorWarn) > 0) { g = 3; why = EXT.ssl === "C" ? "SSL Labs grade C" : "minor cookie / header exposure warnings" }
    else if (["A-", "B"].includes(EXT.ssl)) { g = 4; why = `SSL Labs grade ${EXT.ssl}, 0 unauthorized-access alerts` }
    else if (["A", "A+"].includes(EXT.ssl)) { g = 5; why = `SSL Labs grade ${EXT.ssl}, 0 unauthorized-access alerts` }
    else why = "enter the SSL Labs grade";
    out.confidentiality = { g, why, measured: `https ${M.https ? "on" : "off"}; forced-browse failures ${forcedFail} of ${P.forcedTotal ?? "?"}` } }
  // Integrity: ZAP active scan + SAST (High / Medium / Low)
  { const h = num(EXT.iHigh), m = num(EXT.iMed), l = num(EXT.iLow); let g = null, why;
    if (!EXT.integDone) why = "enter the ZAP active-scan and Bandit / SonarQube results";
    else if (h > 0) { g = 1; why = `${h} High alert(s)` } else if (m >= 3) { g = 2; why = `${m} Medium alerts` } else if (m >= 1) { g = 3; why = `${m} Medium alert(s)` }
    else if (l === 0) { g = 5; why = "0 High, 0 Medium, 0 Low" } else if (l <= 2) { g = 4; why = `0 High / Medium, ${l} Low warning(s)` } else { g = 3; why = `${l} Low warnings (3 or more is not defined by the rubric; treated as Moderate)` }
    out.integrity = { g, why, measured: "parameterised SQL, validation and strict CSP (built-in)" } }
  // Accountability: % of tracked actions logged with user ID, timestamp and action
  { const p = EXT.acctOverride !== "" ? num(EXT.acctOverride) : M.complete_pct; let g = null, why;
    if (p === null || p === undefined) why = "no log entries yet";
    else { g = gradePct(p); why = `${p.toFixed(1)}% of ${EXT.acctOverride !== "" ? "tracked actions (from your self-test)" : `the last ${M.recent} log entries`} have complete user, timestamp and action` }
    out.accountability = { g, why, measured: M.complete_pct != null ? `${M.complete_pct.toFixed(1)}% of recent entries complete` : "—" } }
  // Authenticity: ZAP authentication & session scan
  { const bypass = num(EXT.authBypass) + forcedFail, cookie = num(EXT.cookieWarn) + (M.https === false ? 1 : 0), sess = num(EXT.sessWarn); let g = null, why;
    if (!EXT.authDone) why = "enter the ZAP authentication / session scan result";
    else if (bypass > 0) { g = 1; why = `${bypass} authentication bypass / unauthenticated access` } else if (sess > 0) { g = 3; why = `${sess} session-timeout / password-policy warning(s)` }
    else if (cookie === 1) { g = 4; why = "1 minor cookie-flag warning" + (M.https === false ? " (cookie is not Secure on http)" : "") } else if (cookie > 1) { g = 3; why = `${cookie} cookie-flag warnings` } else { g = 5; why = "0 authentication / session alerts, cookies secured" }
    out.authenticity = { g, why, measured: "HttpOnly + SameSite=Strict, 256-bit tokens, lockout, idle timeout (built-in)" } }
  // Non-repudiation: % of state changes bound to a verified session and unaltered log
  { let g = null, why;
    if (M.bound_pct == null) why = "no log entries yet";
    else if (!M.chain_ok) { g = 1; why = "the log hash chain is broken (entries were altered or removed)" }
    else { g = gradePct(M.bound_pct); why = `${M.bound_pct.toFixed(1)}% of ${M.tracked} logged actions bound to a login session; hash chain verified (${M.chain_verified} entries)` + (M.append_only ? "; database refuses edits" : "") }
    out["non-repudiation"] = { g, why, measured: `${M.bound ?? "?"} of ${M.tracked ?? "?"} bound; chain ${M.chain_ok ? "intact" : "broken"}` } }
  // Resistance: ZAP full scan + pip-audit / npm audit + k6 burst
  { const h = num(EXT.rHigh), mc = num(EXT.rMedCve), mw = num(EXT.rMedWarn), l = num(EXT.rLow);
    const burst = EXT.burst !== "" ? num(EXT.burst) : (P.hostileSent ? 100 * P.hostileClean / P.hostileSent : null); let g = null, why;
    if (!EXT.resDone) why = "enter the ZAP full-scan, pip-audit / npm audit and k6 results";
    else if (EXT.crash || h > 0) { g = 1; why = EXT.crash ? "server crashed during testing" : `${h} High / Critical alert(s) or CVE(s)` }
    else if (mc > 0 || (burst !== null && burst < 98)) { g = 2; why = mc > 0 ? `${mc} unpatched Medium CVE(s)` : `server errors under burst (${burst.toFixed(1)}% clean)` }
    else if (mw > 0) { g = 3; why = `${mw} minor Medium dependency / rate-limit warning(s)` }
    else if (burst === null) why = "enter the k6 burst result";
    else if (l === 0 && burst >= 100) { g = 5; why = "0 High / Medium, 0 Low, 100% clean under burst" } else if (l <= 2) { g = 4; why = `${l} Low alert(s), ${burst.toFixed(1)}% clean under burst` } else { g = 3; why = `${l} Low alerts (3 or more is not defined by the rubric; treated as Moderate)` }
    out.resistance = { g, why, measured: P.hostileSent ? `${P.hostileClean} of ${P.hostileSent} hostile requests handled without a 500` : "—" } }
  return out
}
const wmean = grades => { let sw = 0, s = 0; for (const [k] of CATS) { const g = grades[k] && grades[k].g, w = num(EXT.w[k]); if (g) { sw += w; s += w * g } } return sw ? s / sw : null };
const RUNS_KEY = "nav_eval_runs";
const loadRuns = () => { try { return JSON.parse(localStorage.getItem(RUNS_KEY) || "[]") } catch (e) { return [] } };
function renderRuns() {
  const runs = loadRuns(); if (!runs.length) { $("#gr-runs").innerHTML = '<p class="note">No saved runs yet. Press “Save this run” after every complete test round; with two or more runs the page tests each category mean against 3.40.</p>'; return }
  const col = k => runs.map(r => r.g[k]), body = runs.map(r => `<tr><td class="nw">${esc(fmtDateTime(r.at.replace("T", " ").slice(0, 19)))}</td>${CATS.map(([k]) => `<td>${r.g[k]}</td>`).join("")}<td><b>${r.mean.toFixed(2)}</b></td></tr>`).join("");
  const stats = CATS.map(([k]) => { const xs = col(k), n = xs.length, m = mean(xs), s = n > 1 ? sd(xs) : 0; const p = n < 2 ? null : s === 0 ? (m > 3.4 ? 0 : 1) : 1 - tCdf((m - 3.4) / (s / Math.sqrt(n)), n - 1); return { k, n, m, p } });
  const wm = runs.map(r => r.mean), wmM = mean(wm);
  $("#gr-runs").innerHTML = `<div class="tblwrap"><table class="algt"><tr><th>Run</th>${CATS.map(([, t]) => `<th>${esc(t)}</th>`).join("")}<th>Weighted mean</th></tr>${body}<tr><td><b>Mean of ${runs.length} run(s)</b></td>${stats.map(s => `<td><b>${s.m.toFixed(2)}</b></td>`).join("")}<td><b>${wmM.toFixed(2)}</b></td></tr>
<tr><td>One-sample t-test vs 3.40 (H₁: μ &gt; 3.40)</td>${stats.map(s => `<td>${s.p === null ? "needs 2+ runs" : s.p < .05 ? "H₀ rejected" : "not rejected"}${s.p === null ? "" : `<br><small>p ${s.p < 1e-4 ? "&lt; 0.0001" : "= " + s.p.toFixed(4)}</small>`}</td>`).join("")}<td></td></tr></table></div><button class="btn ghost sm" id="gr-clear" type="button">${ic("trash")} Clear saved runs</button>`;
  $("#gr-clear").onclick = async () => { if (await askAlert("Clear all saved runs?", "This only removes them from this browser.", "Yes, clear")) { localStorage.removeItem(RUNS_KEY); renderRuns() } }
}
function renderGradeOut() {
  const g = gradeAll(), m = wmean(g), graded = CATS.filter(([k]) => g[k].g).length; RES.grading = { grades: Object.fromEntries(CATS.map(([k]) => [k, g[k]])), weights: EXT.w, weightedMean: m };
  $("#gr-out").innerHTML = `<div class="tblwrap"><table class="algt gr"><tr><th>Category</th><th>Grade (1–5)</th><th>Level</th><th>Weight</th><th>Basis</th></tr>${CATS.map(([k, t]) => `<tr><td><b>${esc(t)}</b></td><td>${g[k].g ? `<span class="gbadge g${g[k].g}">${g[k].g}</span>` : "—"}</td><td>${g[k].g ? LEVEL[g[k].g] : "not graded yet"}</td><td><input class="gw" data-w="${k}" type="number" min="0" step="0.1" value="${esc(EXT.w[k])}" aria-label="Weight of ${esc(t)}"></td><td><small>${esc(g[k].why)}</small><br><small class="note">Measured here: ${esc(g[k].measured)}</small></td></tr>`).join("")}
<tr class="gtot"><td colspan="2"><b>Weighted mean</b></td><td colspan="3">${m === null ? "—" : `<span class="gbadge g${Math.round(m)}">${m.toFixed(2)}</span> <b>${meanLevel(m)}</b> · ${graded} of 6 categories graded · ${m > 3.4 ? "above" : "not above"} the 3.40 “High Security” threshold`}</td></tr></table></div>
<p class="note">Weighted mean = Σ(weight × grade) ÷ Σ(weights of the graded categories). Equal weights are used until you change them. Scale: 4.21–5.00 Very High · 3.41–4.20 High · 2.61–3.40 Moderate · 1.81–2.60 Low · 1.00–1.80 Very Low.${graded < 6 ? " <b>Not every category is graded yet: enter the missing tool results above.</b>" : ""}</p>
<div class="row"><button class="btn" id="gr-save" type="button" ${graded < 6 ? "disabled" : ""}>${ic("check")} Save this run</button></div>`;
  $("#gr-out").querySelectorAll(".gw").forEach(i => i.oninput = () => { EXT.w[i.dataset.w] = i.value; persistExt(); renderGradeOut() });
  const sv = $("#gr-save"); if (sv) sv.onclick = () => { const runs = loadRuns(); runs.push({ at: new Date().toISOString(), g: Object.fromEntries(CATS.map(([k]) => [k, g[k].g])), mean: m }); localStorage.setItem(RUNS_KEY, JSON.stringify(runs)); renderRuns(); okAlert("Run saved", "It was added to the table below.") }
}
const persistExt = () => { try { localStorage.setItem("nav_eval_ext", JSON.stringify(EXT)) } catch (e) { } };
function renderGrades() {
  if (!$("#gr-form")) return;
  if (!$("#gr-form").dataset.ready) {
    const f = (k, label, type = "number", extra = "") => type === "check" ? `<label class="chk"><input type="checkbox" data-e="${k}" ${EXT[k] ? "checked" : ""}> ${label}</label>` : `<label class="fld"><span>${label}</span><input data-e="${k}" type="number" min="0" step="any" value="${esc(EXT[k])}" ${extra}></label>`;
    $("#gr-form").innerHTML = `<div class="gform">
<fieldset><legend>Confidentiality · SSL Labs + ZAP forced browse</legend><label class="fld"><span>SSL Labs grade</span><select data-e="ssl">${["", "A+", "A", "A-", "B", "C", "D", "E", "F"].map(x => `<option value="${x}" ${EXT.ssl === x ? "selected" : ""}>${x || "— not tested —"}</option>`).join("")}</select></label>${f("zapUnauth", "ZAP unauthorized-access alerts")}${f("minorWarn", "Minor cookie / header exposure warnings")}${f("leakage", "Restricted data partly exposed", "check")}</fieldset>
<fieldset><legend>Integrity · ZAP active scan + Bandit / SonarQube</legend>${f("integDone", "Both scans were run", "check")}${f("iHigh", "High alerts (ZAP + SAST)")}${f("iMed", "Medium alerts / hotspots")}${f("iLow", "Low warnings")}</fieldset>
<fieldset><legend>Accountability · log verification script</legend><label class="fld"><span>% of tracked actions logged completely (optional: from tools/security_selftest.py; blank = measured above)</span><input data-e="acctOverride" type="number" min="0" max="100" step="any" value="${esc(EXT.acctOverride)}"></label></fieldset>
<fieldset><legend>Authenticity · ZAP authentication & session scan</legend>${f("authDone", "The scan was run", "check")}${f("authBypass", "Authentication bypass alerts")}${f("cookieWarn", "Cookie-flag warnings")}${f("sessWarn", "Session-timeout / password-policy warnings")}</fieldset>
<fieldset><legend>Non-repudiation · log integrity script</legend><p class="note">Graded automatically from the database (session binding + hash chain), shown below.</p></fieldset>
<fieldset><legend>Resistance · ZAP full scan + pip-audit / npm audit + k6</legend>${f("resDone", "The scan, audits and burst test were run", "check")}${f("rHigh", "High / Critical alerts or CVEs")}${f("rMedCve", "Unpatched Medium CVEs")}${f("rMedWarn", "Minor Medium dependency / rate-limit warnings")}${f("rLow", "Low alerts")}${f("burst", "% of k6 burst requests without HTTP 500 (blank = this page's malformed-request test)")}${f("crash", "The server crashed during scanning", "check")}</fieldset></div>`;
    $("#gr-form").dataset.ready = "1";
    $("#gr-form").addEventListener("input", e => { const k = e.target.dataset.e; if (!k) return; EXT[k] = e.target.type === "checkbox" ? e.target.checked : e.target.value; persistExt(); renderGradeOut() });
    $("#gr-form").addEventListener("change", e => { const k = e.target.dataset.e; if (k === "ssl") { EXT.ssl = e.target.value; persistExt(); renderGradeOut() } });
    renderRuns()
  }
  renderGradeOut()
}


/* ── Excel export: a small built-in .xlsx writer (no outside library, so the strict Content-Security-Policy still holds) ── */
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0 } return t })();
const crc32 = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0 };
function zipStore(files) {                                   // files: [[name, string]], stored without compression
  const enc = new TextEncoder(), parts = [], cen = []; let off = 0;
  const u16 = v => [v & 255, v >> 8 & 255], u32 = v => [v & 255, v >> 8 & 255, v >> 16 & 255, v >>> 24];
  for (const [name, text] of files) {
    const nm = enc.encode(name), data = enc.encode(text), crc = crc32(data);
    const head = new Uint8Array([0x50, 0x4B, 3, 4, ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(nm.length), ...u16(0)]);
    parts.push(head, nm, data);
    cen.push(new Uint8Array([0x50, 0x4B, 1, 2, ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(nm.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(off)]), nm);
    off += head.length + nm.length + data.length
  }
  const csz = cen.reduce((a, b) => a + b.length, 0), n = files.length;
  return new Blob([...parts, ...cen, new Uint8Array([0x50, 0x4B, 5, 6, 0, 0, 0, 0, ...u16(n), ...u16(n), ...u32(csz), ...u32(off), 0, 0])], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })
}
const xe = v => String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const colName = i => { let s = ""; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s };
function sheetXml(rows, head) {                              // head: number of bold header rows at the top (0 = none)
  const w = []; rows.forEach(r => r.forEach((v, i) => { w[i] = Math.min(60, Math.max(w[i] || 8, String(v ?? "").length + 2)) }));
  const body = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => {
    if (v === null || v === undefined || v === "") return ""; const ref = colName(ci) + (ri + 1), st = ri < head ? ' s="1"' : "";
    return typeof v === "number" && Number.isFinite(v) ? `<c r="${ref}"${st}><v>${v}</v></c>` : typeof v === "boolean" ? `<c r="${ref}" t="b"${st}><v>${v ? 1 : 0}</v></c>` : `<c r="${ref}" t="inlineStr"${st}><is><t xml:space="preserve">${xe(v)}</t></is></c>`
  }).join("")}</row>`).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0">${head ? `<pane ySplit="${head}" topLeftCell="A${head + 1}" activePane="bottomLeft" state="frozen"/>` : ""}</sheetView></sheetViews><cols>${w.map((x, i) => `<col min="${i + 1}" max="${i + 1}" width="${x}" customWidth="1"/>`).join("")}</cols><sheetData>${body}</sheetData></worksheet>`
}
function buildXlsx(sheets) {                                 // sheets: [{ name, rows, head }]
  const names = sheets.map((x, i) => xe(x.name.replace(/[\\/?*\[\]:]/g, " ").slice(0, 31) || "Sheet" + (i + 1)));
  const files = [
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ["xl/styles.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8E8E8"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
    ...sheets.map((x, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(x.rows, x.head ?? 1)])
  ];
  return zipStore(files)
}
const yn = v => v ? "Yes" : "No", pv = p => p < 1e-4 ? "< 0.0001" : Number(p.toFixed(4));
function exportRows() {
  const sheets = [], S = [["Indicator", "Measure", "Value"]], add = (a, b, c) => S.push([a, b, c]);
  const h1 = RES.h1, h2 = RES.h2;
  if (h1) { const t = "H1 Routing"; add(t, "Routes tested", h1.total); add(t, "Invalid / non-traversable", h1.invalid); add(t, "Failure rate", h1.rate); add(t, "A* and Dijkstra same length", h1.dijkstraSameLength); add(t, "Exact binomial p (H1: p < 0.05)", pv(h1.pValue)); add(t, "H0 rejected", yn(h1.pValue < .05)) }
  if (h2) { const t = "H2 Retrieval"; add(t, "Accounts tested (student001-student100)", h2.tests); add(t, "Correct in every step", h2.passed); add(t, "Accuracy", h2.accuracy); for (const [k, v] of Object.entries(h2.steps || {})) add(t, "Step: " + k, v); add(t, "Exact binomial p (H1: p > 0.95)", pv(h2.pValue)); add(t, "H0 rejected", yn(h2.tests > 0 && h2.pValue < .05)) }
  for (const [k, t] of [["h9", "H9 Log-in time"], ["h10", "H10 Retrieval time"], ["h11", "H11 Update time"]]) { const c = RES[k]; if (c) { add(t, "Measurements (n)", c.n); add(t, "Mean (s)", c.mean); add(t, "Standard deviation (s)", c.sd); add(t, "95% upper bound of mean (s)", c.upper95); add(t, "t statistic", c.t); add(t, "Degrees of freedom", c.df); add(t, "p-value (H1: mean < 0.8 s)", pv(c.pValue)); add(t, "H0 rejected", yn(c.pValue < .05)) } }
  if (RES.grading) { const g = RES.grading; for (const [k, t] of CATS) { const x = g.grades[k]; add("Security grading", t, x && x.g ? `${x.g} (${LEVEL[x.g]})` : "not graded") } add("Security grading", "Weighted mean", g.weightedMean === null ? "—" : Number(g.weightedMean.toFixed(2))) }
  if (RES.finished) add("Run", "Finished at", RES.finished);
  sheets.push({ name: "Summary", rows: S });
  if (h1) sheets.push({ name: "H1 Routes (raw)", rows: [["#", "Type", "From", "To", "Metres", "Valid", "A* = Dijkstra length"]].concat(h1.tests.map((x, i) => [i + 1, x.category, x.from, x.to, x.metres, yn(x.valid), yn(x.dijkstraSameLength)])) });
  if (h2) sheets.push({ name: "H2 Retrieval (raw)", rows: [["#", "Account", "Student ID", "Name", "Found", "Identical", "Valid", "Listed", "Write/read-back", "Result"]].concat((h2.rows || []).map((x, i) => [i + 1, x.username, x.id, x.name, yn(x.found), yn(x.identical), yn(x.valid), yn(x.listed), yn(x.write_read), x.passed ? "Pass" : "Fail"])) });
  for (const [k, nm] of [["h9", "H9 Log-in times (raw)"], ["h10", "H10 Retrieval times (raw)"], ["h11", "H11 Update times (raw)"]]) if (RES[k]) sheets.push({ name: nm, rows: [["#", "Time (s)", "Under 0.8 s"]].concat(RES[k].raw.map((x, i) => [i + 1, x, yn(x < .8)])) });
  if (RES.grading) sheets.push({ name: "Security grading", rows: [["Category", "Grade (1-5)", "Level", "Weight", "Basis", "Measured here"]].concat(CATS.map(([k, t]) => { const x = RES.grading.grades[k]; return [t, x.g, x.g ? LEVEL[x.g] : "not graded", num(RES.grading.weights[k]), x.why, x.measured] })) });
  if (RES.security) sheets.push({ name: "Security checks (raw)", rows: [["Category", "Check", "Passed", "Type", "Detail"]].concat(RES.security.flatMap(g => g.checks.map(c => [g.title, c.name, yn(c.ok), c.kind === "measured" ? "measured" : "built-in", c.detail]))) });
  const runs = loadRuns(); if (runs.length) sheets.push({ name: "Saved runs", rows: [["Saved at"].concat(CATS.map(([, t]) => t), ["Weighted mean"])].concat(runs.map(r => [r.at].concat(CATS.map(([k]) => r.g[k]), [r.mean]))) });
  return sheets
}

PAGES.evaluation = () => `<div class="card"><h2>${ic("bar")} System Evaluation</h2><p class="note">Measures the study's indicators on this live system and tests the null hypotheses. Nothing here changes your data: the database tests run inside a transaction that is rolled back. Run it on the published site, from the computer and network used for the study.</p>
<div class="row"><button class="btn" id="evrun" type="button">${ic("activity")} Run all tests</button><button class="btn ghost" id="evdl" type="button" disabled>${ic("file")} Download results (Excel)</button><span class="note" id="evst" role="status"></span></div></div>
<div class="charts"><div class="card span6"><h2>Routing – invalid paths (H₀₁: p ≥ 0.05)</h2><p class="note">100 tests: 50 building → building and 50 gate → building.</p><div id="ev1" class="evbox">Not run yet.</div></div>
<div class="card span6"><h2>Student records – retrieval accuracy (H₀₂: p ≤ 0.95)</h2><p class="note">100 tests: student001 to student100.</p><div id="ev2" class="evbox">Not run yet.</div></div>
<div class="card span4"><h2>Log-in authentication time (H₀₉: μ &gt; 0.8 s)</h2><p class="note">100 tests of the sign-in check (account lookup, password verification, session).</p><div id="ev9" class="evbox">Not run yet.</div></div>
<div class="card span4"><h2>Student information retrieval time (H₀₁₀: μ &gt; 0.8 s)</h2><p class="note">100 tests: the full student list, as the Student Records page loads it.</p><div id="ev10" class="evbox">Not run yet.</div></div>
<div class="card span4"><h2>Information update time (H₀₁₁: μ &gt; 0.8 s)</h2><p class="note">100 tests of a real database update (rolled back).</p><div id="ev11" class="evbox">Not run yet.</div></div></div>
<div class="card"><h2>${ic("bar")} Security grading and weighted mean</h2><p class="note">Applies your 1–5 rubric to each ISO category. Results the page can measure itself are filled in; for the rest, enter what the external tool reported (SSL Labs, ZAP, Bandit / SonarQube, pip-audit, npm audit, k6). Your entries stay in this browser.</p><div id="gr-form"></div><div id="gr-out"></div><h3 class="gh">Saved runs</h3><div id="gr-runs"></div></div>
<div class="card"><h2>${ic("lock")} Security level by ISO/IEC 25010 category (hypotheses 3–8)</h2><p class="note">The scores themselves come from the scanners listed under each category (see SECURITY_TESTING.md). This list shows what the server really does, grouped by the category each protection belongs to.</p><div id="ev-sec">Loading…</div></div>`;
PAGES.evaluation.after = async () => {
  loadSecurity(true).catch(x => { $("#ev-sec").innerHTML = `<p class="err">${esc(x.message)}</p>` });
  $("#evrun").onclick = async () => {
    const btn = $("#evrun"), st = $("#evst"); btn.disabled = true; $("#evdl").disabled = true;
    const put = id => h => { $("#" + id).innerHTML = h };
    try {
      st.textContent = "Testing 100 routes…"; await testRoutes(put("ev1"));
      st.textContent = "Testing the 100 student mock accounts…"; await testRetrieval(put("ev2"));
      st.textContent = `Timing log-in, retrieval and updates (${N_TIMES} measurements each)…`; await testTimes(put("ev9"), put("ev10"), put("ev11"));
      st.textContent = "Checking security…"; await loadSecurity(true);
      st.textContent = "Done."; RES.finished = new Date().toISOString(); $("#evdl").disabled = false
    } catch (x) { st.textContent = ""; errAlert("The evaluation stopped", x.message) }
    btn.disabled = false
  };
  $("#evdl").onclick = () => {
    const a = document.createElement("a"); a.href = URL.createObjectURL(buildXlsx(exportRows())); a.download = "navilink-evaluation.xlsx"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
};
boot("evaluation", ["campus"]);
