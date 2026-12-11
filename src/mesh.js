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

const signed_area = (pts) => {
  let s = 0;
  for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; s += p[0] * q[1] - q[0] * p[1]; }
  return s / 2;
};

// res: output of build_loop; opts: height, base (mm)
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
  const outer = rings.filter((r) => signed_area(r) > 0);
  const holes = rings.filter((r) => signed_area(r) < 0);
  if (outer.length !== 1) throw new Error('Outline must be one piece');
  const loop = res.poly.slice();
  if (signed_area(loop) < 0) loop.reverse();

  // vertex rings
  const o0 = add_ring(outer[0], 0), o1 = add_ring(outer[0], base);
  const h0 = holes.map((h) => add_ring(h, 0)), h1 = holes.map((h) => add_ring(h, base));
  const l0 = add_ring(loop, base), l1 = add_ring(loop, height);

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
  wall(l0, l1, loop.length);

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
  cap([[l1, loop]], true);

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
