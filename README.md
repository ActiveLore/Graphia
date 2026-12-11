# Graphia Photo editor

<img src="Screenshot.png" />

[![Try it live](https://img.shields.io/badge/Try%20it-Live-brightgreen)](https://graphia.activelore.com/)

A minimalist graphic photo editor to edit and create images, with drawing tablet support. 5000+ lines of JavaScript code, makes it very portable. Has the most used functions, for simplicity:

Graphia also features hand-drawn brushes. (hand-made art by the author)

Image support:

Open: PNG, JPEG, WebP, GIF, AVIF. Save: PNG, JPEG, WebP, AVIF. (GIF is saved as PNG: no browser can encode GIF.)

Menu:

- Open/save images files. (also: save a selection)
- Preview box
- Magic wand
- Brushes, styles: round, square, spray, rand, brush presets and custom image brushes, with a dedicated color picker.
- Drag/Pointer
- Resize a layer
- Rectangle
- Circles
- Flood Fill/Bucket
- Color picker
- Zoom +/-
- Text, with 40 bundled fonts and system fonts
- Eraser
- Rotate and move a selection, or rotate a whole layer: drag outside the box to rotate (Shift snaps to 15°), inside to move; Enter applies, Esc cancels
- Canvas resizer
- Various standard effects/filters: blur, saturate, neon, hue, contrast, noise, etc.
- Custom Fabrik filters (folded paper, fine grain, rice paper, confetti, etc.) 

Right menu:

Layers

- Add layer
- Delete layer
- Merge layers
- Dupe layer
- Move layer

Most popular shortcuts: `ctrl+e` to merge layers, `ctrl+c` to copy layer, `ctrl+v` to paste, `ctrl+x` to cut a layer.

TIP: Use `middle mouse button` to drag layers, or items around.

TIP: Many filters require good hardware. i.e. a fast CPU and GPU. At best, some filters take 3-10 seconds to be applied.

TIP: Firefox browser does not support (yet) anything else but PNG export when using blob.

# Graphia details

A browser-based layered image editor built with plain HTML5 Canvas and JavaScript - no build step, no dependencies. Open `index.html` and start drawing.

## Features

### Brush tools
- Round and Square brushes with smooth, curve-fitted strokes (freehand jitter is smoothed out in real time using quadratic-curve interpolation through recent points, rather than raw jagged line segments).
- Spray and Rand particle brushes for textured, scattered marks.
- Brush presets: Soft round, Airbrush, Chalk, Charcoal, Bristle, Splatter, Leaves, Stars and Grass.
- Abstract brushes: Old film, Film grain, Sand, Dust & specks, Scratches, Crosshatch, Halftone dots, Bubbles, Glitch, Confetti, Squiggles and Cells. Presets and abstract brushes are drawn at the size you paint with, so they stay sharp even at 2000px.
- Art brushes: Paint burst, Dapple, Streak, Blots, Roots and Gauze, real paint stamps, scanned from paper. The first four were made with painted foil pressed onto paper, Roots with real plant roots and poster paint, Gauze with real gauze. They paint in black with the paint's own texture; untick Image colours to paint them in the chosen colour. The images live in `art-brushes.js`, next to `index.html`.
- Custom brushes made from an image: Load brush turns an image file into a brush, and Brush from selection turns the selected part of the active layer into one. A PNG with transparency uses its transparency as the brush shape; a fully opaque image uses its darkness (black paints, white does not). The brush paints in the chosen colour, or tick Image colours to stamp the image with its own colours. Custom brushes are kept in the browser, so they are still there next time; Remove brush deletes one.
- Adjustable brush size (1-2000px) and color for every brush type; [ and ] make the brush smaller or bigger.
- Brush opacity (1-100%, or keys 1-9 and 0 for 10-90% and 100%). A stroke is painted as one piece, so where it crosses itself it does not get darker.
- Eyedropper tool (I): click to pick a colour from the image. With the brush, fill, text or eraser, Alt+click picks a colour without switching tools.
- Pressure sensitivity via the Pointer Events API - stroke width responds to pen pressure on graphics tablets (falls back to a fixed width for mouse input). Includes smoothing to avoid an oversized dot on first pen contact.
- Straight-line mode: hold Shift at any point during a brush stroke to snap the current segment into a straight line from an anchor point to your cursor, live-previewed as you drag. Toggle Shift on/off mid-stroke to mix straight and freehand segments in a single stroke.

### Selection & fill
- Rectangle select and Ellipse select tools.
- Magic wand selection by color/region.
- Fill tool - fills the current selection (rectangle or ellipse) with the active color, or flood-fills contiguous pixels when there's no selection.
- Copy, cut, and paste selections (Ctrl+C / Ctrl+X / Ctrl+V), and select-all (Ctrl+A).
- Save just the current selection out as its own image file.

### Shapes
A built-in library of vector shape templates you can stamp onto a new layer, auto-scaled to the canvas:
- Basic: line, box, triangle
- Geometric: circle, star, pentagram, diamond, pentagon, hexagon
- Symbols: cross, lightning bolt, house, zigzag, arrow, gear
- Curves: heart, spiral, infinity - drawn with smooth quadratic curves rather than straight segments

### Text
- Insert editable text as its own layer.
- 40 bundled fonts from Google Fonts (sans-serif, serif, display, handwriting and monospace, e.g. Roboto, Playfair Display, Bebas Neue, Pacifico, Fira Code). They are shipped with Graphia in `fonts/`, so no request goes to Google and they work offline; each font is loaded only when you first use it. They cover Western and Central/Eastern European Latin text.
- Custom font family (type any font name, or pick from a list of common system fonts).
- Optional font detection (Chrome/Edge) to pull in fonts actually installed on your machine.
- Adjustable font size.

### Layers
- Add, duplicate, delete, show/hide and reorder layers (drag a layer onto another to move it), each with a thumbnail and its own opacity.
- Per-layer visibility toggle.
- Per-layer opacity slider (0-100%).
- Per-layer blend modes: Normal, Multiply, Screen, Overlay, Soft light, Hard light, Darken, Lighten, Colour dodge, Colour burn, Difference, Exclusion, Hue, Saturation, Colour and Luminosity. Tip: paint Old film or Film grain on its own layer and set it to Overlay or Soft light.
- Merge selected layers (Ctrl+E).
- Drag a layer around the canvas with the middle mouse button.
- Photoshop-style rotation tool: lifts the selected pixels (any selection type) or, with nothing selected, the whole layer. Drag outside the box to rotate (Shift snaps to 15°), drag inside it to move the selected pixels. Enter or double-click applies and clears the selection; Esc or Ctrl+Z cancels.
- Resize an individual layer independently of the canvas.

### Effects & filters
Apply any of the following to the active layer:
- Transform: flip horizontal, flip vertical, rotate 90° CW/CCW. The flipped copy of the selection (or of the whole layer) goes on a new layer above it, in the same place; the original is left as it is.
- Color: brightness, contrast, saturation, hue shift, grayscale, sepia, invert, "neon" red/green/blue channel isolation
- Photo filters: golden hour, cool blue, teal & orange, vivid, soft & airy, moody, faded matte, vintage, instant film, lomo, cross process, bleach bypass, B&W (classic, noir, red filter, soft matte), selenium tone, antique sepia, cyanotype, vignette, film grain
- Adjustments: opacity, noise, blur, drop shadow
- Fill/replace: fill layer with a color, interactive replace-color (with tolerance)
- Textures & paper: folded scrap paper, fine grain paper, fine rice paper, thin lines, ruled lines, laminate, brushed metal
- Patterns: sine wave, tangent, cosine, square wave, sawtooth, confetti (small/large), collage
- Glitch: chaos (a random mix), melt, databend, slices, RGB split, blocks, pixel sort, smear, stride, mosaic, bitcrush, duotone, scanlines. Each opens a dialog with sliders, a seed and a live preview; Reapply repeats the last glitch with a new seed

### Canvas & document management
- Resizable canvas with a manual width/height input, percentage-based resize (10-200%), and a large library of size presets (common screen resolutions, social media formats, print sizes at 300dpi, and standard icon sizes).
- Multiple documents at once via tabs, each with its own layer stack.
- Autosave: the open documents (layers, opacity, blend modes) are kept in the browser a second after each change and come back when Graphia is opened again. Everything stays on your computer; the undo history is not kept.
- Zoom in/out (+ / -) with a live zoom percentage readout.
- Live cursor coordinate readout and canvas size in the status bar.
- Preview of the whole image at the top of the layers panel (transparent areas show as a checkerboard).
- Toggleable UI (View options): tool column, tab bar, canvas centring, preview, and a light theme.
- The top bar shows the options of the active tool (brush type and size, wand tolerance, eraser size); one colour is used by the brush, fill, text and shapes.

### File I/O
- Open a PNG/image file, replacing the current document and resizing the canvas to match (Ctrl+O).
- Import an image as a new layer without touching canvas size or existing layers.
- Save/export as PNG, JPEG, WebP, or AVIF (with transparency), with an adjustable quality slider for lossy formats (Ctrl+S).
- Save the current selection as a separate image file.

### Undo/redo
- Undo (Ctrl+Z) and redo (Ctrl+Y or Ctrl+Shift+Z), also as buttons in the top bar, covering strokes, layer edits, blend modes, effects, and canvas operations.

### Input support
- Mouse, touch, and pen/stylus input via the Pointer Events API.
- Pressure-sensitive tablets (e.g. XP-Pen, Wacom, Huion) work automatically once your OS/driver reports pressure to the browser - no per-brand configuration needed. Tablet express keys can be mapped to any of Graphia's keyboard shortcuts through your tablet driver's own settings app.

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `V` | Move tool: drag to move the layer, or the selected pixels |
| `B` | Brush |
| `[` / `]` | Smaller / bigger brush |
| `W` | Magic wand |
| `S` | Rectangle select |
| `C` | Ellipse select |
| `E` | Eraser |
| `F` | Fill |
| `T` | Text |
| `R` | Rotate selection or layer |
| `I` | Eyedropper |
| `Alt`+click | Pick a colour (with the brush, fill, text or eraser) |
| `1` ... `9`, `0` | Brush opacity 10% ... 90%, 100% |
| `Shift` (while drawing) | Straight-line brush mode |
| `Esc` | Clear current selection |
| `Ctrl+O` | Open file |
| `Ctrl+S` | Save file |
| `Ctrl+C` / `Ctrl+X` / `Ctrl+V` | Copy / cut / paste selection |
| `Ctrl+A` | Select all |
| `Ctrl+Z` | Undo |
| `Ctrl+Y` / `Ctrl+Shift+Z` | Redo |
| `Ctrl+I` | Invert colors on active layer |
| `Ctrl+E` | Merge selected layers |

## Getting started

No installation required - Graphia is a single self-contained HTML file.

1. Open `index.html` in a modern browser (Chrome, Edge, or Firefox). Note: Firefox does not support anything else but PNG export!
2. Pick a tool from the toolbox on the left.
3. Start a new canvas at a preset size, or open/import an existing image.

## Browser support

Built on standard HTML5 Canvas, Pointer Events, and File APIs. Works in any current Chromium-based browser or Firefox. Font detection is Chrome/Edge only (relies on the Local Font Access API). Browsers can't save AVIF from a canvas, so Graphia encodes it itself (`avif-encoder.js`: an AV1 keyframe from the browser's WebCodecs encoder, wrapped in an AVIF file). Chromium browsers save full-resolution colour (4:4:4). Firefox's AV1 encoder only does 4:2:0 (half-resolution colour, so coloured edges soften) and mostly ignores the quality setting.

