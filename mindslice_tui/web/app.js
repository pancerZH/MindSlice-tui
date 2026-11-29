"use strict";
// MindSlice graph: cards as circles (colour = slice, size = relations), relations as arrows.

const STRINGS = {
  en: {
    depth: "Depth", isolate: "Only neighbours", fit: "Fit", reload: "Reload", lang: "中文",
    slices: "Slices", edges: "Relations", marks: "Marks",
    always: "always loaded", superseded: "superseded", pending: "staged change", problems: "parse problems",
    empty: "Click a circle to open its card. Drag to pan, scroll to zoom, / to search.",
    search: "Search cards  ( / )", stats: "{n} cards · {e} relations", noHits: "No match",
    wikilink: "links", extends: "extends", supersedes: "supersedes", shadows: "shadows (same path)",
    links_out: "Links out", backlinks: "Backlinks", extends_out: "Extends", extended_by: "Extended by",
    supersedes_out: "Supersedes", superseded_by: "Superseded by", same_path: "Same path", dangling: "Dangling",
    shadowed: "shadowed", reads: "{n} reads", staged: "staged {op}", gone: "The card file is gone; reload.",
  },
  zh: {
    depth: "跳数", isolate: "只看邻域", fit: "全景", reload: "重新载入", lang: "English",
    slices: "切片", edges: "关系", marks: "标记",
    always: "常驻加载", superseded: "已被取代", pending: "待审变更", problems: "解析问题",
    empty: "点击圆圈查看卡片。拖动平移，滚轮缩放，/ 搜索。",
    search: "搜索卡片（/）", stats: "{n} 张卡片 · {e} 条关系", noHits: "无匹配",
    wikilink: "链接", extends: "扩展", supersedes: "取代", shadows: "同路径遮蔽",
    links_out: "链出", backlinks: "反向链接", extends_out: "扩展自", extended_by: "被扩展",
    supersedes_out: "取代", superseded_by: "被取代", same_path: "同路径", dangling: "悬空引用",
    shadowed: "被遮蔽", reads: "读取 {n} 次", staged: "待审 {op}", gone: "卡片文件已不在，请重新载入。",
  },
};
const KINDS = ["wikilink", "extends", "supersedes", "shadows"];
const KIND_COLOR = { wikilink: "#8a93a6", extends: "#59a6ff", supersedes: "#f07178", shadows: "#c792ea" };
// Zoom at which labels appear: first the best-connected cards ("hubs"), then all of them. Hubs are the
// HUBS busiest cards shown, or, around a selected card, the NEAR_HUBS busiest cards of its neighbourhood.
const HUB_LABEL_ZOOM = 1, ALL_LABEL_ZOOM = 2, HUBS = 24, NEAR_HUBS = 10;
// Circle radius grows with the share of the busiest card's relations: MIN_RADIUS for none, MIN + SPAN for
// the busiest. An exponent below 1 keeps the middle readable; lower it for less contrast, raise it for more.
const MIN_RADIUS = 2.5, RADIUS_SPAN = 26, RADIUS_EXPONENT = 0.7;
const PALETTE = ["#e6b450", "#4c9aff", "#6cc644", "#ff7f50", "#b48ead", "#2ec4d6", "#ff6ac1",
                 "#e5484d", "#c3e88d", "#7c6cff", "#c9a27e", "#8fe3c8", "#cfd6e3", "#a0522d"];

let lang = new URLSearchParams(location.search).get("lang") === "zh" ? "zh" : "en";
const t = (key, args = {}) => (STRINGS[lang][key] ?? key).replace(/\{(\w+)\}/g, (_, k) => args[k]);

