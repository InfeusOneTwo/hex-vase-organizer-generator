# Hex organizer for vase mode

A browser app that generates hexagonal desk organizers (honeycomb boxes, drawer inserts) as STL files for **spiral vase mode**.

**Open the app:** `index.html` (or the GitHub Pages link of this repository).

## Features

- Hex grid editor: select cells, then merge, split, remove or restore them.
- Size by cell pitch or by box inner size (regular or stretched cells).
- One continuous contour. Three wall modes:
  - **No U-turns** – solid and hollow cells alternate like in the original model; the nozzle never turns back 180° (0 U-turns on typical grids).
  - **Light** – every third cell is hollow; its walls print as one line.
  - **All double** – every inner wall is two fused lines; strongest, but with many 180° U-turns.
  The app shows the number of nozzle U-turns for each layout.
- Rounded corners (default 1 mm) for a smoother nozzle path; the radius shrinks automatically where walls are thin.
- Dividers inside a cell: split it into 2 parts (wall from corner to corner, 3 directions) or 3 parts (Y from the centre, 2 positions). Button "Dividers" or key D; each press gives the next shape.
- Sloped outer walls: one angle for all sides, one angle per side, or from the top size of a box. Slits and necks keep their size up to the top. Up to 15° prints safely, 15–25° with a warning, over 25° is blocked.
- Slicer check: the app offsets the perimeter with Clipper (as PrusaSlicer and Orca do) and blocks the export if the contour splits.
- 2D nozzle path preview at true line width, 3D preview, STL export.
- Share a project as a link (the whole layout is in the URL), save/load it as JSON, reset to defaults.
- Units mm / inch. Languages: Deutsch, English, Українська, Русский.

## How it works

Every cell is solid in the STL. Inner walls are thin slits (default 0.127 mm). The slicer traces both sides of a slit, so the two lines fuse into one double wall. At chosen junctions a slit stops short of the junction and leaves a solid neck. The necks join all cells into one contour, so the slicer prints the whole part as one spiral. The neck must be wider than the line width, else the slicer offset splits the contour.

## Slicer settings

1. Turn on spiral vase mode.
2. Use the same line width as in the app.
3. Bottom layers must cover the floor: floor thickness ÷ layer height.
4. "Slice gap closing radius" must be smaller than half the slit (default 0.049 mm works).

## Development

The app is one HTML file. Sources are in `src/`:

- `core.js` – wall graph and the single-loop algorithm
- `mesh.js` – STL mesh (floor + extruded contour)
- `index.src.html` – user interface

After a change, run `python3 src/build.py`. It writes `index.html`.

Tests (Node.js 18+): `npm install`, then `npm test`. The stress test builds 3000 random organizers and checks for each: one loop, no self-crossing, one perimeter after the slicer offset, closed mesh.

Libraries (loaded from jsDelivr): three.js, earcut, clipper-lib.

### GitHub Actions

- **Tests** – every pull request runs `npm test` and checks that `index.html` is built from `src/`.
- **PR preview** – every pull request is published to `https://infeusonetwo.github.io/hex-vase-organizer-generator/pr-preview/pr-N/`; a bot comment in the PR has the link. The preview is removed when the PR closes.
- **Deploy site** – every push to `main` publishes the app to the `gh-pages` branch. GitHub Pages serves the `gh-pages` branch.

## Credits

Remix of [Cable Organizer Vase Mode](https://www.printables.com/model/290791-cable-organizer-vase-mode) by E ([@E_194722](https://www.printables.com/@E_194722)), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The original is one fixed STL; this project is a generator for the same kind of vase-mode organizer in any size and layout, with a new wall layout (every third cell hollow, ribs at the edge).

Idea, requirements, design decisions and print tests: the repository owner.
Code written with the help of Claude (Anthropic).

## License

- Code: MIT (see `LICENSE`).
- The organizer design is a remix of a CC BY 4.0 model (see Credits). If you share models made with the generator, please credit the original author too.
