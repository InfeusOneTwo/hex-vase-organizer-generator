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

// ---------- graph ----------
function build_graph(params) {
  const { pitch, cells } = params;
  const kx = params.kx ?? 1, ky = params.ky ?? 1; // stretch to fit a box
  const verts = [];           // [x, y]
  const vkey = new Map();
  const get_v = (p) => {
    const k = Math.round(p[0] * 1e4) + ',' + Math.round(p[1] * 1e4);
    if (!vkey.has(k)) { vkey.set(k, verts.length); verts.push(p); }
    return vkey.get(k);
  };
  const ekey = new Map();
  const edges = [];           // {a, b, left, right} faces: cell index or -1 (outer)
  cells.forEach((cell, ci) => {
    const pts = cell_corners(cell.r, cell.c, pitch).map(([x, y]) => [x * kx, y * ky]);
    for (let k = 0; k < 6; k++) {
      const u = get_v(pts[k]), w = get_v(pts[(k + 1) % 6]);
      const k2 = u < w ? u + '_' + w : w + '_' + u;
      if (!ekey.has(k2)) { ekey.set(k2, edges.length); edges.push({ a: Math.min(u, w), b: Math.max(u, w), left: -1, right: -1 }); }
      const e = edges[ekey.get(k2)];
      // cell is on the left of directed edge u->w (CCW order)
      if (u === e.a) e.left = ci; else e.right = ci;
    }
  });
  return { verts, edges };
}