const state = {
  data: null, byAddr: new Map(), degree: new Map(), maxDegree: 1, color: new Map(),
  hiddenMounts: new Set(), hiddenKinds: new Set(),
  selected: null, near: null, positions: new Map(), query: "",
};
const $ = (id) => document.getElementById(id);
const canvas = $("graph");
const ctx = canvas.getContext("2d");
const view = d3.select(canvas);
const FONT = getComputedStyle(document.body).fontFamily;
const COLOR = { bg: "#0f1218", text: "#d8dee9", accent: "#e6b450", red: "#f07178", yellow: "#ffd866", selected: "#ffffff" };
const EDGE_STYLE = {
  wikilink: { alpha: 0.28, arrow: 0.55, width: 1.1, dash: [] },
  extends: { alpha: 0.7, arrow: 0.9, width: 1.1, dash: [5, 3] },
  supersedes: { alpha: 0.8, arrow: 0.9, width: 1.5, dash: [] },
  shadows: { alpha: 0.7, arrow: 0.9, width: 1.1, dash: [1.5, 3] },
};
let sim = null, visibleEdges = [], nodeById = new Map(), matches = new Set(), hovered = null;
let transform = d3.zoomIdentity, width = 0, height = 0, dpr = 1, frame = 0;

// The graph is painted on one canvas, at most once per animation frame, whatever asked for it.
function redraw() {
  if (!frame) frame = requestAnimationFrame(() => { frame = 0; draw(); });
}

function resize() {
  const box = canvas.getBoundingClientRect();
  dpr = window.devicePixelRatio || 1;
  [width, height] = [box.width, box.height];
  [canvas.width, canvas.height] = [Math.round(width * dpr), Math.round(height * dpr)];
  redraw();
}
new ResizeObserver(resize).observe(canvas);

// The card under a point of the canvas (CSS pixels), if any.
function nodeAt(px, py) {
  if (!sim) return null;
  const x = transform.invertX(px), y = transform.invertY(py), slack = 3 / transform.k;
  let best = null, bestGap = slack;
  for (const n of sim.nodes()) {
    const gap = Math.hypot(n.x - x, n.y - y) - n.r;
    if (!n.hidden && gap < bestGap) [best, bestGap] = [n, gap];
  }
  return best;
}

const zoom = d3.zoom().scaleExtent([0.08, 6]).on("zoom", (event) => { transform = event.transform; redraw(); });
// Registered before zoom: a press on a card drags the card, anywhere else pans.
const drag = d3.drag().container(canvas).clickDistance(4)
  .subject((event) => { const n = nodeAt(event.x, event.y); return n && { n, x: event.x, y: event.y }; })
  .on("start", ({ active, subject: { n } }) => { if (!active) sim.alphaTarget(0.1).restart(); [n.fx, n.fy] = [n.x, n.y]; })
  .on("drag", ({ x, y, subject: { n } }) => { [n.fx, n.fy] = [transform.invertX(x), transform.invertY(y)]; })
  .on("end", ({ active, subject: { n } }) => { if (!active) sim.alphaTarget(0); [n.fx, n.fy] = [null, null]; });
view.call(drag).call(zoom).on("dblclick.zoom", null);
view.on("click", (event) => { const n = nodeAt(...d3.pointer(event)); select(n ? n.address : null); });
view.on("mousemove", (event) => {
  const n = nodeAt(...d3.pointer(event));
  if (n !== hovered) {
    hovered = n;
    canvas.style.cursor = n ? "pointer" : "";
    redraw();
  }
  if (n) tooltip(event, n);
  else $("tooltip").hidden = true;
}).on("mouseleave", () => { hovered = null; $("tooltip").hidden = true; redraw(); });

// ---------- data ----------
async function load() {
  $("error").hidden = true;
  try {
    const response = await fetch("/api/graph");
    const data = await response.json();
    if (data.error) throw new Error(data.error);
    state.data = data;
  } catch (error) {
    $("error").textContent = String(error.message || error);
    $("error").hidden = false;
    return;
  }
  const { nodes, edges, mounts } = state.data;
  state.byAddr = new Map(nodes.map((n) => [n.address, n]));
  state.degree = new Map(nodes.map((n) => [n.address, 0]));
  for (const e of edges) for (const end of [e.source, e.target]) state.degree.set(end, state.degree.get(end) + 1);
  state.maxDegree = Math.max(1, ...state.degree.values());
  state.color = new Map(mounts.map((m, i) => [m.alias, PALETTE[i % PALETTE.length]]));
  if (state.selected && !state.byAddr.has(state.selected)) state.selected = null;
  legend();
  build();
  const wanted = decodeURIComponent(location.hash.slice(1));
  select(state.byAddr.has(wanted) ? wanted : state.selected, { center: false });
}

