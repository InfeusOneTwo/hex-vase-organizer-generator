// Hex vase-mode organizer core.
// Builds one closed non-crossing loop that traces all walls:
// inner walls twice (two lanes, fused double wall), outer walls once.

const SQ3 = Math.sqrt(3);

// ---------- union-find ----------
function make_uf(n) {
  const p = Array.from({ length: n }, (_, i) => i);
  const find = (x) => { while (p[x] !== x) { p[x] = p[p[x]]; x = p[x]; } return x; };
  const unite = (a, b) => { a = find(a); b = find(b); if (a === b) return false; p[a] = b; return true; };
  return { find, unite };
}

// ---------- grid ----------
// params: rows, cols, pitch (center-to-center in a row, mm),
// cells: array of {r, c, group} for present cells (group: any key or null)
export function cell_center(r, c, pitch) {
  const big_r = pitch / SQ3;
  return [pitch * (c + 0.5 * (r & 1)), -r * 1.5 * big_r];
}

export function cell_corners(r, c, pitch) {
  const big_r = pitch / SQ3;
  const [cx, cy] = cell_center(r, c, pitch);
  const pts = [];
  // pointy-top hex, CCW from 30 deg
  for (let k = 0; k < 6; k++) {
    const a = (Math.PI / 180) * (30 + 60 * k);
    pts.push([cx + big_r * Math.cos(a), cy + big_r * Math.sin(a)]);
  }
  return pts;
}

// ---------- slicer limits ----------
// PrusaSlicer and OrcaSlicer (classic and Arachne) drop solid parts from the perimeter that are
// thinner than about w + 0.6 (w - 0.21 h) (line width w, layer height h): an offset2 with
// INSET_OVERLAP_TOLERANCE 0.4. Then the loop breaks, and vase mode cannot spiral. With h -> 0
// that is 1.6 w. Necks and ribs must be wider. Tested with PrusaSlicer 2.7 (w 0.45 to 1.0).
export function neck_min(w) { return 1.6 * w; }
export function neck_auto(w) { return 1.6 * w + 0.15; }
// slicer simulation: count the perimeter loops of one layer (must be 1 for vase mode).
// polys: one polygon, or a list of polygons (a mesh section).
// Step 1: slice closing radius 0.049 mm (closes gaps below 0.098 mm, e.g. a slit that got too narrow).
// Step 2: the thin-part removal above.
// K: coordinate scale. Coarse scales (1e4) give false splits on meshes with many short edges
// (round-off spikes in the miter offset): use 1e6 there (like slicers: nanometres; slower).
export function slicer_loops(C, polys, w, K = 1e4, h = 0) {
  if (typeof polys[0][0] === 'number') polys = [polys];
  const off = (paths, d) => { const o = new C.ClipperOffset(2, 0.25 * K), out = new C.Paths(); o.AddPaths(paths, C.JoinType.jtMiter, C.EndType.etClosedPolygon); o.Execute(out, d * K); return out; };
  // like the slicer's resolution (~0.012 mm): drop near-collinear points first
  // (Clipper's miter offset can spike at them and cut a strip that is wide enough)
  const paths = polys.map((poly) => poly.map(([x, y]) => ({ X: Math.round(x * K), Y: Math.round(y * K) })));
  // union first (orientation free), then closing
  const cl = new C.Clipper(), u = new C.Paths();
  cl.AddPaths(paths, C.PolyType.ptSubject, true); cl.Execute(C.ClipType.ctUnion, u, C.PolyFillType.pftNonZero, C.PolyFillType.pftNonZero);
  const closed = off(off(u, 0.049), -0.049);
  const ems = 0.6 * (w - 0.2146 * h); // the slicer's minimum spacing (h: layer height; 0 = worst case)
  return off(off(closed, -(w / 2 + ems / 2)), ems / 2).length;
}

// ---------- dividers ----------
// A cell can have dividers (cell.split):
//   'h0', 'h1', 'h2': one wall from corner m to corner m + 3 (2 parts).
//     h1 is vertical, h0 rises to the right (30 deg), h2 falls to the right (-30 deg).
//   'y0', 'y1': three walls from the centre to corners m, m + 2, m + 4 (3 parts).
//     y0 = Y (stem down), y1 = upside-down Y (stem up).
// Corner k is at 30 + 60 k degrees (see cell_corners). A part is a face of the wall graph.
export const SPLITS = ['h1', 'h0', 'h2', 'y0', 'y1'];
// parts of a cell: lists of corner indices (6 = centre), CCW
export function cell_parts(split) {
  if (split && split[0] === 'h') { const m = +split[1]; return [[m, m + 1, m + 2, m + 3], [m + 3, m + 4, m + 5, m + 6]].map((p) => p.map((k) => k % 6)); }
  if (split && split[0] === 'y') { const m = +split[1]; return [0, 2, 4].map((d) => [6, (m + d) % 6, (m + d + 1) % 6, (m + d + 2) % 6]); }
  return [[0, 1, 2, 3, 4, 5]];
}
// faces of the wall graph: one per cell, or one per part of a cell with dividers.
// A cell with dividers is always solid and never in a group.
export function expand_faces(cells) {
  const faces = [];
  cells.forEach((cell, ci) => {
    const parts = cell_parts(cell.split);
    const sp = parts.length > 1;
    parts.forEach((corners, pi) => faces.push({ ...cell, ci, pi, corners, group: sp ? null : cell.group, hollow: sp ? false : cell.hollow }));
  });
  return faces;
}

// ---------- graph ----------
function build_graph(params) {
  const { pitch } = params;
  const faces = expand_faces(params.cells);
  const kx = params.kx ?? 1, ky = params.ky ?? 1; // stretch to fit a box
  const verts = [];           // [x, y]
  const vkey = new Map();
  const get_v = (p) => {
    const k = Math.round(p[0] * 1e4) + ',' + Math.round(p[1] * 1e4);
    if (!vkey.has(k)) { vkey.set(k, verts.length); verts.push(p); }
    return vkey.get(k);
  };
  const ekey = new Map();
  const edges = [];           // {a, b, left, right} faces: face index or -1 (outer)
  faces.forEach((face, ci) => {
    const hex = cell_corners(face.r, face.c, pitch);
    hex.push(cell_center(face.r, face.c, pitch));
    const pts = face.corners.map((k) => [hex[k][0] * kx, hex[k][1] * ky]);
    const m = pts.length;
    for (let k = 0; k < m; k++) {
      const u = get_v(pts[k]), w = get_v(pts[(k + 1) % m]);
      const k2 = u < w ? u + '_' + w : w + '_' + u;
      if (!ekey.has(k2)) { ekey.set(k2, edges.length); edges.push({ a: Math.min(u, w), b: Math.max(u, w), left: -1, right: -1 }); }
      const e = edges[ekey.get(k2)];
      // face is on the left of directed edge u->w (CCW order)
      if (u === e.a) e.left = ci; else e.right = ci;
    }
  });
  return { verts, edges, faces };
}

// ---------- hollow cells ----------
// Odd rows shift right by half a pitch.
export function cell_neighbors(r, c) {
  const o = r & 1 ? [[-1, 0], [-1, 1], [1, 0], [1, 1]] : [[-1, -1], [-1, 0], [1, -1], [1, 0]];
  return [[0, -1], [0, 1], ...o].map(([dr, dc]) => [r + dr, c + dc]);
}

