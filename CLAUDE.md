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
- Each wall has one "lane" per cell side, offset by `gap/2`. At each vertex, lanes pair up.
  Default pairing: corners of each cell, which gives one loop per compartment.
- A spanning tree joins the loops: for one edge of the tree, at one vertex, the slit ends
  (U-turn) and the neighbour lanes join (bridge). One switch per vertex.
- Result must be exactly one closed, simple loop. The loop is extruded; a full floor is added below.
- Light walls (`pick_hollow`): every third cell (one class of the 3-colouring) is hollow.
  A hollow cell has no lanes: it is outside the loop but keeps its floor (`build_outline` of all cells).
  Its walls to solid cells print as one line. Its walls to the outside are ribs: a thin solid strip
  (width `rib` = neck) inside the hollow cell. A rib chain is attached at one end; the free end stops
  one slit (`gap`) before the next wall, so the hollow cell connects to the outside like a slit.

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
7. Hollow cells never touch each other, are never in a group and need at least 2 neighbours.
   Rib width must be wider than the line width (same rule as the neck). Free rib ends are flat, not round:
   the region beyond them is void, not a neck.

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
