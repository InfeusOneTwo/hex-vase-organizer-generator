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
2. **Neck wider than line width.** The slit ends `neck` before the junction. The UI uses
   `neck = line width + 0.25 mm`. If the neck is too narrow, the slicer offset splits the
   perimeter, and vase mode prints only one cell. This happened in a real print test.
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
8. **Fillets** (`fillet_poly`, UI default 1 mm) round the loop corners after the loop is built.
   The radius shrinks where material is thin: along the corner bisector a convex corner keeps
   at least `neck` of solid, a reflex corner at least `gap` of void (ray cast with a small tolerance:
   the bisector often passes exactly through a vertex). Reflex corners near the outline stay sharp
   (they would bulge outside the floor). At the outline only the outer corners of the organizer
   are rounded; slit mouths and rib ends there stay sharp (else the outer wall gets a notch).
   The floor's outer ring is rounded with the same radius per corner (`corner_r` → `round_ring`),
   so the floor never shows beside the wall (only the gap/2 rim). Stress-tested for radii 1–5 mm.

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