// Light walls: every third cell is hollow (outside the loop, floor only).
// Walls between a hollow cell and a solid cell print as one line.
// A wall between a hollow cell and the outside is a rib (thin solid strip, two lines).
// A hollow cell needs at least 2 neighbours and must not be in a merged group.
// Two hollow cells never touch: one colour class of the 3-colouring is used.
// Returns a Set of "r,c" keys.
export function pick_hollow(cells) {
  const on = new Set(cells.map((x) => x.r + ',' + x.c));
  const best = [[], [], []];
  for (const x of cells) {
    if (x.group != null || x.split) continue;
    if (cell_neighbors(x.r, x.c).filter(([a, b]) => on.has(a + ',' + b)).length < 2) continue;
    const q = x.c - (x.r - (x.r & 1)) / 2; // axial coordinate
    best[(((q - x.r) % 3) + 3) % 3].push(x.r + ',' + x.c);
  }
  let k = 0;
  for (let i = 1; i < 3; i++) if (best[i].length > best[k].length) k = i;
  return new Set(best[k]);
}

// Outline of a cell set (for the floor): vertices and directed boundary edges.
export function build_outline(params) {
  const g = build_graph(params);
  const boundary = g.edges.filter((e) => e.left < 0 || e.right < 0).map((e) => (e.left >= 0 ? [e.a, e.b] : [e.b, e.a]));
  return { verts: g.verts, boundary };
}

// ---------- fillets ----------
// Round the corners of a closed polygon with radius r (arc tangent to both sides).
// Each fillet uses at most 45 % of the shorter side, so fillets never overlap.
// Tiny sides (round slit ends) and near-straight or hairpin corners stay as they are.
// The radius shrinks where the material is thin: a convex corner keeps at least
// min_solid of solid along its bisector, a reflex corner keeps at least min_void of void.
// allow(P, convex, dir): false keeps the corner sharp. dir: unit bisector into the wedge
// that the arc fills (solid side for convex, void side for reflex corners).
// Strips of constant width (ribs, walls between parallel lanes): a convex corner and the
// reflex corner opposite it get concentric arcs (r and r - width), so the strip keeps its width.
// Phase 1: arc radius for each corner (0 = keep sharp).
// radii.convex[i]: true for a convex corner.
function fillet_radii(poly, r, allow = () => true, min_solid = 0, min_void = 0) {
  const n = poly.length, radii = new Float64Array(n);
  radii.convex = new Uint8Array(n);
  let area2 = 0;
  for (let i = 0; i < n; i++) { const p = poly[i], q = poly[(i + 1) % n]; area2 += p[0] * q[1] - q[0] * p[1]; }
  const ccw = area2 > 0;
  // segment buckets for ray casts
  const cs = 2, grid = new Map();
  const cell_of = (x, y) => Math.floor(x / cs) + ',' + Math.floor(y / cs);
  for (let j = 0; j < n; j++) {
    const p = poly[j], q = poly[(j + 1) % n];
    const x0 = Math.floor(Math.min(p[0], q[0]) / cs), x1 = Math.floor(Math.max(p[0], q[0]) / cs);
    const y0 = Math.floor(Math.min(p[1], q[1]) / cs), y1 = Math.floor(Math.max(p[1], q[1]) / cs);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) { const k = x + ',' + y; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(j); }
  }
  // distance from P along (dx, dy) to the first polygon side (not the two sides at P), max L.
  // hit.v: index of the polygon vertex that the ray hits (or -1).
  const hit = { v: -1 };
  const ray = (P, dx, dy, L, i) => {
    const seen = new Set(); let best = L; hit.v = -1;
    const x0 = Math.floor(Math.min(P[0], P[0] + dx * L) / cs), x1 = Math.floor(Math.max(P[0], P[0] + dx * L) / cs);
    const y0 = Math.floor(Math.min(P[1], P[1] + dy * L) / cs), y1 = Math.floor(Math.max(P[1], P[1] + dy * L) / cs);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (const j of grid.get(x + ',' + y) || []) {
      if (seen.has(j) || j === i || j === (i + n - 1) % n) continue;
      seen.add(j);
      const p = poly[j], q = poly[(j + 1) % n], ex = q[0] - p[0], ey = q[1] - p[1];
      const det = dx * ey - dy * ex;
      if (Math.abs(det) < 1e-12) continue;
      const wx = p[0] - P[0], wy = p[1] - P[1];
      const t = (wx * ey - wy * ex) / det, u = (wx * dy - wy * dx) / det;
      // small tolerance: the bisector often passes exactly through a vertex
      if (t > 1e-9 && t < best && u >= -1e-6 && u <= 1 + 1e-6) {
        best = t;
        const L2 = Math.hypot(ex, ey);
        hit.v = u * L2 < 1e-3 ? j : (1 - u) * L2 < 1e-3 ? (j + 1) % n : -1;
      }
    }
    return best;
  };
  // arc of radius rr at corner c: does it keep `keep` from all sides but the corner's own two
  // (and their neighbours), on the side of its centre (the material that the arc bounds)?
  const near = (Q, R, skip) => {
    const out = new Set();
    const x0 = Math.floor((Q[0] - R) / cs), x1 = Math.floor((Q[0] + R) / cs), y0 = Math.floor((Q[1] - R) / cs), y1 = Math.floor((Q[1] + R) / cs);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (const j of grid.get(x + ',' + y) || []) if (!skip.has(j)) out.add(j);
    return out;
  };
  const arc_clear = (c, rr, keep, i) => {
    if (keep <= 0) return true;
    const { P, ux, uy, vx, vy, ang, turn, bx2, by2 } = c;
    const d = rr / Math.sin(ang / 2), cx = P[0] + bx2 * d, cy = P[1] + by2 * d;
    const t = rr * Math.tan(turn / 2);
    const a1 = Math.atan2(P[1] + uy * t - cy, P[0] + ux * t - cx), a2 = Math.atan2(P[1] + vy * t - cy, P[0] + vx * t - cx);
    let da = a2 - a1; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI;
    const skip = new Set([(i + n - 2) % n, (i + n - 1) % n, i, (i + 1) % n]);
    // the corner that the arc cuts off (inside triangle P, T1, T2) must hold no other side
    const T1 = [P[0] + ux * t, P[1] + uy * t], T2 = [P[0] + vx * t, P[1] + vy * t];
    const side = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const tri = [P, T1, T2], sg = Math.sign(side(P, T1, T2));
    const inside = (q) => side(P, T1, q) * sg > 0 && side(T1, T2, q) * sg > 0 && side(T2, P, q) * sg > 0;
    const cross_seg = (a, b, c, d) => side(c, d, a) * side(c, d, b) < 0 && side(a, b, c) * side(a, b, d) < 0;
    for (const j of near(P, t + 0.01, skip)) {
      const p = poly[j], q = poly[(j + 1) % n];
      if (inside(p) || inside(q) || cross_seg(p, q, T1, T2) || cross_seg(p, q, P, T1) || cross_seg(p, q, P, T2)) return false;
    }
    for (let s = 0; s <= 6; s++) {
      const a = a1 + (da * s) / 6, Q = [cx + rr * Math.cos(a), cy + rr * Math.sin(a)];
      const mx = cx - Q[0], my = cy - Q[1]; // towards the centre: the material side
      for (const j of near(Q, keep, skip)) {
        const p = poly[j], q = poly[(j + 1) % n], ex = q[0] - p[0], ey = q[1] - p[1], L2 = ex * ex + ey * ey || 1;
        const tt = Math.max(0, Math.min(1, ((Q[0] - p[0]) * ex + (Q[1] - p[1]) * ey) / L2));
        const sx = p[0] + ex * tt - Q[0], sy = p[1] + ey * tt - Q[1];
        if (sx * mx + sy * my > 0 && Math.hypot(sx, sy) < keep - 1e-6) return false;
      }
    }
    return true;
  };
  const full = new Float64Array(n); // radius before the thin-material limit
  const pair = new Int32Array(n).fill(-1); // convex corner -> reflex corner opposite it on a strip
  const min_turn = Math.PI / 18, max_turn = (Math.PI * 17) / 18; // 10 .. 170 degrees
  for (let i = 0; i < n; i++) {
    const c = corner(poly, i);
    if (!c || c.turn < min_turn || c.turn > max_turn) continue;
    const { P, ux, uy, vx, vy, la, lb, ang, turn, bx2, by2 } = c;
    const cross = -ux * vy + uy * vx; // (P - A) x (B - P)
    const convex = ccw ? cross > 0 : cross < 0;
    radii.convex[i] = convex ? 1 : 0;
    // bisector into the wedge that the arc fills
    if (!allow(P, convex, [bx2, by2])) continue;
    const k_depth = 1 / Math.sin(ang / 2) - 1; // depth of the arc on the bisector per unit radius
    let t = Math.min(r * Math.tan(turn / 2), 0.45 * Math.min(la, lb));
    let rr = t / Math.tan(turn / 2);
    // thin material: limit the depth of the arc. A thin strip that bends by a sharp angle
    // needs more: the slicer offset pushes its inner corner in by (w/2)/sin(ang/2).
    const keep = convex ? min_solid * Math.max(1, (1 + 1 / Math.max(0.2, Math.sin(ang / 2))) / 2) : min_void;
    const room = ray(P, bx2, by2, rr * k_depth + keep + 1, i) - keep;
    if (convex && hit.v >= 0) { pair[i] = hit.v; full[i] = rr; }
    if (rr * k_depth > room) { rr = Math.max(0, room) / k_depth; t = rr * Math.tan(turn / 2); }
    // the bisector is not enough: the whole arc keeps `keep` from every other side on the
    // material side of the arc (convex: solid, reflex: void). Shrink the radius until it does.
    for (let k = 0; k < 12 && t >= 0.02 && !arc_clear(c, rr, keep, i); k++) { rr *= 0.8; t = rr * Math.tan(turn / 2); }
    if (t >= 0.02) radii[i] = rr;
  }
  // concentric arcs on strips: the convex corner gets radius R, the reflex corner opposite it R - w
  // (w = strip width). Only if the reflex corner may take R - w (its own limit from above).
  for (let i = 0; i < n; i++) {
    const j = pair[i];
    if (j < 0 || radii.convex[j] || !(radii[j] > 0)) continue;
    const a = corner(poly, i), b = corner(poly, j);
    if (!a || !b) continue;
    // the sides at j must be parallel to the sides at i, same direction
    const par = (p, q) => p[0] * q[0] + p[1] * q[1] > 0.9999;
    const ok = (par([a.ux, a.uy], [b.ux, b.uy]) && par([a.vx, a.vy], [b.vx, b.vy])) || (par([a.ux, a.uy], [b.vx, b.vy]) && par([a.vx, a.vy], [b.ux, b.uy]));
    if (!ok) continue;
    const w = Math.hypot(b.P[0] - a.P[0], b.P[1] - a.P[1]) * Math.sin(a.ang / 2);
    const R = Math.min(full[i], radii[j] + w);
    if (R - w < 0.02 || R <= radii[i]) continue;
    // nothing else may come into the strip next to the arc (only its own far side, at w)
    if (!arc_clear(a, R, w * 0.99, i)) continue;
    radii[i] = R; radii[j] = R - w;
  }
  return radii;
}

