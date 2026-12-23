# Splat Gallery

A static Gaussian splatting gallery. The SuperSplat Viewer is MIT-licensed and self-hosted in this repository. The pages do not iframe superspl.at.

The scenes included today are **samples**. They are other authors’ licensed captures, marked on the home page and on each scene page, so they can be replaced later with a personal capture.

## View the built site

The published site is at https://agiatdonguri.github.io/gauss-splatting-demo/

The built site is also committed in `dist/`. To serve that folder locally:

```bash
python3 -m http.server --directory dist 4173
```

Then open `http://127.0.0.1:4173/`.

To rebuild after changing pages or scenes:

```bash
npm install
npm run build
python3 -m http.server --directory dist 4173
```

Serve the folder over HTTP. Opening `index.html` as a local file will not load the splat.

## Pages

- `/` scene cards
- `/scenes/knock/` Knock Community Hall, bundled SOG, voxel collision
- `/scenes/sunnyvale/` Sunnyvale Heritage Park Museum, streamed SOG, GLB collision
- `/about/` splat, SOG, streaming, and the collision toggle
- `/credits/` authors, sources, and library licenses

Walk mode appears when the collision file loads and the scene is large enough. On desktop, click to look and use WASD. Show Collision, or V, draws the coarse collision. That overlay needs WebGPU. The splat itself uses WebGPU, with WebGL2 as the fallback.

## Replace a sample with your own capture

Do this separately for each sample you want to retire.

1. Choose the folder:
   - `scenes/knock/`
   - `scenes/sunnyvale/`
2. Replace the scene file.
   - Knock currently uses `scene.sog`.
   - Sunnyvale currently uses `lod-meta.json` plus the chunk files beside it.
   - A new capture can be a `.sog` or a `.ply`. If the filename changes, edit the `content=` URL in that folder’s `index.html`.
   - For a large scene, convert it to streamed SOG and point `content=` at `lod-meta.json`.
3. Replace `poster.webp` with a still of the new scene.
4. Replace the collision file if you want walk mode.
   - Knock: `collision.voxel.json` and `collision.voxel.bin`
   - Sunnyvale: `collision.glb`
   - The viewer also accepts the other collision type. Update the `collision=` URL if the filename changes.
   - A Draco-compressed GLB needs the decoder files already copied into `dist/viewer/`.
   - Voxel collision can be generated with `@playcanvas/splat-transform`. That step needs a GPU.
5. Replace `LICENSE.txt` with the license for the new capture, and update `CREDITS.md` and `site/credits/index.html`.
6. If the starting camera is wrong, edit `settings.json` in the scene folder.
7. Remove the sample wording on the home card and the scene page once the scene is your own.
8. Run `npm run build`, then serve `dist/`.

Keep each published file under 100 MiB, and preferably under 50 MiB.
Do not commit a float PLY master into the published site.
Do not use Git LFS for files the site serves. A static host would receive the LFS pointer instead of the splat.

The viewer reads `.ply`, `.compressed.ply`, `.sog`, `.meta.json`, `.lod-meta.json`, `.spz`, and `.lcc2`.

## Licenses

- Gallery code: MIT, see [LICENSE](LICENSE)
- Sample scenes: CC BY 4.0, see [CREDITS.md](CREDITS.md) and each folder’s `LICENSE.txt`
- SuperSplat Viewer 1.44.0: MIT, copied into `dist/viewer/`

## Not included

The PlayCanvas apartment sample is not in this repository. Its engine sidecar says CC BY 4.0, and the SuperSplat page linked from that sidecar listed CC BY-NC 4.0 when this gallery was built.
Saint-Germain villas and the Inria pretrained scenes are also left out.
