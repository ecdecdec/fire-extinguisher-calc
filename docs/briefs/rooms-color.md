# Задание: помещения на схеме закрашены разными цветами

Model: Gemini 4 Argon (High). Branch: rooms-color. Read docs/briefs/common.md, docs/style.md and docs/design.md first.

## Goal

After a floor plan is recognized, the inspector must see at a glance which rooms were found and where each one ends. Today every room polygon is white with a thin black outline (`.plan__room` in css/app.css, template in js/app.js around the `plan__svg` element), so on top of the plan picture the rooms are hard to tell apart.

## What to do

1. On the floor scheme (js/app.js, `sceneOf(floor).rects`), fill every room with a light color so that rooms sharing a wall get different colors. Greedy graph coloring over room adjacency: two rooms are neighbours if their polygons (or rects) share a border segment within a small tolerance (use the same units as the scene, about 0.15 m). Palette of 8 muted light colors, each with contrast at least 4.5:1 against the label text color, none of them red or green (red and green keep their meaning: shortage and evacuation, see docs/design.md). The color of a room must stay the same between redraws and after reload (derive it from the coloring, not from random).
2. Over the plan picture (`plan__bg`) the fill is semi-transparent (opacity about 0.45) so the drawing stays readable; without a picture the fill is opaque.
3. Sensitive rooms (`plan__room--sens`) keep their current look plus the outline; red uncovered zones (`plan__gap`) and reach circles stay on top and visible.
4. A switch above the scheme next to the view radio group: «Закрасить помещения», on by default, remembered per object like other plan view settings.
5. Room labels (`planLabels`): number and area in two lines, area with a non-breaking space before «м²» and a decimal comma, for example «12» and «31,7 м²». No middle dot, no dash between number and area.
6. The PDF report does not change (it stays black and white, color only in signs).
7. docs/design.md: one line under «Общее» saying that rooms on the scheme are filled with light neutral-hue colors only to show their borders, and that this does not apply to the PDF.

## Tests

- Unit test for the coloring function (put it in js/plan.js and export it, test in tests/engine.test.js or a new tests/plan.test.js): neighbours never share a color on a grid of rooms, a ring of rooms around a courtyard, rooms along a curved corridor; same input gives the same colors.
- `npm run check:ui` must pass; add a check there that recognized rooms have a non-white fill when the switch is on and white when it is off, if the tool supports such checks.

## Check before you finish

`npm test` (only the pwa build stamp failure may remain), `npm run check:ui`, `node tools/check-pwa.js`. Take screenshots of the scheme with a recognized example plan (menu «Примеры») on phone and desktop width with the switch on and off; list their paths in the report.

Change only: js/app.js, js/plan.js, css/app.css, tests/ (new or existing plan tests), tools/check-ui.js, docs/design.md.