// corner geometry at poly[i] (null if a side has no length)
function corner(poly, i) {
  const n = poly.length, P = poly[i], A = poly[(i + n - 1) % n], B = poly[(i + 1) % n];
  const ax = A[0] - P[0], ay = A[1] - P[1], bx = B[0] - P[0], by = B[1] - P[1];
  const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
  if (la < 1e-9 || lb < 1e-9) return null;
  const ux = ax / la, uy = ay / la, vx = bx / lb, vy = by / lb;
  const ang = Math.acos(Math.max(-1, Math.min(1, ux * vx + uy * vy))); // angle between the two sides
  let bx2 = ux + vx, by2 = uy + vy; const bl = Math.hypot(bx2, by2) || 1; bx2 /= bl; by2 /= bl;
  return { P, ux, uy, vx, vy, la, lb, ang, turn: Math.PI - ang, bx2, by2 };
}

// arc segments for a corner: about 15 degrees each
const arc_segs = (turn) => Math.max(2, Math.ceil(turn / (Math.PI / 12)));

// Phase 2: replace each corner with radius > 0 by an arc of segs[i] segments.
function fillet_apply(poly, radii, segs) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const c = radii[i] > 0 ? corner(poly, i) : null;
    if (!c) { out.push(poly[i]); continue; }
    const { P, ux, uy, vx, vy, ang, turn, bx2, by2 } = c, rr = radii[i];
    const t = rr * Math.tan(turn / 2);
    const d = rr / Math.sin(ang / 2);
    const cx = P[0] + bx2 * d, cy = P[1] + by2 * d;
    const t1 = [P[0] + ux * t, P[1] + uy * t], t2 = [P[0] + vx * t, P[1] + vy * t];
    const a1 = Math.atan2(t1[1] - cy, t1[0] - cx);
    let da = Math.atan2(t2[1] - cy, t2[0] - cx) - a1;
    while (da > Math.PI) da -= 2 * Math.PI;
    while (da < -Math.PI) da += 2 * Math.PI;
    const k = segs ? segs[i] : arc_segs(turn);
    for (let j = 0; j <= k; j++) out.push([cx + rr * Math.cos(a1 + (da * j) / k), cy + rr * Math.sin(a1 + (da * j) / k)]);
  }
  return out;
}


