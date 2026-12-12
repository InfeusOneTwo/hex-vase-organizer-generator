// Stress test for the core and the mesh.
// Random grids, removed cells, merged groups, line widths and X/Y stretch.
// For each valid case: one loop, no self-crossing, slicer offset keeps one
// perimeter (Clipper, miter joins), closed manifold mesh.
// Each rejected case must have cells that do not connect.
import { neck_auto, slicer_loops, build_loop, build_loop_taper, self_intersections, pick_hollow, pick_no_uturns, build_outline, make_taper, taper_lean, SPLITS } from '../src/core.js';
import { build_mesh, check_manifold, chain_rings, round_ring, to_stl } from '../src/mesh.js';
import { createRequire } from 'module';

const C = createRequire(import.meta.url)('clipper-lib');
const N = Number(process.env.CASES || 2000);
let seed = Number(process.env.SEED || 7);
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
let seed3 = 4711;
const rnd3 = () => (seed3 = (Math.imul(seed3, 1664525) + 1013904223) >>> 0) / 4294967296;
// own generator for taper angles: the case sequence stays the same
let seed2 = 99;
const rnd2 = () => (seed2 = (Math.imul(seed2, 1664525) + 1013904223) >>> 0) / 4294967296;
const nb = (r, c) => (r & 1 ? [[-1, 0], [-1, 1], [1, 0], [1, 1]] : [[-1, -1], [-1, 0], [1, -1], [1, 0]])
  .map(([a, b]) => [r + a, c + b]).concat([[r, c - 1], [r, c + 1]]);

// cut a mesh at height z: closed polygons (each segment ends on a triangle edge, chained by edge)
function mesh_section(M, z) {
  const P = M.pos, T = M.tri, key = (a, b) => (a < b ? a + '_' + b : b + '_' + a);
  const pt = new Map(), next = new Map();
  for (let t = 0; t < T.length; t += 3) {
    const v = [T[t], T[t + 1], T[t + 2]], hits = [];
    for (let k = 0; k < 3; k++) {
      const a = v[k], b = v[(k + 1) % 3], za = P[3 * a + 2] - z, zb = P[3 * b + 2] - z;
      if ((za < 0) !== (zb < 0)) {
        const f = za / (za - zb), kk = key(a, b);
        if (!pt.has(kk)) pt.set(kk, [P[3 * a] + (P[3 * b] - P[3 * a]) * f, P[3 * a + 1] + (P[3 * b + 1] - P[3 * a + 1]) * f]);
        hits.push(kk);
      }
    }
    if (hits.length === 2) for (const [a, b] of [[hits[0], hits[1]], [hits[1], hits[0]]]) { if (!next.has(a)) next.set(a, []); next.get(a).push(b); }
  }
  // walk the undirected chains (each crossing edge joins two triangles)
  const out = [], seen = new Set();
  for (const s of next.keys()) {
    if (seen.has(s)) continue;
    const ring = []; let k = s, prev = null;
    while (k && !seen.has(k)) { seen.add(k); ring.push(pt.get(k)); const nb = next.get(k).filter((x) => x !== prev); prev = k; k = nb.find((x) => !seen.has(x)); }
    if (ring.length > 2) out.push(ring);
  }
  return out;
}

// slicer simulation: perimeter loops of one layer, with the slicer's thin-part removal
const perimeters = (poly, w) => slicer_loops(C, poly, w);

