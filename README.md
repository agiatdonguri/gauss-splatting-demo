# Gaussian splatting demo

![Live viewer orbiting Knock Community Hall](docs/orbit.gif)

Live viewer: https://agiatdonguri.github.io/gauss-splatting-demo/

This repository is a small browser demo of 3D Gaussian splatting. The renderer is written here. It loads one splat file, builds an orbit camera, projects each 3D Gaussian to a screen ellipse, sorts those ellipses by depth, and alpha-blends them.

The page is plain HTML and JavaScript. There is no third-party viewer.

## Open it locally

Serve the repository over HTTP. Opening `index.html` as a local file will not load the splat.

```bash
python3 -m http.server 4173
```

Then open `http://127.0.0.1:4173/`.

Drag to orbit. Scroll to zoom.

## Architecture

`index.html` is the page. `viewer.js` is the whole renderer. The comments name the steps:

1. Load the splat file into typed arrays for position, scale, rotation, and color.
2. Place an orbit camera around the scene bounds.
3. Pack those attributes into WebGL2 textures. The vertex shader builds a 3D covariance from scale and rotation, moves that covariance into camera space, and projects it with the Jacobian of the perspective camera. A small blur is added so a splat stays at least about one pixel wide. Each Gaussian becomes a screen-space quad covering its 3-sigma ellipse.
4. Sort the Gaussians from back to front on the CPU with a 16-bit counting sort, then upload that order as a texture.
5. Draw one instanced quad per Gaussian. The fragment shader evaluates the 2D Gaussian and alpha-blends it.

The viewer redraws only when the camera or the canvas size changes. Color is the base RGB stored with each Gaussian. View-dependent spherical harmonics are not evaluated.

## Benchmarks

Measured on 1 January 2027 on a Linux VM with no hardware GPU. Chrome 159 used ANGLE and SwiftShader. The canvas was 960×540. The scene is the shipped 500,000-Gaussian `scenes/knock/scene.splat`.

| Step | Median time |
| --- | --- |
| CPU depth and counting sort, 10 orbit sorts | 9.4 ms |
| Upload of the sorted order texture | 1.5 ms |
| One full orbit redraw, including present | 9.4 s |

The bottleneck on this machine is the instanced draw of 500,000 ellipses. The sort is about 9 ms of that redraw. Draw time scaled with splat count: a screenshot after redraw took 51 ms for 0 instances, 1.1 s for 50,000, and 10.4 s for 500,000. Changing the canvas from 480×270 to 1280×720 left the redraw near 10 s.

Two candidate changes were measured and left out of the viewer:

- Precomputing world covariance at load: 9.45 s baseline median versus 9.20 s.
- Drawing point sprites in place of quads: 10.4 s median.

Those timings stayed in the same range as the current draw path, so the viewer code is unchanged. These numbers describe this software renderer. A laptop GPU should finish a redraw faster than 9.4 s.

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