// ---------- main ----------
// Wall kinds:
//   slit   solid | solid   two lanes, void between them (two fused lines)
//   single solid | void    one lane on the solid side (one line)
//   rib    void | void     two lanes, solid strip between them (two fused lines)
// Each vertex is a "void point" (slits pass through) or a "solid point" (ribs
// pass through). A void point pairs lanes around each solid arc, a solid point
// around each void arc. A slit that ends at a solid point, or a rib that ends at a
// void point, gets a 180-degree U-turn. More U-turns join separate loops.
// opts: gap (slit width), neck, rib (rib width), fillet (corner radius), topology_only
export function build_loop(params, opts = {}) {
  const gap = opts.gap ?? 0.127;
  const neck = opts.neck ?? 1.0;
  const rib = opts.rib ?? neck;
  const errors = [];
  const { cells } = params;
  if (!cells.length) return { errors: ['no_cells'] };

  const g = build_graph(params);
  // compartment key per face; hollow cells are void (outside the loop)
  const hollow = g.faces.map((c) => !!c.hollow);
  const comp = g.faces.map((c, i) => (c.group == null ? 'c' + i : 'g' + c.group) + (hollow[i] ? 'v' : 's'));
  const solid = (f) => f >= 0 && !hollow[f];

  const verts = g.verts;
  // drop walls inside one compartment
  const edges = g.edges.filter((e) => !(e.left >= 0 && e.right >= 0 && comp[e.left] === comp[e.right]));
  edges.forEach((e) => {
    const sl = solid(e.left), sr = solid(e.right);
    e.kind = sl && sr ? 'slit' : sl || sr ? 'single' : 'rib';
    // a rib against the outside (or a removed cell) lies inside its hollow cell
    e.rib_in = e.kind === 'rib' && (e.left < 0 || e.right < 0) ? (e.left >= 0 ? e.left : e.right) : -1;
  });
  const two_lanes = (ei) => edges[ei].kind !== 'single';
  const has_lane = (ei, side) => {
    const e = edges[ei];
    return e.kind !== 'single' || solid(side === 0 ? e.left : e.right);
  };

  // incident edges per vertex, sorted CCW by outgoing angle
  const inc = verts.map(() => []);
  edges.forEach((e, ei) => {
    for (const [v, w] of [[e.a, e.b], [e.b, e.a]]) {
      const ang = Math.atan2(verts[w][1] - verts[v][1], verts[w][0] - verts[v][0]);
      inc[v].push({ ei, w, ang });
    }
  });
  inc.forEach((l) => l.sort((p, q) => p.ang - q.ang));

  // wall graph must be connected
  {
    const uf = make_uf(verts.length);
    edges.forEach((e) => uf.unite(e.a, e.b));
    const roots = new Set();
    edges.forEach((e) => roots.add(uf.find(e.a)));
    if (roots.size > 1) errors.push('island');
  }

  // lanes: id = ei*2 + side (0 = left of a->b, 1 = right); lane-end key: lane*2 + (0 at a, 1 at b)
  const end_key = (lane, v) => lane * 2 + (v === edges[lane >> 1].a ? 0 : 1);
  const vert_of_end = (k) => { const e = edges[k >> 2]; return (k & 1) === 0 ? e.a : e.b; };
  const side_of = (ei, v, rel) => {
    const at_a = v === edges[ei].a;
    if (rel === 'left') return at_a ? 0 : 1;
    return at_a ? 1 : 0;
  };

  // per vertex: lane ends in CCW order; solid_ccw: solid material lies CCW of this end
  const ring = verts.map((_, v) => {
    const out = [];
    for (const it of inc[v]) {
      const rib_edge = edges[it.ei].kind === 'rib';
      for (const rel of ['right', 'left']) {
        const side = side_of(it.ei, v, rel);
        if (!has_lane(it.ei, side)) continue;
        out.push({ ei: it.ei, lane: it.ei * 2 + side, solid_ccw: rib_edge ? rel === 'right' : rel === 'left' });
      }
    }
    return out;
  });

  // vertex type: void point unless more ribs than slits end here.
  // A tie where a divider ends can go either way (opts.tie_solid: vertices that are solid).
  // As a void point the rib ends there; as a solid point the divider slit ends there.
  // If a rib or a divider then ends on both sides, it closes a loop of its own: see the search below.
  let conflicts = 0;
  const is_divider = (e) => e.left >= 0 && e.right >= 0 && g.faces[e.left].ci === g.faces[e.right].ci;
  const tie_div = [];
  const vtype = verts.map((_, v) => {
    let ns = 0, nr = 0, nd = 0;
    for (const it of inc[v]) { const e = edges[it.ei], k = e.kind; if (k === 'slit') { ns++; if (is_divider(e)) nd++; } else if (k === 'rib') nr++; }
    if (ns && nr) conflicts++;
    if (nr && nr === ns && nd) { tie_div.push(v); return opts.tie_solid?.has(v) ? 'solid' : 'void'; }
    return nr > ns ? 'solid' : 'void';
  });

  const pair = new Map();
  const link = (k1, k2) => { pair.set(k1, k2); pair.set(k2, k1); };
  ring.forEach((lst, v) => {
    const n = lst.length;
    if (!n) return;
    const want = vtype[v] === 'void'; // void point: pair around solid arcs
    for (let i = 0; i < n; i++) {
      const a = lst[i], b = lst[(i + 1) % n];
      if (a.solid_ccw !== want) continue;
      if (b.solid_ccw === want) { errors.push('internal'); continue; }
      link(end_key(a.lane, v), end_key(b.lane, v));
    }
  });

  // trace loops
  const trace = () => {
    const loop_of = new Map(); // lane -> loop id
    let n = 0;
    for (let lane = 0; lane < edges.length * 2; lane++) {
      if (!has_lane(lane >> 1, lane & 1) || loop_of.has(lane)) continue;
      let cur = lane, start_end = lane * 2;
      let guard = 0;
      while (!loop_of.has(cur)) {
        loop_of.set(cur, n);
        const nxt = pair.get(start_end ^ 1);
        if (nxt === undefined) { errors.push('internal'); return { loop_of, n: -1 }; }
        cur = nxt >> 1; start_end = nxt;
        if (++guard > 1e6) break;
      }
      n++;
    }
    return { loop_of, n };
  };
  const t0 = trace();
  if (t0.n < 0) return { errors };

  // join loops along a spanning tree; one switch per vertex
  let uf = make_uf(t0.n);
  const used = new Set();
  const merges = [];
  const pair0 = new Map(pair);
  const at = (v, ei) => {
    const lst = ring[v], n = lst.length;
    const i = lst.findIndex((x) => x.ei === ei);
    if (i < 0 || n < 3 || lst[(i + 1) % n].ei !== ei) return null;
    return { lst, n, i, k1: end_key(lst[i].lane, v), k2: end_key(lst[(i + 1) % n].lane, v) };
  };
  // uncut: a U-turn becomes a pass-through (removes a U-turn)
  const uncut = (v, ei) => {
    if (used.has(v)) return false;
    const x = at(v, ei); if (!x || pair.get(x.k1) !== x.k2) return false;
    const p = end_key(x.lst[(x.i + x.n - 1) % x.n].lane, v), q = end_key(x.lst[(x.i + 2) % x.n].lane, v);
    if (pair.get(p) !== q) return false;
    const la = t0.loop_of.get(x.lst[x.i].lane), lb = t0.loop_of.get(x.lst[(x.i + x.n - 1) % x.n].lane);
    if (uf.find(la) === uf.find(lb)) return false;
    link(p, x.k1); link(x.k2, q); used.add(v); uf.unite(la, lb); merges.push({ ei, v, uncut: true });
    return true;
  };
  // cut: a pass-through becomes a U-turn (adds a U-turn; two if the partners
  // also belong to one wall, so "clean" cuts are tried first)
  const cut = (v, ei, clean) => {
    if (used.has(v)) return false;
    const x = at(v, ei); if (!x || pair.get(x.k1) === x.k2) return false;
    const p1 = pair.get(x.k1), p2 = pair.get(x.k2);
    if (p1 === undefined || p2 === undefined) return false;
    if (clean && (p1 >> 2) === (p2 >> 2)) return false;
    const la = t0.loop_of.get(x.lst[x.i].lane), lb = t0.loop_of.get(x.lst[(x.i + 1) % x.n].lane);
    if (uf.find(la) === uf.find(lb)) return false;
    link(x.k1, x.k2); link(p1, p2); used.add(v); uf.unite(la, lb); merges.push({ ei, v, cut: true });
    return true;
  };
  const doubles = edges.map((e, ei) => ei).filter(two_lanes);
  const mid_y = (ei) => (verts[edges[ei].a][1] + verts[edges[ei].b][1]) / 2;
  const mid_x = (ei) => (verts[edges[ei].a][0] + verts[edges[ei].b][0]) / 2;
  doubles.sort((p, q) => (edges[p].kind === edges[q].kind ? 0 : edges[p].kind === 'slit' ? -1 : 1) || (Math.abs(mid_y(p) - mid_y(q)) > 1e-6 ? mid_y(q) - mid_y(p) : mid_x(p) - mid_x(q)));
  const join = (order) => {
    for (const ei of order) for (const v of [edges[ei].a, edges[ei].b]) uncut(v, ei);
    for (const clean of [true, false]) for (const ei of order) for (const v of [edges[ei].a, edges[ei].b]) if (cut(v, ei, clean)) break;
    return trace();
  };
  let t1 = join(doubles);
  // the greedy order can use up the vertices that an enclosed part (dividers) needs:
  // try other orders (fixed seed), from the same start
  let seed = 1;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  for (let tries = 0; t1.n !== 1 && t1.n > 0 && tries < 40; tries++) {
    pair.clear(); for (const [k, v] of pair0) pair.set(k, v);
    used.clear(); merges.length = 0; uf = make_uf(t0.n);
    const order = doubles.slice();
    if (tries === 0) order.reverse();
    else for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    t1 = join(order);
  }
  if (t1.n !== 1 && tie_div.length && !opts.tie_solid) {
    // more than one loop: choose the ties at divider ends (greedy, fewest loops)
    const loops_with = (set) => build_loop(params, { ...opts, topology_only: true, tie_solid: set }).loops;
    let best = new Set(), best_n = t1.n;
    for (const start of [new Set(), new Set(tie_div)]) {
      let cur = start, cur_n = loops_with(cur);
      for (;;) {
        if (cur_n === 1) break;
        let pick = null, pick_n = cur_n;
        for (const v of tie_div) {
          const nx = new Set(cur); if (nx.has(v)) nx.delete(v); else nx.add(v);
          const n = loops_with(nx);
          if (n > 0 && n < pick_n) { pick = nx; pick_n = n; }
        }
        if (!pick) break;
        cur = pick; cur_n = pick_n;
      }
      if (cur_n > 0 && cur_n < best_n) { best = cur; best_n = cur_n; }
      if (best_n === 1) break;
    }
    if (best_n === 1) return build_loop(params, { ...opts, tie_solid: best });
  }
  if (t1.n !== 1) errors.push('multi_loops');
  // U-turns: lane ends paired with the other lane of the same wall
  let uturns = 0;
  for (const [k, k2] of pair) if (k < k2 && (k >> 2) === (k2 >> 2)) uturns++;
  const ribs = edges.filter((e) => e.kind === 'rib').length;
  if (opts.topology_only) return { errors: [...new Set(errors)], loops: t1.n, uturns, conflicts, ribs };

  // ---------- geometry ----------
  const h = gap / 2;
  // signed offset of a lane from its wall line, along the left normal of a->b
  const lane_off = (lane) => {
    const e = edges[lane >> 1], side = lane & 1, sgn = side === 0 ? 1 : -1;
    if (e.kind !== 'rib') return sgn * h;
    if (e.rib_in < 0) return sgn * (rib / 2); // between two hollow cells: centred
    const sh = e.left === e.rib_in ? 1 : -1; // inside the hollow cell
    const f = side === 0 ? e.left : e.right;
    return sh * (f === e.rib_in ? h + rib : h);
  };
  const line_at = (ei, off) => {
    const e = edges[ei], A = verts[e.a], B = verts[e.b];
    const dx = B[0] - A[0], dy = B[1] - A[1], L = Math.hypot(dx, dy);
    const nx = -dy / L, ny = dx / L;
    return { p: [A[0] + nx * off, A[1] + ny * off], d: [dx / L, dy / L], o: [nx * off, ny * off] };
  };
  const lane_line = (lane) => line_at(lane >> 1, lane_off(lane));
  const intersect = (l1, l2) => {
    const det = l1.d[0] * l2.d[1] - l1.d[1] * l2.d[0];
    if (Math.abs(det) < 1e-9) return null;
    const rx = l2.p[0] - l1.p[0], ry = l2.p[1] - l1.p[1];
    const t = (rx * l2.d[1] - ry * l2.d[0]) / det;
    return [l1.p[0] + l1.d[0] * t, l1.p[1] + l1.d[1] * t];
  };
  const end_point = new Map();
  for (const [k, k2] of pair) {
    if (end_point.has(k)) continue;
    const l1 = k >> 1, l2 = k2 >> 1, v = vert_of_end(k);
    if ((l1 >> 1) !== (l2 >> 1)) {
      const a1 = lane_line(l1), a2 = lane_line(l2);
      let P = intersect(a1, a2);
      if (!P) {
        // parallel lanes (a divider in line with the next wall): one straight lane goes on,
        // its corner is the foot of the vertex. Two parallel lanes side by side cannot join.
        P = [verts[v][0] + a1.o[0], verts[v][1] + a1.o[1]];
        if (Math.hypot(a2.o[0] - a1.o[0], a2.o[1] - a1.o[1]) > 1e-9) errors.push('internal');
      }
      end_point.set(k, P); end_point.set(k2, P);
      continue;
    }
    const ei = l1 >> 1, e = edges[ei];
    const w = v === e.a ? e.b : e.a;
    const dx = verts[w][0] - verts[v][0], dy = verts[w][1] - verts[v][1], L = Math.hypot(dx, dy);
    const ux = dx / L, uy = dy / L;
    let t = gap;
    if (e.kind === 'rib') {
      // free rib end: flat end, one slit (gap) away from every other lane at v
      for (const it of ring[v]) {
        if (it.ei === ei) continue;
        const ol = lane_line(it.lane);
        const s = Math.max(0.3, Math.abs(ux * ol.d[1] - uy * ol.d[0]));
        for (const ln of [l1, l2]) {
          const P = intersect(lane_line(ln), ol);
          if (!P) continue;
          const proj = (P[0] - verts[v][0]) * ux + (P[1] - verts[v][1]) * uy;
          if (proj < L / 2) t = Math.max(t, proj + gap / s);
        }
      }
    } else {
      // slit end: solid neck between this slit end and every other wall at v.
      // It must be wider than the slicer line width, else the perimeter splits.
      for (const it of inc[v]) {
        if (it.ei === ei) continue;
        const ex = verts[it.w][0] - verts[v][0], ey = verts[it.w][1] - verts[v][1], el = Math.hypot(ex, ey);
        const cos = (ux * ex + uy * ey) / el, sin_t = Math.abs(ux * ey - uy * ex) / el;
        const other_uturn = two_lanes(it.ei) && pair.get(end_key(it.ei * 2, v)) === end_key(it.ei * 2 + 1, v);
        if (other_uturn) {
          const half = Math.sqrt(Math.max(0, (1 - cos) / 2)); // sin(theta/2)
          t = Math.max(t, (neck + gap) / (2 * Math.max(0.3, half)));
        } else {
          const s = cos < 0 ? 1 : Math.max(0.3, sin_t);
          t = Math.max(t, (neck + gap) / s);
        }
      }
      // The two walls next to the slit's back direction (-u) make a notch in front of the neck
      // (single walls: outside or hollow cell; slits: their near lanes). The slicer removes parts
      // thinner than 2 r (r = neck / 2, see neck_min); at a notch of angle a its offset reaches
      // r / sin(a / 2) into the solid. So the neck needs (neck / 2) (1 + 1 / sin(a / 2)):
      // 1.08 neck at 120 deg (regular cells), more for narrow notches (stretched cells).
      const back = Math.atan2(-uy, -ux);
      let cw = null, ccw = null;
      for (const it of inc[v]) {
        if (it.ei === ei || edges[it.ei].kind === 'rib') continue;
        let da = it.ang - back; while (da <= -Math.PI) da += 2 * Math.PI; while (da > Math.PI) da -= 2 * Math.PI;
        if (da > 0 && (ccw === null || da < ccw)) ccw = da;
        if (da < 0 && (cw === null || da > cw)) cw = da;
      }
      if (ccw !== null && cw !== null && ccw - cw < Math.PI) {
        const f = (1 + 1 / Math.max(0.2, Math.sin((ccw - cw) / 2))) / 2;
        t = Math.max(t, gap + neck * f);
      }
    }
    if (t > L / 2 - gap) errors.push('too_small');
    for (const kk of [k, k2]) {
      const o = lane_line(kk >> 1).o;
      end_point.set(kk, [verts[v][0] + ux * t + o[0], verts[v][1] + uy * t + o[1]]);
    }
  }

  // ordered polygon
  let poly = [];
  const corner_r = []; // rounded corners at the outline: the floor gets the same rounding
  let allow = null; // fillet rule (null: no fillets)
  let floor_log = null; // (poly, radii) -> entries for corner_r
  if (t1.n >= 1) {
    const first = [...t1.loop_of.keys()][0] * 2;
    let k = first, guard = 0;
    do {
      const A = end_point.get(k ^ 1);
      poly.push(end_point.get(k), A);
      const nk = pair.get(k ^ 1);
      if ((nk >> 2) === (k >> 2) && edges[k >> 2].kind === 'slit') {
        // round slit end (a square end grows diagonally in the slicer offset)
        const B = end_point.get(nk), v = vert_of_end(nk);
        const cx = (A[0] + B[0]) / 2, cy = (A[1] + B[1]) / 2;
        let ddx = verts[v][0] - cx, ddy = verts[v][1] - cy; const dl = Math.hypot(ddx, ddy) || 1; ddx /= dl; ddy /= dl;
        const ax = A[0] - cx, ay = A[1] - cy, r = Math.hypot(ax, ay);
        for (let i = 1; i < 8; i++) {
          const f = (Math.PI * i) / 8;
          poly.push([cx + Math.cos(f) * ax + Math.sin(f) * r * ddx, cy + Math.cos(f) * ay + Math.sin(f) * r * ddy]);
        }
      }
      k = nk;
      if (++guard > 1e6) break;
    } while (k !== first);
    // round the corners (smoother nozzle path)
    if (opts.fillet > 0) {
      const outline = edges.filter((e) => e.left < 0 || e.right < 0).map((e) => [verts[e.a], verts[e.b]]);
      const near_outline = (P) => outline.some(([A, B]) => {
        const dx = B[0] - A[0], dy = B[1] - A[1], L2 = dx * dx + dy * dy;
        const t = Math.max(0, Math.min(1, ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy) / L2));
        return Math.hypot(P[0] - A[0] - t * dx, P[1] - A[1] - t * dy) < opts.fillet + gap;
      });
      // point on the floor (in a cell, solid or hollow): crossing count over the outline
      const on_floor = (Q) => {
        let inside = false;
        for (const [A, B] of outline) if ((A[1] > Q[1]) !== (B[1] > Q[1]) && Q[0] < A[0] + ((Q[1] - A[1]) * (B[0] - A[0])) / (B[1] - A[1])) inside = !inside;
        return inside;
      };
      // outline vertices: convex if only one cell touches them (an outer corner of the organizer)
      const touch = new Map();
      for (const e of g.edges) for (const v of [e.a, e.b]) { if (!touch.has(v)) touch.set(v, new Set()); for (const f of [e.left, e.right]) if (f >= 0) touch.get(v).add(f); }
      const outline_vid = [...new Set(edges.filter((e) => e.left < 0 || e.right < 0).flatMap((e) => [e.a, e.b]))];
      // the outline vertex next to a loop corner (about 0.1 mm away), or -1
      const outline_vertex = (P) => { for (const v of outline_vid) if (Math.hypot(verts[v][0] - P[0], verts[v][1] - P[1]) < 0.3) return v; return -1; };
      // convex: round inside the organizer and at its outer corners, keep slit mouths and rib ends
      // at the outline sharp (else the outer wall gets a notch and the floor shows in it).
      // reflex: the arc adds material on the void side. Over the floor (slit, hollow cell) it is
      // free. Outside the floor only at a valley of the outline: the floor gets the same rounding.
      allow = (P, convex, dir) => {
        if (convex) {
          const v = outline_vertex(P);
          return v < 0 ? !near_outline(P) : touch.get(v).size === 1;
        }
        if (on_floor([P[0] + dir[0] * 0.2, P[1] + dir[1] * 0.2])) return true;
        return outline_vertex(P) >= 0;
      };
      // corners at the outline for the floor: convex keep r, reflex get r - gap/2
      // (the outer lane is gap/2 inside the outline; concentric arcs)
      floor_log = (pl, radii) => {
        const out = [];
        radii.forEach((r, i) => {
          if (!(r > 0) || outline_vertex(pl[i]) < 0) return;
          const fr = radii.convex[i] ? r : r - gap / 2;
          if (fr > 0.02) out.push({ p: pl[i], r: fr, convex: !!radii.convex[i] });
        });
        return out;
      };
    }
    if (!opts.raw) {
      poly = poly.filter((p, i) => { const q = poly[(i + poly.length - 1) % poly.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-7; });
      if (allow) {
        const radii = fillet_radii(poly, opts.fillet, allow, neck, gap);
        corner_r.push(...floor_log(poly, radii));
        poly = fillet_apply(poly, radii);
        // drop points closer than 1 µm to the previous one (arc joints)
        poly = poly.filter((p, i) => { const q = poly[(i + poly.length - 1) % poly.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-3; });
      }
    }
  }

  // outline of all cells (for the base plate): boundary edges
  const boundary = edges.filter((e) => e.left < 0 || e.right < 0).map((e) => (e.left >= 0 ? [e.a, e.b] : [e.b, e.a]));

  return { errors: [...new Set(errors)], poly, verts, edges, boundary, merges, loops: t1.n, uturns, conflicts, ribs, corner_r, allow, floor_log, neck, gap };
}

// Tapered walls: a loop for the base layer and a loop for the top layer.
// The top layer is the base layer scaled by (sx, sy) and moved by c. It is built
// as a stretched grid, so slits keep their width (gap) and necks keep their
// length at the top too. Both loops have the same points in the same order:
// the mesh joins point i of the base with point i of the top by straight lines.
// top: {sx, sy, c: [cx, cy]}. Result: build_loop result + poly_top.
export function build_loop_taper(params, opts, top) {
  // N + 1 layers from base (f = 0) to top (f = 1), each built as its own stretched grid: slit
  // width and neck stay true at each layer. (Only base and top, with straight lines between them,
  // let a slit close in the middle: the arc ends move along the lanes by different amounts.)
  const N = opts.taper_layers || 6, fr = [];
  for (let k = 0; k <= N; k++) fr.push(k / N);
  const raws = fr.map((f) => build_loop({ ...params, kx: (params.kx || 1) * (1 + (top.sx - 1) * f), ky: (params.ky || 1) * (1 + (top.sy - 1) * f) }, { ...opts, raw: true }));
  const a = raws[0];
  const res = { ...a, errors: [...new Set(raws.flatMap((r) => r.errors))] };
  if (res.errors.length || raws.some((r) => r.loops !== 1)) return res;
  if (raws.some((r) => r.poly.length !== a.poly.length)) { res.errors.push('taper_mismatch'); return res; }
  let L = raws.map((r) => r.poly);
  // drop a point if it repeats the previous one in any layer
  const multi_filter = (L, eps) => {
    const n = L[0].length, keep = [];
    for (let i = 0; i < n; i++) {
      const j = (i + n - 1) % n;
      if (L.every((P) => Math.hypot(P[i][0] - P[j][0], P[i][1] - P[j][1]) > eps)) keep.push(i);
    }
    return L.map((P) => keep.map((i) => P[i]));
  };
  const shift = (P, f) => P.map((p) => [p[0] + top.c[0] * f, p[1] + top.c[1] * f]);
  L = multi_filter(L, 1e-7);
  res.corner_r = [];
  if (a.allow) {
    // the same corners get arcs in all layers: smallest radius, most segments
    const rl = L.map((P, k) => fillet_radii(P, opts.fillet, raws[k].allow, raws[k].neck, raws[k].gap));
    const n = L[0].length, rr = new Float64Array(n), segs = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      rr[i] = Math.min(...rl.map((r) => r[i]));
      if (rr[i] > 0) segs[i] = Math.max(...L.map((P) => arc_segs(corner(P, i).turn)));
    }
    rr.convex = rl[0].convex;
    // each layer, and the straight lines between them, must stay a simple loop: with large arcs
    // at sharp corners they may not. Then halve the arcs (at most 4 times), else no arcs.
    const layers_ok = (F) => F.every((P, k) => {
      const Q = shift(P, fr[k]);
      if (self_intersections(Q).length) return false;
      if (k === 0) return true;
      const R = shift(F[k - 1], fr[k - 1]);
      return !self_intersections(Q.map((q, i) => [(q[0] + R[i][0]) / 2, (q[1] + R[i][1]) / 2])).length;
    });
    let F;
    for (let k = 0; ; k++) {
      F = multi_filter(L.map((P) => fillet_apply(P, rr, segs)), 1e-3);
      if (layers_ok(F) || k === 5) break;
      for (let i = 0; i < rr.length; i++) rr[i] = k === 4 ? 0 : rr[i] / 2;
    }
    res.corner_r = a.floor_log(L[0], rr);
    L = F;
  }
  res.rings = L.map((P, k) => ({ f: fr[k], poly: shift(P, fr[k]) }));
  res.poly = res.rings[0].poly;
  res.poly_top = res.rings[N].poly;
  return res;
}