function make_case() {
  const rows = 1 + Math.floor(rnd() * 7), cols = 1 + Math.floor(rnd() * 7);
  const kx = 0.7 + rnd() * 0.6, ky = 0.7 + rnd() * 0.6;
  const pitch = 12 + rnd() * 40, w = 0.3 + rnd() * 0.9;
  const on = new Map();
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (rnd() > 0.15) on.set(r + ',' + c, null);
  let g = 1;
  for (const k of on.keys()) if (rnd() < 0.25 && on.get(k) == null) {
    let [r, c] = k.split(',').map(Number); on.set(k, g);
    for (let s = 0; s < 1 + Math.floor(rnd() * 4); s++) {
      const n = nb(r, c).filter(([a, b]) => on.has(a + ',' + b)); if (!n.length) break;
      [r, c] = n[Math.floor(rnd() * n.length)]; if (on.get(r + ',' + c) == null) on.set(r + ',' + c, g);
    }
    g++;
  }
  const cells = [...on].map(([k, gr]) => { const [r, c] = k.split(',').map(Number); return { r, c, group: gr }; });
  // split groups into connected parts, as the UI does
  const byk = new Map(cells.map((x) => [x.r + ',' + x.c, x])), seen = new Set();
  let ng = 1000;
  for (const x of cells) {
    if (x.group == null || seen.has(x)) continue;
    const comp = [x], st = [x]; seen.add(x);
    while (st.length) { const y = st.pop(); for (const [a, b] of nb(y.r, y.c)) { const z = byk.get(a + ',' + b); if (z && !seen.has(z) && z.group === x.group) { seen.add(z); comp.push(z); st.push(z); } } }
    const gg = ng++; for (const z of comp) z.group = comp.length > 1 ? gg : null;
  }
  // dividers in about every fifth free cell (own generator: the case sequence stays the same)
  for (const x of cells) if (x.group == null && rnd3() < 0.2) x.split = SPLITS[Math.floor(rnd3() * SPLITS.length)];
  return { cells, byk, pitch, kx, ky, w };
}

const connected = (cells, byk) => {
  const st = [cells[0]], sn = new Set(st);
  while (st.length) { const y = st.pop(); for (const [a, b] of nb(y.r, y.c)) { const z = byk.get(a + ',' + b); if (z && !sn.has(z)) { sn.add(z); st.push(z); } } }
  return sn.size === cells.length;
};

