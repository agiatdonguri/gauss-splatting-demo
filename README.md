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

`index.html` is the page. `viewer.js` is the renderer. `raster-worker.js` blends tiles when the browser is on a software rasterizer. The comments name the steps:

1. Load the splat file into typed arrays for position, scale, rotation, and color.
2. Place an orbit camera around the scene bounds.
3. Project each 3D Gaussian to a screen ellipse. The math is the same on both draw paths: world covariance from scale and rotation, camera-space covariance, then the Jacobian of the perspective camera. A small blur keeps a splat at least about one pixel wide.
4. Sort the Gaussians by depth with a 16-bit counting sort.
5. Alpha-blend the 2D Gaussians.

A hardware WebGL2 GPU keeps the original instanced draw. The vertex shader projects each Gaussian, the order is uploaded as a texture, and the fragment shader evaluates the Gaussian. A software renderer such as SwiftShader or llvmpipe, or a browser with no WebGL2, uses the CPU path. That path sorts front to back, projects on the main thread, and lets up to four workers blend 16×16 tiles.

The viewer redraws only when the camera or the canvas size changes. Color is the base RGB stored with each Gaussian. View-dependent spherical harmonics are not evaluated.

## Benchmarks

Measured on 1 January 2027 on a Linux VM with no hardware GPU. Chrome 159. The canvas was 960×540. The scene is the shipped 500,000-Gaussian `scenes/knock/scene.splat`. Each redraw time is the median of five orbit steps, timed until a screenshot showed the new frame.

The earlier 9.4 s redraw was that same machine with ANGLE and SwiftShader. There was no hardware GPU. A fresh measurement of the previous WebGL viewer on SwiftShader was 10.4 s.

| Viewer and Chrome path | Median redraw |
| --- | --- |
| Previous WebGL viewer, headed Chrome, llvmpipe | 638 ms |
| Previous WebGL viewer, headless Chrome, SwiftShader | 10.4 s |
| Updated viewer, headed Chrome, CPU path | 589 ms |
| Updated viewer, headless Chrome, SwiftShader, CPU path | 580 ms |
| Updated viewer, default headless Chrome, CPU path | 582 ms |

On SwiftShader the updated viewer is the one that became interactive. Headed Chrome on this VM was already under a second with llvmpipe; the CPU path there measured 589 ms against 638 ms. A separate headed run of ten orbit redraws, waiting on the viewer's own draw timer, had a median of 433 ms.

These numbers describe this machine. A laptop with a hardware GPU still uses the WebGL2 path, and that path was not timed on a hardware GPU here.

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
