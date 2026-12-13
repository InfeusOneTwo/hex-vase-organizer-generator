// 3D mesh: base plate (full outline) + loop prism above it.
// Result is one closed manifold shell.
import earcut from 'earcut';

// chain directed boundary edges [a, b] into closed rings of vertex indices
export function chain_rings(boundary) {
  const next = new Map();
  for (const [a, b] of boundary) next.set(a, b);
  const seen = new Set(), rings = [];
  for (const [a] of boundary) {
    if (seen.has(a)) continue;
    const ring = [];
    let v = a;
    while (!seen.has(v)) { seen.add(v); ring.push(v); v = next.get(v); }
    rings.push(ring);
  }
  return rings;
}

// Round the corners of a floor ring (outer ring or hole) like the wall corners above them.
// The ring has the floor on its left side (outer ring CCW, holes CW).
// corners: [{p, r, convex}] from build_loop (corner_r): floor radius per corner, convex for
// the floor. A wall corner lies within ~0.1 mm of its outline corner.
export function round_ring(pts, corners) {
  if (!corners || !corners.length) return pts;
  const n = pts.length, out = [];
  for (let i = 0; i < n; i++) {
    const P = pts[i], A = pts[(i + n - 1) % n], B = pts[(i + 1) % n];
    const ax = A[0] - P[0], ay = A[1] - P[1], bx = B[0] - P[0], by = B[1] - P[1];
    const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    const cross = -ax * by + ay * bx;
    const convex = cross > 0; // left turn: convex for the floor
    const c = corners.find((q) => (q.convex ?? true) === convex && Math.hypot(q.p[0] - P[0], q.p[1] - P[1]) < 0.5);
    if (!c || la < 1e-9 || lb < 1e-9) { out.push(P); continue; }
    const ux = ax / la, uy = ay / la, vx = bx / lb, vy = by / lb;
    const ang = Math.acos(Math.max(-1, Math.min(1, ux * vx + uy * vy))), turn = Math.PI - ang;
    const t = Math.min(c.r * Math.tan(turn / 2), 0.45 * Math.min(la, lb)), rr = t / Math.tan(turn / 2);
    if (t < 0.02) { out.push(P); continue; }
    let mx = ux + vx, my = uy + vy; const ml = Math.hypot(mx, my); mx /= ml; my /= ml;
    const d = rr / Math.sin(ang / 2), cx = P[0] + mx * d, cy = P[1] + my * d;
    const a1 = Math.atan2(P[1] + uy * t - cy, P[0] + ux * t - cx);
    let da = Math.atan2(P[1] + vy * t - cy, P[0] + vx * t - cx) - a1;
    while (da > Math.PI) da -= 2 * Math.PI;
    while (da < -Math.PI) da += 2 * Math.PI;
    const k = Math.max(2, Math.ceil(turn / (Math.PI / 12)));
    for (let j = 0; j <= k; j++) out.push([cx + rr * Math.cos(a1 + (da * j) / k), cy + rr * Math.sin(a1 + (da * j) / k)]);
  }
  return out;
}

const signed_area = (pts) => {
  let s = 0;
  for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; s += p[0] * q[1] - q[0] * p[1]; }
  return s / 2;
};