const stat = { ok: 0, rejected: 0, light_ok: 0, nou_ok: 0, hollow_cells: 0, nou_uturns: 0 }, fails = [];
let last_case = null, last_fails = 0;
const dump = () => { if (process.env.DUMP_ALL && last_case && fails.length > last_fails) (globalThis.dumped ??= []).push({ ...last_case, why: fails[fails.length - 1].why }); last_fails = fails.length; };
for (let it = 0; it < N * 3; it++) {
  dump();
  // mode by run: 0 all walls double, 1 light walls, 2 no U-turns
  const mode = it % 3, light = mode !== 0;
  const { cells: all, byk, pitch, kx, ky, w } = make_case();
  last_case = { it, mode, all, pitch, kx, ky, w };
  if (!all.length) continue;
  const hollow = mode === 1 ? pick_hollow(all) : mode === 2 ? pick_no_uturns({ pitch, cells: all, kx, ky }, { iters: 3000 }) : new Set();
  const cells = all.map((x) => ({ ...x, hollow: hollow.has(x.r + ',' + x.c) }));
  stat.hollow_cells += hollow.size;
  stat.split_cells = (stat.split_cells || 0) + all.filter((x) => x.split).length;
  for (const x of all) if (x.split && hollow.has(x.r + ',' + x.c)) fails.push({ it, why: 'cell with dividers is hollow' });
  // light walls: hollow cells never touch each other
  if (mode === 1) for (const k of hollow) {
    const [r, c] = k.split(',').map(Number);
    for (const [a, b] of nb(r, c)) if (hollow.has(a + ',' + b)) fails.push({ it, why: 'hollow cells touch ' + k });
  }
  // every second case with 1 mm corner fillets (the UI default)
  const fillet = Math.floor(it / 3) % 2 ? 1.0 : 0;
  const res = build_loop({ pitch, cells, kx, ky }, { gap: 0.127, neck: neck_auto(w), rib: neck_auto(w), fillet });
  if (res.errors.length) {
    stat.rejected++;
    // too_small is valid: the walls do not fit (small pitch, wide neck, divider notches)
    if (res.errors.every((e) => e === 'too_small')) { stat.too_small = (stat.too_small || 0) + 1; continue; }
    if (connected(all, byk)) fails.push({ it, light, why: 'rejected but cells connect: ' + res.errors.join(',') });
    continue;
  }
  if (self_intersections(res.poly).length) { fails.push({ it, why: 'self-crossing' }); continue; }
  const p = perimeters(res.poly, w);
  if (p !== 1) { fails.push({ it, why: `perimeter splits into ${p}`, w, pitch }); if (process.env.DUMP) (await import("fs")).writeFileSync(process.env.DUMP, JSON.stringify({ pitch, kx, ky, w, fillet, cells })); continue; }
  // every fourth case: tapered walls (random angle per side, -10..+25 degrees, random height)
  const outline = build_outline({ pitch, cells: all, kx, ky });
  let mres = res, hz = 20;
  if (it % 4 === 3) {
    const ring = chain_rings(outline.boundary).map((r) => r.map((v) => outline.verts[v]))[0];
    const xs = ring.map((q) => q[0]), ys = ring.map((q) => q[1]);
    const a = () => -10 + rnd2() * 35;
    const tp = make_taper([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)], { front: a(), back: a(), left: a(), right: a() });
    hz = 20 + rnd2() * 130;
    const dz = hz - 0.4, [sx, sy] = tp.scale_at(dz), c = tp.xf([0, 0], dz);
    // the UI blocks tops smaller than half the base
    const tr = Math.min(sx, sy) < 0.5 ? { errors: ['shrink'] } : build_loop_taper({ pitch, cells, kx, ky }, { gap: 0.127, neck: neck_auto(w), rib: neck_auto(w), fillet }, { sx, sy, c });
    if (tr.errors.length) {
      // the top cells can be too small for the neck (strong inward taper): the UI shows this error
      if (!tr.errors.every((e) => e === 'too_small' || e === 'shrink')) fails.push({ it, why: 'taper: ' + tr.errors.join(',') });
      stat.taper_small = (stat.taper_small || 0) + 1;
    } else {
      // the UI blocks a wall slope over 25 degrees: skip those
      const lean = taper_lean(tr, dz);
      if (lean > 25) stat.taper_steep = (stat.taper_steep || 0) + 1;
      // layers between base and top: straight lines from point i at the base to point i at the top
      let bad = null;
      // the UI checks these layers with the slicer simulation and blocks the export if one splits
      // layers as the UI checks them: each ring and the middle between two rings
      const ui_layers = [tr.rings[0].poly];
      for (let k = 1; k < tr.rings.length; k++) { const A = tr.rings[k - 1].poly, B = tr.rings[k].poly; ui_layers.push(A.map((q, i) => [(q[0] + B[i][0]) / 2, (q[1] + B[i][1]) / 2]), B); }
      const ui_ok = lean <= 25 && ui_layers.every((L) => perimeters(L, w) === 1);
      if (lean <= 25 && !ui_ok) stat.taper_blocked = (stat.taper_blocked || 0) + 1;
      // what the UI lets through: no layer crosses itself; the mesh cuts below check the slicer
      if (ui_ok) for (const [f, L] of ui_layers.entries()) {
        if (self_intersections(L).length) { bad = `layer ${f} crosses`; break; }
      }
      if (bad) { fails.push({ it, why: 'taper: ' + bad, sx, sy }); if (process.env.DUMP_T) (await import('fs')).writeFileSync(process.env.DUMP_T + it + '.json', JSON.stringify({ pitch, kx, ky, w, fillet, cells, sx, sy, c })); continue; }
      mres = tr;
      stat.taper = (stat.taper || 0) + 1;
    }
  }
  // the wall must stand on the floor: area of (base loop - rounded floor) ~ 0
  {
    const fl = light ? outline : res;
    const K = 1e4, path = (r) => r.map(([x, y]) => ({ X: Math.round(x * K), Y: Math.round(y * K) }));
    const rings = chain_rings(fl.boundary).map((r) => round_ring(r.map((v) => fl.verts[v]), mres.corner_r));
    const cl = new C.Clipper(), sol = new C.Paths();
    cl.AddPath(path(mres.poly), C.PolyType.ptSubject, true);
    for (const r of rings) cl.AddPath(path(r), C.PolyType.ptClip, true);
    cl.Execute(C.ClipType.ctDifference, sol, C.PolyFillType.pftNonZero, C.PolyFillType.pftNonZero);
    // a sliver along the outline is fine; report area per mm of outline
    const out = sol.reduce((a, p) => a + Math.abs(C.Clipper.Area(p)), 0) / K / K;
    const worst = Math.max(0, ...sol.map((p) => { const xs = p.map((q) => q.X / K), ys = p.map((q) => q.Y / K); return Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)); }));
    stat.max_overhang = Math.max(stat.max_overhang || 0, worst);
    if (worst > 0.05) { fails.push({ it, why: `wall outside the floor: ${worst.toFixed(3)} mm`, out }); continue; }
  }
  try {
    const floor = light ? outline : undefined;
    const M = build_mesh(mres, { height: hz, base: 0.4, floor });
    const ch = check_manifold(M);
    if (ch.bad_edges || ch.volume <= 0) { fails.push({ it, why: 'mesh not manifold', ...ch }); continue; }
    // tapered walls: cut the mesh itself like a slicer (the triangles, not the ideal walls)
    if (mres !== res) {
      let bad = null;
      for (let k = 0; k < 3 && !bad; k++) {
        const z = 0.4 + ((hz - 0.4) * (k + 0.2 + 0.6 * rnd2())) / 3;
        // the triangles must not close a slit (slice closing radius): w = 0 skips the thin-part
        // removal, which the checks of the ideal layers above cover. Fine scale: many short edges.
        const n = slicer_loops(C, mesh_section(M, z), 0, 1e6);
        if (n !== 1) { bad = `mesh cut at z ${z.toFixed(2)} splits into ${n}`; if (process.env.DUMP_M) (await import('fs')).writeFileSync(process.env.DUMP_M + it + '.json', JSON.stringify({ sec: mesh_section(M, z), poly: mres.poly, top: mres.poly_top, z, w, hz })); if (process.env.DUMP_M) (await import('fs')).writeFileSync(process.env.DUMP_M + it + '.stl', Buffer.from(to_stl(M))); }
      }
      if (bad) { fails.push({ it, why: 'taper: ' + bad }); continue; }
    }
  } catch (e) { fails.push({ it, why: 'mesh error: ' + e.message }); continue; }
  if (mode === 2) stat.nou_uturns += res.uturns;
  mode === 2 ? stat.nou_ok++ : light ? stat.light_ok++ : stat.ok++;
}

