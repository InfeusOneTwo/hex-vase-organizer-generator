# CLAUDE.md

Project: browser app that generates hexagonal desk organizers as STL for spiral vase mode.
Live app: GitHub Pages of this repository (`index.html` at the root).

## Files

- `src/core.js` – wall graph and single-loop algorithm. No dependencies.
- `src/mesh.js` – STL mesh: floor + extruded loop. Uses `earcut`.
- `src/index.src.html` – user interface. Placeholders `/*CORE*/` and `/*MESH*/`.
- `src/build.py` – builds the single file `index.html`. Run it after every change in `src/`.
- `index.html` – built file. Do not edit it by hand. Commit it together with the sources.
- `tests/stress.mjs` – randomized stress test (`npm test`).

## How the geometry works

- Cells are pointy-top hexagons in offset rows (odd rows shift right by half a pitch).
  Row `r` goes down (`y = -r * 1.5 * R`). Optional stretch `kx`, `ky` (box size mode).
- Every cell is solid in the STL. Every inner wall is a slit of width `gap` (default 0.127 mm).
  The slicer traces both sides of a slit: two fused lines = one double wall. Outer walls are one line.
- **Dividers** (`cell.split`, `cell_parts`, `expand_faces`): `h0`/`h1`/`h2` = one wall from corner m
  to corner m + 3 (2 parts), `y0`/`y1` = three walls from the centre to corners m, m + 2, m + 4 (3 parts).
  Each part is a face of the wall graph (`build_graph` works on faces, not cells). A cell with
  dividers is always solid and never in a group; divider walls are slits. A divider is collinear
  with the third wall at its end vertex: parallel lanes that pair there meet at the foot of the vertex.
- Cells are solid or hollow (hollow = outside the loop, keeps its floor via `build_outline` of all cells).
  Wall kinds: `slit` (solid|solid, two lanes, void between), `single` (solid|hollow or solid|outside,
  one lane), `rib` (hollow|hollow centred, or hollow|outside inside the hollow cell; two lanes, solid between).
- Each vertex is a void point (slits pass through) or a solid point (ribs pass through):
  solid if more ribs than slits end there. A void point pairs lanes around each solid arc,
  a solid point around each void arc. A slit ending at a solid point or a rib ending at a void point
  gets a 180° U-turn automatically.
- Then a spanning tree joins the remaining loops: `uncut` (removes a U-turn) first, then `cut`
  (adds a U-turn; "clean" cuts that add only one U-turn first). One switch per vertex.
  `build_loop` returns `uturns` (count) and `loops` (must be 1).
- Result must be exactly one closed, simple loop. The loop is extruded; a full floor is added below.
- Wall modes (UI): all double = no hollow cells; light = `pick_hollow` (every third cell);
  no U-turns = `pick_no_uturns` (simulated annealing on a fast estimate `make_estimator`:
  U-turns = components + cycles of the solid graph - 1 + slit/rib conflicts; ties prefer more single walls).
  The estimate matches the exact count in ~98 % of cases; the exact count comes from `build_loop`.

## Rules that must stay true

1. **One loop.** `build_loop` must return `loops === 1` for every valid input.
2. **Neck and rib wider than the slicer limit.** The slit ends `neck` before the junction; ribs are
   `neck` wide. PrusaSlicer and OrcaSlicer (classic and Arachne) remove solid parts thinner than about
   w + 0.6 (w − 0.21 h) from the perimeter (offset2 with INSET_OVERLAP_TOLERANCE 0.4): the loop breaks,
   vase mode cannot spiral, the print gets holes and seams. So `neck_min(w) = 1.6 w` (error below) and
   `neck_auto(w) = 1.6 w + 0.15` (UI default). Tested with PrusaSlicer 2.7 CLI for w = 0.45–1.0 mm.
   The old rule (w + 0.25) worked only near w = 0.45 and failed in a real print with w = 0.6.
   `slicer_loops` simulates the slicer (UI and stress test): slice closing radius 0.049 mm (gaps
   below 0.098 mm close), then the thin-part removal; it must give exactly 1 loop. On mesh cuts
   (many short edges) use scale K = 1e6: at 1e4 Clipper's miter offset gives false splits.
3. **Round slit ends.** Slicers offset with miter joins. A square slit end grows diagonally
   (w/2·√2) and can close the neck. Keep the semicircle at each U-turn.
4. **Check the neck against all walls at a vertex**, also at degree-2 vertices where both walls end.
5. **Manifold mesh.** earcut gets a tiny jitter (1e-5 mm) on input points: hole bridges through
   collinear points break it. Zero-area triangles that no neighbour uses are dropped.
6. Merged groups must be connected. A group must not enclose a cell (wall island → error).
   Cells that touch only at a corner cannot happen in a hex grid.
7. Light mode: hollow cells never touch each other, are never in a group, need at least 2 neighbours.
   Merged groups are always solid (all modes). Rib width = neck, wider than the line width.
   Free rib ends are flat, one `gap` from every other lane at the vertex (the region beyond is void);
   slit ends are round with a neck (the region beyond is solid).