// res: output of build_loop (or build_loop_taper: res.poly_top is the loop at the top)
// opts: height, base (mm), floor (outline)
export function build_mesh(res, opts) {
  const { height, base } = opts;
  const pos = [];   // flat xyz
  const tri = [];   // vertex index triples
  const add_ring = (pts, z) => { const i0 = pos.length / 3; for (const p of pts) pos.push(p[0], p[1], z); return i0; };

  // outline rings: outer has positive area, holes negative.
  // opts.floor (from build_outline) gives the floor outline when it differs from
  // the loop cells (hollow cells have a floor but are outside the loop).
  const fl = opts.floor ?? res;
  const rings = chain_rings(fl.boundary).map((r) => r.map((v) => fl.verts[v]));
  const outer = rings.filter((r) => signed_area(r) > 0).map((r) => round_ring(r, res.corner_r));
  const holes = rings.filter((r) => signed_area(r) < 0).map((r) => round_ring(r, res.corner_r));
  if (outer.length !== 1) throw new Error('Outline must be one piece');
  // layers of the loop: base and top, or more (tapered walls: res.rings, f from 0 to 1)
  let fr = res.rings ? res.rings.map((r) => r.f) : [0, 1];
  let lay = res.rings ? res.rings.map((r) => r.poly.slice()) : [res.poly.slice(), (res.poly_top || res.poly).slice()];
  if (signed_area(lay[0]) < 0) lay.forEach((P) => P.reverse());
  if (res.poly_top) {
    // tapered walls: split long edges (same fractions in all layers). The twist of a wall
    // quad grows with the edge length; short edges keep the triangles close to the ideal wall.
    const out = lay.map(() => []);
    for (let i = 0, n = lay[0].length; i < n; i++) {
      const j = (i + 1) % n;
      const m = Math.max(1, Math.ceil(Math.max(...lay.map((P) => Math.hypot(P[j][0] - P[i][0], P[j][1] - P[i][1]))) / 1.0));
      for (let k = 0; k < m; k++) lay.forEach((P, l) => out[l].push([P[i][0] + (P[j][0] - P[i][0]) * (k / m), P[i][1] + (P[j][1] - P[i][1]) * (k / m)]));
    }
    lay = out;
  }
  const loop = lay[0], loop_top = lay[lay.length - 1];

  // vertex rings (tapered walls: the loop at the top differs from the loop at the base)
  const o0 = add_ring(outer[0], 0), o1 = add_ring(outer[0], base);
  const h0 = holes.map((h) => add_ring(h, 0)), h1 = holes.map((h) => add_ring(h, base));
  const l0 = add_ring(loop, base), l1 = add_ring(loop_top, height);

  // side walls between two rings with the same point order; outward for CCW ring
  const wall = (lo, hi, n) => {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      tri.push(lo + i, lo + j, hi + j, lo + i, hi + j, hi + i);
    }
  };
  wall(o0, o1, outer[0].length);
  // hole rings are CW, so the same rule points the normals into the hole (outward from solid)
  holes.forEach((h, k) => wall(h0[k], h1[k], h.length));
  // Tapered walls: a quad between a base edge and a top edge that are not parallel is twisted.
  // A slicer cuts its two triangles, not the straight lines between base and top: in a band of
  // twist d (change of the edge vector across the edge) the cut leaves the straight line by up
  // to d/4, to one side or the other, set by the diagonal. A slit has its two lanes in opposite
  // directions, so with the same rule for both its width changes by d/2 (a real print: 0.127 mm
  // slit closed at mid band). So: (1) split long edges (above), (2) take the diagonal that moves
  // the cut into the solid (slits get wider, not narrower), (3) add rings until d/4 < 0.002 mm.
  // rings until d/4 < 2 µm between two layers
  const bands_for = (P, Q) => {
    let tw = 0;
    for (let i = 0, n = P.length; i < n; i++) {
      const j = (i + 1) % n, ex = P[j][0] - P[i][0], ey = P[j][1] - P[i][1], el = Math.hypot(ex, ey);
      if (el < 1e-9) continue;
      const dx = Q[j][0] - Q[i][0] - ex, dy = Q[j][1] - Q[i][1] - ey;
      tw = Math.max(tw, Math.abs(dx * ey - dy * ex) / el);
    }
    return Math.min(100, Math.max(1, Math.ceil(tw / 4 / 0.002)));
  };
  // wall band between two rings: diagonal into the solid (solid is left of i -> j on a CCW loop)
  const band = (lo, hi, plo, phi) => {
    const n = plo.length;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ex = plo[j][0] - plo[i][0], ey = plo[j][1] - plo[i][1];
      const dx = phi[j][0] - phi[i][0] - ex, dy = phi[j][1] - phi[i][1] - ey;
      // diagonal lo_i - hi_j moves the mid cut by (dx, dy) / 4; the left normal is (-ey, ex)
      if (-ey * dx + ex * dy >= 0) tri.push(lo + i, lo + j, hi + j, lo + i, hi + j, hi + i);
      else tri.push(lo + i, lo + j, hi + i, lo + j, hi + j, hi + i);
    }
  };
  let lo_ring = l0;
  for (let l = 1; l < lay.length; l++) {
    const P = lay[l - 1], Q = lay[l], nb = res.poly_top ? bands_for(P, Q) : 1;
    let lo_pts = P;
    for (let k = 1; k <= nb; k++) {
      const g = k / nb, pts = k === nb ? Q : P.map((p, i) => [p[0] + (Q[i][0] - p[0]) * g, p[1] + (Q[i][1] - p[1]) * g]);
      const z = base + (height - base) * (fr[l - 1] + (fr[l] - fr[l - 1]) * g);
      const hi_ring = l === lay.length - 1 && k === nb ? l1 : add_ring(pts, z);
      band(lo_ring, hi_ring, lo_pts, pts);
      lo_ring = hi_ring; lo_pts = pts;
    }
  }


  // cap: polygon with holes; ring_ids = list of [start index, count, pts]
  const cap = (rings_in, up) => {
    const flat = [], hole_idx = [], map = [];
    rings_in.forEach(([i0, pts], k) => {
      if (k > 0) hole_idx.push(flat.length / 2);
      // tiny deterministic jitter: earcut breaks on hole bridges through collinear points
      pts.forEach((p, i) => { const j = map.length; flat.push(p[0] + 1e-5 * Math.sin(j * 12.9898), p[1] + 1e-5 * Math.sin(j * 78.233)); map.push(i0 + i); });
    });
    const t = earcut(flat, hole_idx);
    // earcut keeps one winding for all triangles; check it on the sum (slivers can have zero area)
    let sum = 0;
    for (let i = 0; i < t.length; i += 3) {
      const a = t[i], b = t[i + 1], c = t[i + 2];
      sum += (flat[2 * b] - flat[2 * a]) * (flat[2 * c + 1] - flat[2 * a + 1]) - (flat[2 * b + 1] - flat[2 * a + 1]) * (flat[2 * c] - flat[2 * a]);
    }
    const flip = (sum > 0) !== up;
    for (let i = 0; i < t.length; i += 3) {
      if (flip) tri.push(map[t[i]], map[t[i + 2]], map[t[i + 1]]);
      else tri.push(map[t[i]], map[t[i + 1]], map[t[i + 2]]);
    }
  };
  // bottom z=0: outline with holes, normal down
  cap([[o0, outer[0]], ...holes.map((h, k) => [h0[k], h])], false);
  // base top z=base: outline minus loop interior (loop and outline holes are holes), normal up
  cap([[o1, outer[0]], [l0, loop], ...holes.map((h, k) => [h1[k], h])], true);
  // top z=height: loop, normal up
  cap([[l1, loop_top]], true);

  // drop zero-area triangles that no neighbour uses (earcut slivers between collinear points)
  const used = new Set();
  for (let i = 0; i < tri.length; i += 3) for (let k = 0; k < 3; k++) used.add(tri[i + k] + '_' + tri[i + (k + 1) % 3]);
  const keep = [];
  for (let i = 0; i < tri.length; i += 3) {
    const a = tri[i], b = tri[i + 1], c = tri[i + 2];
    const ux = pos[3 * b] - pos[3 * a], uy = pos[3 * b + 1] - pos[3 * a + 1], uz = pos[3 * b + 2] - pos[3 * a + 2];
    const wx = pos[3 * c] - pos[3 * a], wy = pos[3 * c + 1] - pos[3 * a + 1], wz = pos[3 * c + 2] - pos[3 * a + 2];
    const area = Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx);
    const lonely = !used.has(b + '_' + a) && !used.has(c + '_' + b) && !used.has(a + '_' + c);
    if (area < 1e-7 * Math.hypot(ux, uy, uz) * Math.hypot(wx, wy, wz) && lonely) continue;
    keep.push(a, b, c);
  }
  return { pos: new Float32Array(pos), tri: new Uint32Array(keep) };
}

