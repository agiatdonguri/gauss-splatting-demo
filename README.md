# Gaussian splatting demo

This repository is a small browser demo of 3D Gaussian splatting. The renderer is written here. It loads one splat file, builds an orbit camera, projects each 3D Gaussian to a screen ellipse, sorts those ellipses by depth, and alpha-blends them.

The page is plain HTML and JavaScript. There is no third-party viewer.

## Open it locally

Serve the repository over HTTP. Opening `index.html` as a local file will not load the splat.

```bash
python3 -m http.server 4173
```

Then open `http://127.0.0.1:4173/`.

Drag to orbit. Scroll to zoom.

The previous gallery is still the published GitHub Pages site until this branch is merged. This README describes the local viewer in this branch.

## What the viewer does

`viewer.js` is the whole renderer. The comments name the steps:

1. Load the splat file.
2. Place an orbit camera around the scene.
3. For each Gaussian, build a 3D covariance from its scale and rotation, move that covariance into camera space, and project it with the Jacobian of the perspective camera. A small blur is added so a splat stays at least about one pixel wide.
4. Sort the Gaussians from back to front.
5. Draw each projected ellipse and alpha-blend it.

Color is the base RGB stored with each Gaussian. View-dependent spherical harmonics are not evaluated.

## Sample scene

The scene on the page is a sample, not a capture by Taiga Nishida.

- File shown: `scenes/knock/scene.splat`
- Place: Knock Community Hall
- Author: scbenoit
- License: CC BY 4.0
- The file keeps 500,000 of the original Gaussians, chosen as the largest opaque ones, so this small viewer stays easy to open.

To show a different capture, replace `scenes/knock/scene.splat` and keep that filename, or change `SCENE_URL` at the top of `viewer.js`.

`scene.splat` is a compact file used by this demo:

- 8-byte magic `SPLATV1` plus a trailing zero
- little-endian `uint32` splat count
- then one 32-byte record per Gaussian: position, linear scale, RGBA, and a packed quaternion

The viewer can also read a binary little-endian Gaussian PLY if `SCENE_URL` points at a `.ply` file. That PLY needs the usual position, base color, opacity, scale, and rotation fields. A float PLY master is large; keep published files under 100 MiB.

## What this demo leaves out

Walk mode, collision, streaming, level of detail, and a multi-page gallery are not part of this viewer.

## Licenses

- Viewer code: MIT, see [LICENSE](LICENSE)
- Sample scene: CC BY 4.0, see [CREDITS.md](CREDITS.md) and `scenes/knock/LICENSE.txt`