8. **Fillets** (`fillet_radii` + `fillet_apply`, UI default 1 mm) round the loop corners after the
   loop is built. The radius shrinks where material is thin: along the corner bisector a convex
   corner keeps at least `neck` of solid, a reflex corner at least `gap` of void (ray cast with a
   small tolerance: the bisector often passes exactly through a vertex). A convex corner with a
   Strips of constant width (ribs of hollow cells): the convex corner and the reflex corner opposite
   it get concentric arcs (R and R − width), so a thin rib takes the full radius.
   Which corners: convex – inside, and at the outline only the outer corners of the organizer
   (slit mouths and rib ends there stay sharp, else the outer wall gets a notch). Reflex – free if
   the arc lies over the floor (slit, hollow cell); outside the floor only at an outline vertex
   (valley). `corner_r` lists the outline corners: `round_ring` rounds the floor rings (outer ring
   and holes) the same way (convex: same radius, reflex: radius − gap/2, concentric), so the wall
   always stands on the floor (stress test checks it). Stress-tested for radii 1–5 mm.
9. **Notches.** The two walls next to a slit end's back direction (single walls or slits) make a
   notch of angle a. The slicer's thin-part removal (radius r = neck/2) reaches r/sin(a/2) into
   it, so the neck is (neck/2)(1 + 1/sin(a/2)): 1.08 neck at 120°, more when stretched. The same
   factor (at least 1) is the solid a sharp convex fillet corner keeps.
11. **Fillet arcs check their whole area**, not only the bisector: the corner that an arc cuts off
   must hold no other side (e.g. a divider's U-turn), and every arc point keeps `keep` from the
   other sides on its material side. Concentric strip pairs check that nothing else enters the strip.
12. **Ties at divider ends.** Where as many ribs as slits end and one slit is a divider, the vertex
   type is free (`opts.tie_solid`). If the default (void) gives more than one loop, a greedy search
   over these vertices picks the types that give one loop. The loop joining also retries other
   edge orders (fixed seed) when the first order leaves loops unjoined.
10. **Tapered walls** (`make_taper`, `build_loop_taper`). The top layer = base layer scaled by
   (sx, sy) and moved by c (each side of the bounding box moves by dz·tan(angle)). Each of N + 1
   layers (`opts.taper_layers`, default 6) is built as its own stretched grid (kx·(1 + (sx − 1)f), …)
   and moved by c·f, so slit width and neck stay true at every layer. A linear blend of base and top
   alone is not enough: with fillets the arc tangent points slide along the lanes at different
   rates, the blended lanes are not parallel and a slit can close at mid height.
   All layers have the same points in the same order (shared fillet radii = min of all layers,
   shared arc segment counts); `res.rings` = [{f, poly}], the mesh joins point i of each layer
   with point i of the next. The floor stays vertical.
   Mesh: a wall quad between non-parallel edges of two layers is twisted (d = change of the edge
   vector across the edge). A slicer cuts its two triangles, which leave the ideal wall by up to
   d/4 at mid band; the two lanes of a slit run in opposite directions, so a slit (0.127 mm) can
   close (real print: Orca seams and holes at mid band). So the mesh (1) splits tapered edges to
   ≤ 1 mm (same fractions in all layers), (2) takes the diagonal that moves the cut into the solid
   (slits widen), (3) adds rings until d/4 < 2 µm. The stress test cuts the mesh itself and checks
   that no slit closes. The UI runs the slicer simulation on every layer and the middle between two.
   If a layer or a middle would cross itself (large arcs at sharp corners), the arcs are halved.
   UI: error if top < 50 % of base, if the max wall slope > 25°, or if the slicer simulation splits
   a layer; warning above 15°. Corners slope more than the sides.

## Checks before a commit

- `npm install` once, then `npm test`. All cases must pass; the test exits with code 1 on failure.
- `python3 src/build.py`, then open `index.html` and check: status "one contour", 2D path, 3D, STL export.
- The UI has four languages (de, en, uk, ru). Every new text key goes into all four dictionaries.

## GitHub workflow

- Never push to `main`. Make a branch and a pull request; the owner reviews and merges.
- Ask the owner before you open a pull request or start a new feature.
- CI (`.github/workflows/`): `test.yml` (npm test + index.html matches src), `preview.yml`
  (PR preview at `/pr-preview/pr-N/` on GitHub Pages), `deploy.yml` (main → root of `gh-pages`).
- Do not edit the `gh-pages` branch by hand. It is written by the workflows.

## Style

- Identifiers: English, snake_case, lower case (JS keeps camelCase only for browser APIs).
- Comments: English, short, Simplified Technical English.
- The page loads libraries from cdn.jsdelivr.net: three.js 0.170.0, earcut 3.2.4, clipper-lib 6.4.2.
- In claude.ai the STL download uses the `downloads` capability; elsewhere a normal `<a download>`.
