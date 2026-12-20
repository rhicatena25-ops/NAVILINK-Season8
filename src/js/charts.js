"use strict";
/* Charts (pure SVG) - only loaded by the dashboard */
const PAL = ["#d8171e", "#2f80ff", "#f5a524", "#16a34a", "#8b5cf6", "#0ea5a4", "#ec4899", "#64748b"];
const emptyChart = () => `<div class="empty-chart">${ic("pie")}<span>No data yet</span></div>`;
function pieHTML(items, o = {}) {
    const tot = items.reduce((s, i) => s + i[1], 0); if (!tot) return emptyChart();
    const R = o.pie ? 45 : 68, W = o.pie ? 90 : 28, C = 2 * Math.PI * R; let off = 0;
    const segs = items.filter(i => i[1] > 0).map((it, k) => {
        const len = Math.max(0, C * it[1] / tot - (items.length > 1 ? 1.6 : 0)), s = `<circle cx="100" cy="100" r="${R}" fill="none" stroke="${PAL[k % PAL.length]}" stroke-width="${W}" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}"><title>${esc(it[0])}: ${it[1]} (${Math.round(it[1] / tot * 100)}%)</title></circle>`; off += C * it[1] / tot; return s
    }).join("");
    const mid = o.pie ? "" : `<text x="100" y="102" text-anchor="middle" class="dnum">${tot}</text><text x="100" y="122" text-anchor="middle" class="dlbl">${esc(o.center || "Total")}</text>`;
    const leg = items.map((it, k) => `<li><i data-s="background:${PAL[k % PAL.length]}"></i><span>${esc(it[0])}</span><b>${it[1]}</b><small>${Math.round(it[1] / tot * 100)}%</small></li>`).join("");
    return `<div class="pie"><svg viewBox="0 0 200 200" role="img" aria-label="${esc(o.label || "Chart")}"><g transform="rotate(-90 100 100)">${segs}</g>${mid}</svg><ul class="legend">${leg}</ul></div>`
}
let chartId = 0;
function barsHTML(items, o = {}) {
    const max = Math.max(0, ...items.map(i => i[1])); if (!max) return emptyChart();
    const id = "bg" + (++chartId), n = items.length, step = Math.max(1, Math.ceil(max / 4)), top = step * 4;
    const W = Math.max(340, n * 54), H = 230, L = 34, B = 28, T = 20, pw = W - L - 8, ph = H - B - T, slot = pw / n, bw = Math.min(40, slot * .58);
    const grid = [0, 1, 2, 3, 4].map(i => { const y = T + ph - ph * i / 4; return `<line x1="${L}" x2="${W - 8}" y1="${y}" y2="${y}" class="gl"/><text x="${L - 8}" y="${y + 4}" text-anchor="end" class="ax">${i * step}</text>` }).join("");
    const bars = items.map((it, k) => { const top1 = it[1] === max, h = ph * it[1] / top, x = L + slot * k + (slot - bw) / 2, y = T + ph - h; return `<g><rect class="bar${top1 ? ' top' : ''}" x="${x}" y="${y}" width="${bw}" height="${Math.max(h, it[1] ? 2 : 0)}" rx="6" data-s="animation-delay:${k * 55}ms;fill:${PAL[k % PAL.length]}"><title>${esc(it[0])}: ${it[1]}</title></rect>${it[1] ? `<text x="${x + bw / 2}" y="${y - 6}" text-anchor="middle" class="bv">${it[1]}</text>` : ""}<text x="${x + bw / 2}" y="${H - 8}" text-anchor="middle" class="ax">${esc(it[0])}</text></g>` }).join("");
    return `<svg class="bars" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.label || "Bar chart")}">${grid}${bars}</svg>`
}