// ---------- main ----------
// opts: gap (slit width, mm)
export function build_loop(params, opts = {}) {
  const gap = opts.gap ?? 0.127;
  const neck = opts.neck ?? 1.0;
  const errors = [];
  const { cells } = params;
  if (!cells.length) return { errors: ['no_cells'] };

  // group = merged compartments
  const gkey = new Map();
  const group_of = cells.map((c, i) => {
    if (c.group == null) return 'solo' + i;
    return 'g' + c.group;
  });

  const g = build_graph(params);
  // drop walls inside one group
  const edges = g.edges.filter((e) => !(e.left >= 0 && e.right >= 0 && group_of[e.left] === group_of[e.right]));
  const verts = g.verts;

  // incident edges per vertex, sorted CCW by outgoing angle
  const inc = verts.map(() => []);
  edges.forEach((e, ei) => {
    for (const [v, w] of [[e.a, e.b], [e.b, e.a]]) {
      const ang = Math.atan2(verts[w][1] - verts[v][1], verts[w][0] - verts[v][0]);
      // faces relative to outgoing direction v->w
      const left = v === e.a ? e.left : e.right;
      const right = v === e.a ? e.right : e.left;
      inc[v].push({ ei, w, ang, left, right });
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

  // lanes: id = ei*2 + side (0 = left of a->b, 1 = right)
  const lane_face = (ei, side) => (side === 0 ? edges[ei].left : edges[ei].right);
  // lane-end key: lane*2 + (0 at a, 1 at b)
  const end_key = (lane, v) => lane * 2 + (v === edges[lane >> 1].a ? 0 : 1);
  // side of edge ei that is "left/right" of outgoing direction from v
  const side_of = (ei, v, rel) => {
    const at_a = v === edges[ei].a;
    // rel: 'left' or 'right' relative to outgoing direction from v
    if (rel === 'left') return at_a ? 0 : 1;
    return at_a ? 1 : 0;
  };

  // per vertex: cyclic list of lane ends (only cell sides)
  const ring = verts.map((_, v) => {
    const out = [];
    for (const it of inc[v]) {
      if (it.right >= 0) out.push({ ei: it.ei, lane: it.ei * 2 + side_of(it.ei, v, 'right'), face: it.right });
      if (it.left >= 0) out.push({ ei: it.ei, lane: it.ei * 2 + side_of(it.ei, v, 'left'), face: it.left });
    }
    return out;
  });

  // default pairing: corners (consecutive ends with same face, across edges)
  const pair = new Map();
  ring.forEach((lst, v) => {
    const n = lst.length;
    for (let i = 0; i < n; i++) {
      const a = lst[i], b = lst[(i + 1) % n];
      if (a.ei !== b.ei && group_of[a.face] === group_of[b.face]) {
        pair.set(end_key(a.lane, v), end_key(b.lane, v));
        pair.set(end_key(b.lane, v), end_key(a.lane, v));
      }
    }
  });

  // trace loops
  const trace = () => {
    const loop_of = new Map(); // lane -> loop id
    let n = 0;
    for (let lane = 0; lane < edges.length * 2; lane++) {
      if (lane_face(lane >> 1, lane & 1) < 0 || loop_of.has(lane)) continue;
      let cur = lane, start_end = lane * 2; // start at a
      let guard = 0;
      while (!loop_of.has(cur)) {
        loop_of.set(cur, n);
        const other_end = start_end ^ 1;
        const nxt = pair.get(other_end);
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
  const groups = new Set(group_of);
  if (t0.n !== groups.size) errors.push('island');

  // merge loops along a spanning tree; one switch per vertex
  const uf = make_uf(t0.n);
  const used = new Set();
  const merges = [];
  // order: internal edges, sorted by y then x of midpoint (stable look)
  const internal = edges.map((e, ei) => ei).filter((ei) => edges[ei].left >= 0 && edges[ei].right >= 0);
  internal.sort((p, q) => {
    const mp = (ei) => [(verts[edges[ei].a][0] + verts[edges[ei].b][0]) / 2, (verts[edges[ei].a][1] + verts[edges[ei].b][1]) / 2];
    const [px, py] = mp(p), [qx, qy] = mp(q);
    return Math.abs(py - qy) > 1e-6 ? qy - py : px - qx;
  });
  for (const ei of internal) {
    const la = t0.loop_of.get(ei * 2), lb = t0.loop_of.get(ei * 2 + 1);
    if (uf.find(la) === uf.find(lb)) continue;
    // prefer the lower vertex (slit opens upward in preview) - just try both
    let done = false;
    for (const v of [edges[ei].a, edges[ei].b]) {
      if (used.has(v)) continue;
      const lst = ring[v], n = lst.length;
      const i = lst.findIndex((x) => x.ei === ei);
      if (i < 0 || lst[(i + 1) % n].ei !== ei) continue;
      const e_r = lst[i], e_l = lst[(i + 1) % n];
      const k_r = end_key(e_r.lane, v), k_l = end_key(e_l.lane, v);
      const p_r = pair.get(k_r), p_l = pair.get(k_l);
      if (p_r === undefined || p_l === undefined) continue;
      pair.set(k_r, k_l); pair.set(k_l, k_r);
      pair.set(p_r, p_l); pair.set(p_l, p_r);
      used.add(v); uf.unite(la, lb); merges.push({ ei, v }); done = true; break;
    }
  }
  const t1 = trace();
  if (t1.n !== 1) errors.push('multi_loops');

  // ---------- geometry ----------
  const h = gap / 2;
  const lane_line = (lane) => {
    const e = edges[lane >> 1];
    const A = verts[e.a], B = verts[e.b];
    const dx = B[0] - A[0], dy = B[1] - A[1], L = Math.hypot(dx, dy);
    const nx = -dy / L, ny = dx / L, s = (lane & 1) === 0 ? 1 : -1;
    return { p: [A[0] + nx * h * s, A[1] + ny * h * s], d: [dx / L, dy / L], o: [nx * h * s, ny * h * s] };
  };
  const intersect = (l1, l2) => {
    const det = l1.d[0] * l2.d[1] - l1.d[1] * l2.d[0];
    if (Math.abs(det) < 1e-9) return null;
    const rx = l2.p[0] - l1.p[0], ry = l2.p[1] - l1.p[1];
    const t = (rx * l2.d[1] - ry * l2.d[0]) / det;
    return [l1.p[0] + l1.d[0] * t, l1.p[1] + l1.d[1] * t];
  };
  const vert_of_end = (k) => { const e = edges[k >> 2]; return (k & 1) === 0 ? e.a : e.b; };
  const end_point = new Map();
  for (const [k, k2] of pair) {
    if (end_point.has(k)) continue;
    const l1 = k >> 1, l2 = k2 >> 1, v = vert_of_end(k);
    if ((l1 >> 1) !== (l2 >> 1)) {
      const P = intersect(lane_line(l1), lane_line(l2)) ?? verts[v];
      end_point.set(k, P); end_point.set(k2, P);
    } else {
      // U-turn: clip both lanes behind the bridge point at v
      const ei = l1 >> 1, e = edges[ei];
      const w = v === e.a ? e.b : e.a;
      const dx = verts[w][0] - verts[v][0], dy = verts[w][1] - verts[v][1], L = Math.hypot(dx, dy);
      const ux = dx / L, uy = dy / L;
      // neck: solid bridge between this slit end and every other wall at v.
      // It must be wider than the slicer line width, else the perimeter splits.
      let t = gap;
      for (const it of inc[v]) {
        if (it.ei === ei) continue;
        const ex = verts[it.w][0] - verts[v][0], ey = verts[it.w][1] - verts[v][1], el = Math.hypot(ex, ey);
        const cos = (ux * ex + uy * ey) / el, sin_t = Math.abs(ux * ey - uy * ex) / el;
        const both_lanes = edges[it.ei].left >= 0 && edges[it.ei].right >= 0;
        const k0 = end_key(it.ei * 2, v), k1 = end_key(it.ei * 2 + 1, v);
        const other_uturn = both_lanes && pair.get(k0) === k1;
        if (other_uturn) {
          // both walls end here: distance between the two ends
          const half = Math.sqrt(Math.max(0, (1 - cos) / 2)); // sin(theta/2)
          t = Math.max(t, (neck + gap) / (2 * Math.max(0.3, half)));
        } else {
          const s = cos < 0 ? 1 : Math.max(0.3, sin_t);
          t = Math.max(t, (neck + gap) / s);
        }
      }
      if (t > L / 2 - gap) errors.push('too_small');
      for (const kk of [k, k2]) {
        const o = lane_line(kk >> 1).o;
        end_point.set(kk, [verts[v][0] + ux * t + o[0], verts[v][1] + uy * t + o[1]]);
      }
    }
  }

  // ordered polygon
  let poly = [];
  if (t1.n >= 1) {
    let lane = [...t1.loop_of.keys()][0];
    let k = lane * 2; const first = k;
    let guard = 0;
    do {
      const A = end_point.get(k ^ 1);
      poly.push(end_point.get(k), A);
      const nk = pair.get(k ^ 1);
      if ((nk >> 2) === (k >> 2)) {
        // U-turn: round slit end (a square end grows diagonally in the slicer offset)
        const B = end_point.get(nk), v = vert_of_end(nk);
        const cx = (A[0] + B[0]) / 2, cy = (A[1] + B[1]) / 2;
        let dx = verts[v][0] - cx, dy = verts[v][1] - cy; const dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
        const ax = A[0] - cx, ay = A[1] - cy, r = Math.hypot(ax, ay);
        for (let i = 1; i < 8; i++) {
          const f = (Math.PI * i) / 8;
          poly.push([cx + Math.cos(f) * ax + Math.sin(f) * r * dx, cy + Math.cos(f) * ay + Math.sin(f) * r * dy]);
        }
      }
      k = nk;
      if (++guard > 1e6) break;
    } while (k !== first);
    poly = poly.filter((p, i) => { const q = poly[(i + poly.length - 1) % poly.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-7; });
  }

  // outline of all cells (for the base plate): boundary edges
  const boundary = edges.filter((e) => e.left < 0 || e.right < 0).map((e) => (e.left >= 0 ? [e.a, e.b] : [e.b, e.a]));

  return { errors: [...new Set(errors)], poly, verts, edges, boundary, merges, loops: t1.n, group_of };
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
    if (((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0)) && d1 * d2 < 0 && d3 * d4 < 0) hits.push([i, j]);
  }
  return hits;
}
