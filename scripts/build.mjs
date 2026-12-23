import { cpSync, mkdirSync, rmSync, existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const viewerSrc = join(root, 'node_modules', '@playcanvas', 'supersplat-viewer', 'public');

if (!existsSync(viewerSrc)) {
  console.error('Missing @playcanvas/supersplat-viewer. Run npm install first.');
  process.exit(1);
}

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

cpSync(join(root, 'site'), dist, { recursive: true });
cpSync(viewerSrc, join(dist, 'viewer'), { recursive: true });
cpSync(
  join(root, 'node_modules', '@playcanvas', 'supersplat-viewer', 'LICENSE'),
  join(dist, 'viewer', 'LICENSE')
);
cpSync(
  join(root, 'node_modules', '@playcanvas', 'supersplat-viewer', 'THIRD_PARTY_NOTICES.md'),
  join(dist, 'viewer', 'THIRD_PARTY_NOTICES.md')
);
cpSync(join(root, 'vendor', 'draco', 'draco.wasm.js'), join(dist, 'viewer', 'draco.wasm.js'));
cpSync(join(root, 'vendor', 'draco', 'draco.wasm.wasm'), join(dist, 'viewer', 'draco.wasm.wasm'));
cpSync(join(root, 'vendor', 'draco', 'LICENSE'), join(dist, 'viewer', 'DRACO-LICENSE'));
cpSync(join(root, 'scenes'), join(dist, 'scenes'), { recursive: true });
cpSync(join(root, 'CREDITS.md'), join(dist, 'CREDITS.md'));
cpSync(join(root, 'LICENSE'), join(dist, 'LICENSE'));

const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (name.endsWith('.ply')) {
      console.error(`Refusing to publish a PLY master: ${path}`);
      process.exit(1);
    }
  }
};
walk(dist);

console.log('Built static site in dist/');
