# Credits

This gallery ships sample scenes so it can be opened before a personal capture is ready.
The samples are not captures by Taiga Nishida.

Gallery page code is MIT. See [LICENSE](LICENSE).
That license does not cover the sample scenes.

## Knock Community Hall

- Status: sample scene
- Author: scbenoit (https://superspl.at/user?id=scbenoit)
- Source: https://superspl.at/scene/0ff2e6dc
- PlayCanvas sidecar: https://github.com/playcanvas/engine/blob/main/examples/assets/splats/knock-community-hall.txt
- License: CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/)
- Requirements: credit the author. Commercial use is allowed.
- Folder: `scenes/knock/`
- Changes: poster rendered from the splat; collision voxels generated with splat-transform 3.13.1.

## Sunnyvale Heritage Park Museum

- Status: sample scene
- Author: Damjan Cvetkov Dimitrov, zeitgeistarchivescans (https://superspl.at/user?id=zeitgeistarchivescans)
- Source: https://superspl.at/scene/d5d397aa
- License text carried in the SOG: CC BY 4.0 (http://creativecommons.org/licenses/by/4.0/)
- Requirements: credit the author. Commercial use is allowed.
- Folder: `scenes/sunnyvale/`
- Changes: bundled SOG converted to streamed SOG; collision GLB copied from PlayCanvas example data. The card image is poster.webp.
- Why this scene is here: the PlayCanvas apartment sample was not shipped. See below.

## Not shipped

- PlayCanvas apartment (`apartment.sog`, titled SA3D_R&D_XP47, Stephane Agullo).
  The engine sidecar and example credit say CC BY 4.0 and point at https://superspl.at/view?id=cdcec084.
  On 22 December 2026 that SuperSplat page was titled “LES TANINS – EXPERIMENT” and listed CC BY-NC 4.0.
  The apartment file is not redistributed here.
- Saint-Germain villas, because the PlayCanvas sidecar is CC BY-NC 4.0.
- Inria pretrained garden, bicycle, and other Mip-NeRF 360 models.

## Libraries

- SuperSplat Viewer 1.44.0, PlayCanvas Ltd, MIT.
  Vendored in the built site at `dist/viewer/`.
  License: `dist/viewer/LICENSE`.
  Third-party notices, including the gsaf and ZSTD decoders: `dist/viewer/THIRD_PARTY_NOTICES.md`.
- PlayCanvas Engine, MIT, bundled inside the viewer.
- splat-transform 3.13.1, PlayCanvas, MIT. Used offline only.
- Draco mesh decoder, Google, Apache License 2.0. The viewer loads `dist/viewer/draco.wasm.js` and `dist/viewer/draco.wasm.wasm` when a collision GLB is Draco-compressed. License text: `dist/viewer/DRACO-LICENSE`. The decoder files were copied from the PlayCanvas engine examples.