// ---------- no U-turns ----------
// Fast U-turn estimate for a hollow assignment, without geometry.
// Solid material = solid compartments + ribs. Its pieces form a graph H:
// nodes = solid compartments and solid-point vertices; edges = ribs and
// "compartment touches a solid point". Loops = components + independent cycles.
// U-turns = loops - 1 + vertices where a slit and a rib meet.
// hol: per cell (index in params.cells); the estimate maps it to the faces.
function make_estimator(params) {
  const g = build_graph(params);
  const cells = g.faces, n = cells.length;
  const fc = Int32Array.from(cells.map((f) => (f.split ? -1 : f.ci))); // face -> cell (-1: always solid)
  const hf = new Uint8Array(n);
  const nv = g.verts.length, ne = g.edges.length;
  // flat arrays (the estimate runs many thousand times)
  const ea = new Int32Array(ne), eb = new Int32Array(ne), el = new Int32Array(ne), er = new Int32Array(ne);
  g.edges.forEach((e, i) => { ea[i] = e.a; eb[i] = e.b; el[i] = e.left; er[i] = e.right; });
  const ve_start = new Int32Array(nv + 1), ve = new Int32Array(ne * 2);
  for (let i = 0; i < ne; i++) { ve_start[ea[i] + 1]++; ve_start[eb[i] + 1]++; }
  for (let v = 0; v < nv; v++) ve_start[v + 1] += ve_start[v];
  { const fill = ve_start.slice(0, nv); for (let i = 0; i < ne; i++) { ve[fill[ea[i]]++] = i; ve[fill[eb[i]]++] = i; } }
  const vf_start = new Int32Array(nv + 1), vf_list = [];
  for (let v = 0; v < nv; v++) {
    const f = new Set();
    for (let j = ve_start[v]; j < ve_start[v + 1]; j++) { const i = ve[j]; if (el[i] >= 0) f.add(el[i]); if (er[i] >= 0) f.add(er[i]); }
    vf_list.push(...f); vf_start[v + 1] = vf_list.length;
  }
  const vf = Int32Array.from(vf_list);
  // group id per cell (ungrouped cells get their own id); compartment = first cell of the group
  const gid = new Int32Array(n), comp = new Int32Array(n);
  { const first = new Map(); cells.forEach((c, i) => { const k = c.group == null ? 'c' + i : 'g' + c.group; if (!first.has(k)) first.set(k, i); comp[i] = first.get(k); gid[i] = comp[i]; }); }
  const ek = new Uint8Array(ne), vsolid = new Uint8Array(nv);
  const total = n + nv + ne, parent = new Int32Array(total), used = new Uint8Array(total);
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  return (hol_cells) => {
    for (let i = 0; i < n; i++) hf[i] = fc[i] >= 0 ? hol_cells[fc[i]] : 0;
    const hol = hf;
    let singles = 0, conflicts = 0;
    for (let i = 0; i < ne; i++) {
      const a = el[i], b = er[i];
      if (a >= 0 && b >= 0 && hol[a] === hol[b] && gid[a] === gid[b]) { ek[i] = 0; continue; }
      const sl = a >= 0 && !hol[a], sr = b >= 0 && !hol[b];
      ek[i] = sl && sr ? 1 : sl || sr ? 2 : 3; // 1 slit, 2 single, 3 rib
      if (ek[i] === 2) singles++;
    }
    for (let v = 0; v < nv; v++) {
      let ns = 0, nr = 0;
      for (let j = ve_start[v]; j < ve_start[v + 1]; j++) { const k = ek[ve[j]]; if (k === 1) ns++; else if (k === 3) nr++; }
      if (ns && nr) conflicts++;
      vsolid[v] = nr > ns ? 1 : 0;
    }
    for (let x = 0; x < total; x++) { parent[x] = x; used[x] = 0; }
    let N = 0, E = 0;
    for (let i = 0; i < n; i++) if (!hol[i] && !used[comp[i]]) { used[comp[i]] = 1; N++; }
    for (let v = 0; v < nv; v++) {
      if (!vsolid[v]) continue;
      const x = n + v; used[x] = 1; N++;
      for (let j = vf_start[v]; j < vf_start[v + 1]; j++) {
        const f = vf[j];
        if (hol[f]) continue;
        const ra = find(x), rb = find(comp[f]); if (ra !== rb) parent[ra] = rb; E++;
      }
    }
    for (let i = 0; i < ne; i++) {
      if (ek[i] !== 3) continue;
      const sa = vsolid[ea[i]], sb = vsolid[eb[i]];
      if (sa && sb) { const ra = find(n + ea[i]), rb = find(n + eb[i]); if (ra !== rb) parent[ra] = rb; E++; }
      else if (!sa && !sb) { used[n + nv + i] = 1; N++; } // rib with two free ends: own piece
    }
    let C = 0;
    for (let x = 0; x < total; x++) if (used[x] && find(x) === x) C++;
    return { uturns: C + (E - N + C) - 1 + conflicts, singles };
  };
}