const radius = (n) =>
  MIN_RADIUS + RADIUS_SPAN * ((state.degree.get(n.address) || 0) / state.maxDegree) ** RADIUS_EXPONENT;

function build() {
  const { nodes, edges, mounts } = state.data;
  const shown = nodes.filter((n) => !state.hiddenMounts.has(n.mount));
  const ids = new Set(shown.map((n) => n.address));
  visibleEdges = edges.filter((e) => !state.hiddenKinds.has(e.kind) && ids.has(e.source) && ids.has(e.target))
    .map((e) => ({ ...e }));
  $("stats").textContent = t("stats", { n: shown.length, e: visibleEdges.length });

  // Each slice pulls its cards towards its own spot on a ring, so slices form islands.
  const active = mounts.filter((m) => !state.hiddenMounts.has(m.alias));
  const ring = 60 * Math.sqrt(shown.length);
  const anchor = new Map(active.map((m, i) => {
    const a = (2 * Math.PI * i) / active.length;
    return [m.alias, active.length === 1 ? [0, 0] : [Math.cos(a) * ring, Math.sin(a) * ring]];
  }));
  if (sim) {
    sim.stop();
    remember();
  }
  if (!state.positions.size) state.positions = recall();
  // Mostly known cards keep their places and the newcomers settle in; otherwise lay everything out anew.
  const fresh = shown.filter((n) => state.positions.has(n.address)).length < shown.length / 2;
  const hubs = new Set([...shown].sort((a, b) => state.degree.get(b.address) - state.degree.get(a.address))
    .slice(0, HUBS).map((n) => n.address));
  const simNodes = shown.map((n) => {
    const p = state.positions.get(n.address);
    const [ax, ay] = anchor.get(n.mount);
    return { ...n, r: radius(n), hub: hubs.has(n.address), label: short(n.title || n.path, 30),
             x: p ? p.x : ax + (Math.random() - 0.5) * 80, y: p ? p.y : ay + (Math.random() - 0.5) * 80 };
  });
  nodeById = new Map(simNodes.map((n) => [n.address, n]));

  sim = d3.forceSimulation(simNodes)
    .force("link", d3.forceLink(visibleEdges).id((d) => d.address).distance((e) => 40 + e.source.r + e.target.r).strength(0.25))
    .force("charge", d3.forceManyBody().strength(-90).distanceMax(500))
    .force("collide", d3.forceCollide().radius((d) => d.r + 3))
    .force("x", d3.forceX((d) => anchor.get(d.mount)[0]).strength(0.07))
    .force("y", d3.forceY((d) => anchor.get(d.mount)[1]).strength(0.07))
    .stop();
  sim.alpha(fresh ? 1 : 0.25);
  for (let i = 0; i < (fresh ? 300 : 80); i++) sim.tick();
  sim.on("tick", redraw).on("end", save);
  save();
  focus();
  highlight();
  if (fresh) fit(false);
}

// The layout is kept in the browser per workspace, so the page opens fast and the map stays familiar.
const layoutKey = () => `mindslice-graph-layout:${state.data.root}`;

function remember() {
  for (const n of sim.nodes()) state.positions.set(n.address, { x: n.x, y: n.y });
}

function recall() {
  try {
    return new Map(Object.entries(JSON.parse(localStorage.getItem(layoutKey()) || "{}")).map(([a, [x, y]]) => [a, { x, y }]));
  } catch {
    return new Map();
  }
}