export function to_stl(mesh) {
  const n = mesh.tri.length / 3;
  const buf = new ArrayBuffer(84 + n * 50), dv = new DataView(buf);
  const hdr = 'hex vase organizer';
  for (let i = 0; i < hdr.length; i++) dv.setUint8(i, hdr.charCodeAt(i));
  dv.setUint32(80, n, true);
  const P = mesh.pos;
  for (let t = 0; t < n; t++) {
    const o = 84 + t * 50;
    const ids = [mesh.tri[3 * t], mesh.tri[3 * t + 1], mesh.tri[3 * t + 2]];
    const v = ids.map((i) => [P[3 * i], P[3 * i + 1], P[3 * i + 2]]);
    const ux = v[1][0] - v[0][0], uy = v[1][1] - v[0][1], uz = v[1][2] - v[0][2];
    const wx = v[2][0] - v[0][0], wy = v[2][1] - v[0][1], wz = v[2][2] - v[0][2];
    let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const L = Math.hypot(nx, ny, nz) || 1;
    dv.setFloat32(o, nx / L, true); dv.setFloat32(o + 4, ny / L, true); dv.setFloat32(o + 8, nz / L, true);
    v.forEach((p, k) => { dv.setFloat32(o + 12 + 12 * k, p[0], true); dv.setFloat32(o + 16 + 12 * k, p[1], true); dv.setFloat32(o + 20 + 12 * k, p[2], true); });
  }
  return buf;
}

// manifold check: each directed edge once, and its reverse once
export function check_manifold(mesh) {
  const cnt = new Map();
  const T = mesh.tri;
  for (let i = 0; i < T.length; i += 3) for (let k = 0; k < 3; k++) {
    const a = T[i + k], b = T[i + (k + 1) % 3];
    const key = a + '_' + b; cnt.set(key, (cnt.get(key) || 0) + 1);
  }
  let bad = 0;
  for (const [key, c] of cnt) { const [a, b] = key.split('_'); if (c !== 1 || cnt.get(b + '_' + a) !== 1) bad++; }
  // signed volume
  let vol = 0; const P = mesh.pos;
  for (let i = 0; i < T.length; i += 3) {
    const a = 3 * T[i], b = 3 * T[i + 1], c = 3 * T[i + 2];
    vol += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
  }
  return { bad_edges: bad, volume: vol, triangles: T.length / 3 };
}
