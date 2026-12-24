# plant-cards

Offline: turns Poly Haven's scanned plants into the alpha atlases in `public/assets/textures/polyhaven-cards/`.

1. Make a work folder with `node_modules/three` and `playwright` available, `gt/node_modules/sharp`, and
   `ph/<id>/` holding each asset's 1k glTF plus `Diffuse.jpg`, `dry_diff.jpg` (grass) and `Alpha.png`.
2. Copy the three files here into it. `node bake.cjs [grass,bush,sprig,flower]` renders `cards/<name>.png`.
3. `node export.cjs <repo>/public/assets/textures/polyhaven-cards` normalises `grass` and `sprig` to a 0.25
   linear mean (the game tints them) and writes the WebP files. Colour under transparent pixels is kept.