function save() {
  remember();
  const layout = Object.fromEntries([...state.positions].filter(([a]) => state.byAddr.has(a))  // gone cards are dropped
    .map(([a, p]) => [a, [Math.round(p.x), Math.round(p.y)]]));
  try { localStorage.setItem(layoutKey(), JSON.stringify(layout)); } catch { /* full or disabled: lay out again next time */ }
}

// ---------- painting ----------
function draw() {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  if (!sim) return;
  const { k } = transform;
  ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * transform.x, dpr * transform.y);
  // What is on screen, in graph coordinates, with a margin for circles and labels; the rest is skipped.
  const margin = RADIUS_SPAN + MIN_RADIUS + 200 / k;
  const [x0, y0] = transform.invert([0, 0]), [x1, y1] = transform.invert([width, height]);
  const inView = (x, y) => x > x0 - margin && x < x1 + margin && y > y0 - margin && y < y1 + margin;
  const focused = !!state.near;

  // Edges: one stroke per kind and emphasis (faded / normal / near), arrowheads filled in one go.
  for (const kind of KINDS) {
    const style = EDGE_STYLE[kind];
    for (const near of focused ? [false, true] : [null]) {
      const lines = new Path2D(), heads = new Path2D();
      let any = false;
      for (const e of visibleEdges) {
        if (e.kind !== kind || e.hidden || (near !== null && e.near !== near)) continue;
        const s = e.source, d = e.target;
        if (!inView(s.x, s.y) && !inView(d.x, d.y)) continue;
        const dx = d.x - s.x, dy = d.y - s.y;
        if (Math.abs(dx) + Math.abs(dy) < 1) continue;
        // A slight bend; A→B and B→A bend to opposite sides instead of overlapping.
        const cx = (s.x + d.x) / 2 - dy * 0.12, cy = (s.y + d.y) / 2 + dx * 0.12;
        const [sx, sy] = toward(s, cx, cy, s.r);
        const [tx, ty] = toward(d, cx, cy, d.r + 1.5);
        lines.moveTo(sx, sy);
        lines.quadraticCurveTo(cx, cy, tx, ty);
        const ux = tx - cx, uy = ty - cy, len = Math.hypot(ux, uy) || 1;
        const [ax, ay] = [(ux / len) * 7, (uy / len) * 7];
        heads.moveTo(tx, ty);
        heads.lineTo(tx - ax - ay * 0.5, ty - ay + ax * 0.5);
        heads.lineTo(tx - ax + ay * 0.5, ty - ay - ax * 0.5);  // fill() closes it: closePath() costs ~70x here
        any = true;
      }
      if (!any) continue;
      ctx.strokeStyle = ctx.fillStyle = KIND_COLOR[kind];
      ctx.lineWidth = style.width;
      ctx.setLineDash(style.dash);
      ctx.globalAlpha = near === false ? 0.04 : near ? 0.9 : style.alpha;
      ctx.stroke(lines);
      ctx.setLineDash([]);
      ctx.globalAlpha = near === false ? 0.04 : style.arrow;
      ctx.fill(heads);
    }
  }

  // Circles: faded ones first, then the neighbourhood, the selected card on top.
  const nodes = sim.nodes().filter((n) => !n.hidden && inView(n.x, n.y));
  if (focused) nodes.sort((a, b) => a.near - b.near || (a.address === state.selected) - (b.address === state.selected));
  for (const n of nodes) circle(n, focused && !n.near ? 0.1 : 1);

  // Labels keep their size on screen unless zoomed far out.
  const scale = Math.max(k, 0.5);
  ctx.globalAlpha = 1;
  ctx.font = `${11 / scale}px ${FONT}`;
  ctx.lineWidth = 3 / scale;
  ctx.lineJoin = "round";
  ctx.textBaseline = "middle";
  ctx.strokeStyle = COLOR.bg;
  ctx.fillStyle = COLOR.text;
  for (const n of nodes) {
    if (!labelled(n, k, focused)) continue;
    ctx.strokeText(n.label, n.x + n.r + 3, n.y);
    ctx.fillText(n.label, n.x + n.r + 3, n.y);
  }
}