// No U-turns: pick hollow cells so that the solid material is one tree
// (like the original model). Merged groups stay solid. Simulated annealing on
// the fast estimate; ties go to more single-line walls (less plastic).
// Deterministic (fixed seed). Returns a Set of "r,c" keys of hollow cells.
export function pick_no_uturns(params, opts = {}) {
  const cells = params.cells, n = cells.length;
  if (!n) return new Set();
  const est = make_estimator(params);
  const free = [];
  cells.forEach((c, i) => { if (c.group == null && !c.split) free.push(i); });
  const score = (h) => { const r = est(h); return r.uturns * 1000 - r.singles; };
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  // starts: all solid, both row parities, every third cell
  const starts = [];
  starts.push(new Uint8Array(n));
  for (const par of [0, 1]) { const h = new Uint8Array(n); for (const i of free) h[i] = (cells[i].r & 1) === par ? 1 : 0; starts.push(h); }
  { const h = new Uint8Array(n); const hs = pick_hollow(cells); cells.forEach((c, i) => { if (hs.has(c.r + ',' + c.c)) h[i] = 1; }); starts.push(h); }
  let best = starts[0], best_s = score(best);
  for (const h of starts) { const s = score(h); if (s < best_s) { best = h; best_s = s; } }
  if (free.length) {
    const iters = opts.iters ?? Math.min(30000, 4000 + free.length * 250);
    let cur = best.slice(), cur_s = best_s, since = 0;
    for (let it = 0; it < iters; it++) {
      // stop early when there are no U-turns and nothing better came for a while
      if (++since > 2500 + free.length * 20 && best_s < 0) break;
      const temp = 1500 * (1 - it / iters) + 1;
      const i = free[Math.floor(rnd() * free.length)];
      cur[i] ^= 1;
      const s = score(cur);
      if (s <= cur_s || rnd() < Math.exp((cur_s - s) / temp)) {
        cur_s = s;
        if (s < best_s) { best = cur.slice(); best_s = s; since = 0; }
      } else cur[i] ^= 1;
    }
  }
  const out = new Set();
  cells.forEach((c, i) => { if (best[i]) out.add(c.r + ',' + c.c); });
  return out;
}