// regression: two cells of one group touch a third cell (degree-2 vertex)
{
  const cells = [];
  for (let r = 0; r < 4; r++) for (let c = 0; c < 5; c++) if (!(r % 2 && c === 4)) cells.push({ r, c, group: ['0,0', '0,1', '1,0'].includes(r + ',' + c) ? 1 : null });
  const res = build_loop({ pitch: 31.75, cells }, { gap: 0.127, neck: neck_auto(0.45), rib: neck_auto(0.45) });
  if (res.errors.length || perimeters(res.poly, 0.45) !== 1) fails.push({ it: 'regression degree-2', why: 'failed' });
}

// light walls on large full grids (many hollow cells), several line widths and stretch
for (const [rows, cols, w, kx, ky] of [[1, 3, 0.45, 1, 1], [2, 4, 0.45, 1, 1], [2, 4, 1.0, 1, 0.9], [4, 5, 0.45, 1, 1], [3, 3, 0.8, 1, 1], [10, 12, 0.45, 1, 1], [8, 8, 1.0, 1, 1], [12, 6, 0.6, 1, 0.8], [6, 15, 0.8, 1, 1.25]]) {
  const all = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) all.push({ r, c, group: null });
  for (const mode of ['light', 'no-uturn']) {
  const hollow = mode === 'light' ? pick_hollow(all) : pick_no_uturns({ pitch: 30, cells: all, kx, ky });
  const cells = all.map((x) => ({ ...x, hollow: hollow.has(x.r + ',' + x.c) }));
  const res = build_loop({ pitch: 30, cells, kx, ky }, { gap: 0.127, neck: neck_auto(w), rib: neck_auto(w), fillet: 1.0 });
  const tag = `${mode} ${rows}x${cols} w=${w}`;
  if (res.errors.length) { fails.push({ it: tag, why: res.errors.join(',') }); continue; }
  if (perimeters(res.poly, w) !== 1) fails.push({ it: tag, why: 'perimeter splits' });
  const ch = check_manifold(build_mesh(res, { height: 20, base: 0.4, floor: build_outline({ pitch: 30, cells: all, kx, ky }) }));
  if (ch.bad_edges || ch.volume <= 0) fails.push({ it: tag, why: 'mesh not manifold' });
  stat[mode + '_' + rows + 'x' + cols] = `${hollow.size} hollow, ${res.uturns} U`;
  }
}

dump();
if (process.env.DUMP_ALL) (await import('fs')).writeFileSync(process.env.DUMP_ALL, JSON.stringify(globalThis.dumped || []));
console.log(stat);
if (fails.length) { console.error('FAIL', fails.slice(0, 10)); process.exit(1); }
console.log('all checks passed');