// Which cards are labelled: the hovered and the selected card always; otherwise none when zoomed out,
// hubs from HUB_LABEL_ZOOM and all from ALL_LABEL_ZOOM, counting only the neighbourhood of a selected card.
function labelled(n, k, focused) {
  if (n === hovered || n.address === state.selected) return true;
  if (focused && !n.near) return false;
  return k >= ALL_LABEL_ZOOM || (k >= HUB_LABEL_ZOOM && (focused ? n.nearHub : n.hub));
}

function circle(n, alpha) {
  const color = state.color.get(n.mount);
  ctx.beginPath();
  ctx.arc(n.x, n.y, n.r, 0, 2 * Math.PI);
  ctx.fillStyle = color;
  ctx.globalAlpha = alpha * (n.superseded ? 0.15 : 1);
  ctx.fill();
  // The ring tells the most important mark: selected, search hit, staged, problems, always loaded, superseded.
  let [ring, lineWidth, dash] = [COLOR.bg, 1.5, []];
  if (n.superseded) [ring, dash] = [color, [2, 2]];
  if (n.always) [ring, lineWidth, dash] = [COLOR.accent, 2.5, []];
  if (n.problems.length) [ring, lineWidth, dash] = [COLOR.red, 2.5, []];
  if (n.pending) [ring, lineWidth, dash] = [COLOR.yellow, 2.5, [3, 2]];
  if (matches.has(n.address)) [ring, lineWidth, dash] = [COLOR.accent, 3, []];
  if (n.address === state.selected) [ring, lineWidth, dash] = [COLOR.selected, 3, []];
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = ring;
  ctx.lineWidth = lineWidth;
  ctx.setLineDash(dash);
  ctx.stroke();
  ctx.setLineDash([]);
}

function toward(p, x, y, r) {
  const dx = x - p.x, dy = y - p.y, len = Math.hypot(dx, dy) || 1;
  return [p.x + (dx / len) * r, p.y + (dy / len) * r];
}

// ---------- selection and focus ----------
function select(address, { center = true } = {}) {
  state.selected = address;
  history.replaceState(null, "", address ? `#${encodeURIComponent(address)}` : location.pathname + location.search);
  const n = address && state.byAddr.get(address);
  if (n && state.hiddenMounts.has(n.mount)) {
    state.hiddenMounts.delete(n.mount);
    legend();
    build();
  }
  focus();
  panel();
  if ((n && center) || $("isolate").checked) fit(true);
}

function focus() {
  if (!sim) return;
  const depth = Number($("depth").value);
  state.near = null;
  if (state.selected && nodeById.has(state.selected)) {
    const adj = new Map();
    for (const e of visibleEdges) {
      for (const [a, b] of [[e.source.address, e.target.address], [e.target.address, e.source.address]]) {
        if (!adj.has(a)) adj.set(a, []);
        adj.get(a).push(b);
      }
    }
    state.near = new Set([state.selected]);
    let frontier = [state.selected];
    for (let i = 0; i < depth; i++) {
      frontier = frontier.flatMap((a) => adj.get(a) || []).filter((b) => !state.near.has(b));
      for (const b of frontier) state.near.add(b);
    }
  }
  const near = state.near, isolate = $("isolate").checked && !!near;
  for (const n of sim.nodes()) {
    n.near = !!near && near.has(n.address);
    n.hidden = isolate && !n.near;
    n.nearHub = false;
  }
  const hubs = sim.nodes().filter((n) => n.near && n.address !== state.selected)
    .sort((a, b) => state.degree.get(b.address) - state.degree.get(a.address));
  for (const n of hubs.slice(0, NEAR_HUBS)) n.nearHub = true;
  for (const e of visibleEdges) {
    const inside = e.source.near && e.target.near;
    e.near = inside && (depth > 1 || e.source.address === state.selected || e.target.address === state.selected);
    e.hidden = isolate && !inside;
  }
  redraw();
}