// ---------- taper ----------
// Walls lean out (positive angle) or in (negative) as the layers rise.
// Each side of the bounding box moves by z * tan(angle); points between move
// proportionally, so the map is affine for each height and all walls stay straight.
// bbox: [x0, x1, y0, y1] at z = 0; deg: {front, back, left, right} in degrees.
// front = -y side (bottom row in the editor), back = +y, left = -x, right = +x.
// Largest wall slope in degrees: shift of each edge across the edge, between two layers.
export function taper_lean(res, dz) {
  let m = 0;
  const rings = res.rings || [{ f: 0, poly: res.poly }, { f: 1, poly: res.poly_top || res.poly }];
  for (let k = 1; k < rings.length; k++) {
    const P = rings[k - 1].poly, Q = rings[k].poly, h = dz * (rings[k].f - rings[k - 1].f);
    if (h <= 0) continue;
    for (let i = 0, n = P.length; i < n; i++) {
      const j = (i + 1) % n, A = P[i], B = P[j], ex = B[0] - A[0], ey = B[1] - A[1], el = Math.hypot(ex, ey);
      if (el < 0.01) continue;
      const dx = (Q[i][0] + Q[j][0] - A[0] - B[0]) / 2, dy = (Q[i][1] + Q[j][1] - A[1] - B[1]) / 2;
      m = Math.max(m, Math.atan(Math.abs(dx * ey - dy * ex) / el / h));
    }
  }
  return (m * 180) / Math.PI;
}