// Frame the selected card's neighbourhood (``near``), or every card shown.
function fit(animated = true, near = state.near) {
  const shown = sim.nodes().filter((n) => !near || near.has(n.address));
  if (!shown.length || !width) return;
  const xs = shown.map((n) => n.x), ys = shown.map((n) => n.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const k = Math.min(2.2, 0.9 / Math.max((x1 - x0 + 40) / width, (y1 - y0 + 40) / height));
  const target = d3.zoomIdentity.translate(width / 2, height / 2).scale(k).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
  (animated ? view.transition().duration(500) : view).call(zoom.transform, target);
}

// ---------- card panel ----------
async function panel() {
  const n = state.selected && state.byAddr.get(state.selected);
  $("empty").hidden = !!n;
  $("card").hidden = !n;
  if (!n) return;
  const chips = [`<span class="chip" style="color:${state.color.get(n.mount)}">${esc(n.mount)}</span>`];
  if (n.always) chips.push(`<span class="chip warn">${t("always")}</span>`);
  if (n.superseded) chips.push(`<span class="chip">${t("superseded")}</span>`);
  if (n.shadowed) chips.push(`<span class="chip">${t("shadowed")}</span>`);
  if (n.pending) chips.push(`<span class="chip warn">${t("staged", { op: esc(n.pending) })}</span>`);
  if (n.problems.length) chips.push(`<span class="chip bad" title="${esc(n.problems.join("\n"))}">${t("problems")}</span>`);
  if (n.reads) chips.push(`<span class="chip">${t("reads", { n: n.reads })}</span>`);
  for (const tag of n.tags) chips.push(`<span class="chip">#${esc(tag)}</span>`);
  $("card").innerHTML = `<h1>${esc(n.title || n.path)}</h1><div class="address mono">${esc(n.address)}</div>
    <div class="chips">${chips.join("")}</div>
    <div class="body" id="body"></div>${relations(n)}`;
  const address = n.address;
  try {
    const card = await (await fetch(`/api/card?address=${encodeURIComponent(address)}`)).json();
    if (state.selected !== address) return;
    $("body").innerHTML = card.markdown === null ? `<p class="summary">${inline(n.summary)}</p>${n.pending ? "" : `<p class="muted">${t("gone")}</p>`}` : markdown(card.markdown);
  } catch (error) {
    $("body").textContent = String(error);
  }
}

function relations(n) {
  const out = (kind) => state.data.edges.filter((e) => e.kind === kind && e.source === n.address).map((e) => e.target);
  const inn = (kind) => state.data.edges.filter((e) => e.kind === kind && e.target === n.address).map((e) => e.source);
  const groups = [
    ["links_out", out("wikilink")], ["backlinks", inn("wikilink")],
    ["extends_out", out("extends")], ["extended_by", inn("extends")],
    ["supersedes_out", out("supersedes")], ["superseded_by", inn("supersedes")],
    ["same_path", [...out("shadows"), ...inn("shadows")]],
  ];
  let html = "";
  for (const [name, list] of groups) {
    if (!list.length) continue;
    const rows = [...new Set(list)].map((a) => {
      const m = state.byAddr.get(a);
      return `<li><i class="swatch" style="background:${state.color.get(m.mount)}"></i>
        <span class="link" data-address="${esc(a)}">${esc(short(m.title || m.path, 60))}</span>
        <span class="where mono" title="${esc(a)}">${esc(a)}</span></li>`;
    });
    html += `<h3>${t(name)} (${rows.length})</h3><ul>${rows.join("")}</ul>`;
  }
  if (n.dangling.length) {
    html += `<h3>${t("dangling")} (${n.dangling.length})</h3><ul>${n.dangling.map((r) =>
      `<li><span class="dangling mono">${esc(r)}</span></li>`).join("")}</ul>`;
  }
  return html ? `<div class="relations">${html}</div>` : "";
}

$("panel").addEventListener("click", (event) => {
  const target = event.target.closest("[data-address]");
  if (target && state.byAddr.has(target.dataset.address)) {
    event.preventDefault();
    select(target.dataset.address);
  }
});

// ---------- tiny Markdown ----------
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function inline(text) {
  const pattern = /`([^`]+)`|\[([^\]]+)\]\(<([^>]+)>\)|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|\[\[([^\]]+)\]\]|\*\*([^*]+)\*\*/g;
  let html = "", last = 0;
  for (const m of text.matchAll(pattern)) {
    html += esc(text.slice(last, m.index));
    if (m[1] !== undefined) html += `<code>${esc(m[1])}</code>`;
    else if (m[2] !== undefined) html += `<a href="#${encodeURIComponent(m[3])}" data-address="${esc(m[3])}">${esc(m[2])}</a>`;
    else if (m[4] !== undefined) html += `<a href="${esc(m[5])}" target="_blank" rel="noreferrer">${esc(m[4])}</a>`;
    else if (m[6] !== undefined) html += `<span class="dangling">${esc(m[6])}</span>`;
    else html += `<strong>${esc(m[7])}</strong>`;
    last = m.index + m[0].length;
  }
  return html + esc(text.slice(last));
}

function markdown(text) {
  const out = [];
  let para = [], list = false, code = null;
  const flush = () => {
    if (para.length) out.push(`<p>${inline(para.join(" "))}</p>`);
    para = [];
    if (list) out.push("</ul>");
    list = false;
  };
  for (const line of text.split("\n")) {
    if (code !== null) {
      if (/^\s*```/.test(line)) { out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`); code = null; }
      else code.push(line);
      continue;
    }
    let m;
    if (/^\s*```/.test(line)) { flush(); code = []; }
    else if ((m = line.match(/^(#{1,6})\s+(.*)/))) { flush(); const h = Math.min(m[1].length + 1, 4); out.push(`<h${h}>${inline(m[2])}</h${h}>`); }
    else if ((m = line.match(/^(\s*)(?:[-*+]|\d+\.)\s+(.*)/))) {
      if (para.length) { out.push(`<p>${inline(para.join(" "))}</p>`); para = []; }
      if (!list) { out.push("<ul>"); list = true; }
      out.push(`<li style="margin-left:${m[1].length * 7}px">${inline(m[2])}</li>`);
    } else if (!line.trim()) flush();
    else if (list && /^\s+/.test(line)) out[out.length - 1] = out[out.length - 1].replace(/<\/li>$/, ` ${inline(line.trim())}</li>`);
    else { if (list) { out.push("</ul>"); list = false; } para.push(line.trim()); }
  }
  if (code !== null) out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
  flush();
  return out.join("");
}

const short = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function tooltip(event, n) {
  const box = $("stage").getBoundingClientRect();
  const tip = $("tooltip");
  tip.innerHTML = `${esc(n.title || n.path)}<div class="addr mono">${esc(n.address)} · ${state.degree.get(n.address)}</div>`;
  tip.hidden = false;
  tip.style.left = `${Math.min(event.clientX - box.left + 14, box.width - tip.offsetWidth - 8)}px`;
  tip.style.top = `${event.clientY - box.top + 14}px`;
}

// ---------- legend ----------
function legend() {
  const count = new Map();
  for (const n of state.data.nodes) count.set(n.mount, (count.get(n.mount) || 0) + 1);
  $("mounts").innerHTML = state.data.mounts.map((m) => `<label class="${state.hiddenMounts.has(m.alias) ? "off" : ""}"
      title="${esc(m.description || "")}"><input type="checkbox" data-mount="${esc(m.alias)}">
      <i class="swatch" style="background:${state.color.get(m.alias)}"></i>${esc(m.alias)}
      <span class="count">${count.get(m.alias) || 0}</span></label>`).join("");
  $("kinds").innerHTML = KINDS.map((k) => `<label class="${state.hiddenKinds.has(k) ? "off" : ""}">
      <input type="checkbox" data-kind="${k}"><i class="stroke ${k}" style="border-color:${KIND_COLOR[k]}"></i>${t(k)}
      <span class="count">${state.data.edges.filter((e) => e.kind === k).length}</span></label>`).join("");
}

$("legend").addEventListener("change", (event) => {
  const { mount, kind } = event.target.dataset;
  const set = mount ? state.hiddenMounts : state.hiddenKinds, key = mount || kind;
  set.has(key) ? set.delete(key) : set.add(key);
  legend();
  build();
});

// ---------- search ----------
let hits = [], active = 0;

function search(query) {
  state.query = query.trim().toLowerCase();
  const words = state.query.split(/\s+/).filter(Boolean);
  hits = [];
  if (words.length) {
    for (const n of state.data.nodes) {
      const title = (n.title || "").toLowerCase();
      const text = [title, n.address, ...n.aliases, ...n.tags, n.summary].join(" ").toLowerCase();
      if (words.every((w) => text.includes(w))) hits.push([words.every((w) => title.includes(w)) ? 0 : 1, n]);
    }
    hits.sort((a, b) => a[0] - b[0] || state.degree.get(b[1].address) - state.degree.get(a[1].address));
    hits = hits.map(([, n]) => n);
  }
  active = 0;
  renderHits();
  highlight();
}

function renderHits() {
  const box = $("hits");
  box.hidden = !state.query;
  box.innerHTML = hits.length ? hits.slice(0, 14).map((n, i) => `<li class="${i === active ? "active" : ""}" data-address="${esc(n.address)}">
      ${esc(short(n.title || n.path, 70))}<span class="addr mono">${esc(n.address)}</span></li>`).join("")
    : `<li class="muted">${t("noHits")}</li>`;
}

function highlight() {
  matches = new Set(state.query ? hits.map((n) => n.address) : []);
  redraw();
}

$("search").addEventListener("input", (event) => search(event.target.value));
$("search").addEventListener("keydown", (event) => {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    active = Math.max(0, Math.min(Math.min(hits.length, 14) - 1, active + (event.key === "ArrowDown" ? 1 : -1)));
    renderHits();
  } else if (event.key === "Enter" && hits[active]) {
    select(hits[active].address);
    $("hits").hidden = true;
  } else if (event.key === "Escape") {
    event.target.value = "";
    search("");
    event.target.blur();
  }
});
$("hits").addEventListener("mousedown", (event) => {
  const li = event.target.closest("[data-address]");
  if (li) { event.preventDefault(); select(li.dataset.address); $("hits").hidden = true; }
});
$("search").addEventListener("blur", () => { $("hits").hidden = true; });
$("search").addEventListener("focus", () => { if (state.query) renderHits(); });

// ---------- toolbar and keys ----------
$("depth").addEventListener("change", () => { focus(); if ($("isolate").checked) fit(true); });
$("isolate").addEventListener("change", () => { focus(); fit(true); });
$("fit").addEventListener("click", () => fit(true, $("isolate").checked ? state.near : null));
$("reload").addEventListener("click", load);
$("lang").addEventListener("click", () => {
  lang = lang === "en" ? "zh" : "en";
  const url = new URL(location.href);
  url.searchParams.set("lang", lang);
  history.replaceState(null, "", url);
  words();
  if (state.data) { legend(); $("stats").textContent = t("stats", { n: sim.nodes().length, e: visibleEdges.length }); panel(); }
});
document.addEventListener("keydown", (event) => {
  if (event.target.tagName === "INPUT" || event.target.tagName === "SELECT") return;
  if (event.key === "/") { event.preventDefault(); $("search").focus(); }
  else if (event.key === "Escape") select(null);
});

function words() {
  document.documentElement.lang = lang;
  for (const el of document.querySelectorAll("[data-t]")) el.textContent = t(el.dataset.t);
  $("search").placeholder = t("search");
  $("lang").textContent = t("lang");
}

words();
load();