export function make_taper(bbox, deg) {
  const [x0, x1, y0, y1] = bbox, W = x1 - x0, D = y1 - y0;
  const rad = (a) => Math.tan(((a || 0) * Math.PI) / 180);
  const tl = rad(deg.left), tr = rad(deg.right), tf = rad(deg.front), tb = rad(deg.back);
  // shift of a point per mm of height
  const slope = (p) => {
    const u = W > 0 ? (p[0] - x0) / W : 0.5, v = D > 0 ? (p[1] - y0) / D : 0.5;
    return [-tl + (tl + tr) * u, -tf + (tf + tb) * v];
  };
  const xf = (p, z) => { const s = slope(p); return [p[0] + s[0] * z, p[1] + s[1] * z]; };
  const scale_at = (z) => [W > 0 ? 1 + (z * (tl + tr)) / W : 1, D > 0 ? 1 + (z * (tf + tb)) / D : 1];
  // largest wall lean along a closed ring (degrees): |shift . outward normal|
  const max_lean = (ring) => {
    let m = 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
      if (L < 1e-9) continue;
      const s = slope([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
      m = Math.max(m, Math.abs((s[0] * dy - s[1] * dx) / L));
    }
    return (Math.atan(m) * 180) / Math.PI;
  };
  const active = !!(tl || tr || tf || tb);
  return { xf, scale_at, max_lean, active };
}

// ---------- checks ----------
export function poly_area(poly) {
  let s = 0;
  for (let i = 0; i < poly.length; i++) { const p = poly[i], q = poly[(i + 1) % poly.length]; s += p[0] * q[1] - q[0] * p[1]; }
  return s / 2;
}

export function self_intersections(poly) {
  const n = poly.length, hits = [];
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  // bucket grid for speed
  const cell = 2, grid = new Map();
  const segs = [];
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    segs.push([a, b]);
    const x0 = Math.floor(Math.min(a[0], b[0]) / cell), x1 = Math.floor(Math.max(a[0], b[0]) / cell);
    const y0 = Math.floor(Math.min(a[1], b[1]) / cell), y1 = Math.floor(Math.max(a[1], b[1]) / cell);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const k = x + ',' + y; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i);
    }
  }
  const seen = new Set();
  for (const lst of grid.values()) for (let s = 0; s < lst.length; s++) for (let t = s + 1; t < lst.length; t++) {
    const i = lst[s], j = lst[t];
    if (Math.abs(i - j) <= 1 || Math.abs(i - j) === n - 1) continue;
    const key = i * n + j; if (seen.has(key)) continue; seen.add(key);
    const [a, b] = segs[i], [c, d] = segs[j];
    const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d);
    // collinear segments (a divider in line with the next wall) give round-off signs: not a crossing
    const eps = 1e-9 * Math.hypot(b[0] - a[0], b[1] - a[1]) * Math.hypot(d[0] - c[0], d[1] - c[1]);
    if (Math.min(Math.abs(d1), Math.abs(d2), Math.abs(d3), Math.abs(d4)) < eps) continue;
    if (d1 * d2 < 0 && d3 * d4 < 0) hits.push([i, j]);
  }
  return hits;
}
