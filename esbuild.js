const esbuild = require('esbuild');
const production = process.argv.includes('--production');
const tests = process.argv.includes('--tests');
const common = { bundle: true, platform: 'node', format: 'cjs', target: 'node18', sourcemap: !production, minify: production, logLevel: 'info', define: { 'import.meta.url': '__imu' }, banner: { js: "var __imu = require('url').pathToFileURL(__filename).href;" } };
// heavy protocol libraries are separate bundles that load on first use (FR-122); the CLI shares core and has no vscode import (FR-137)
const lazy = ['protocols/grpc', 'protocols/mqtt', 'protocols/socketio', 'protocols/mcp', 'core/faker', 'core/sandbox'].map((n) => ({ ...common, entryPoints: [`src/${n}.ts`], outfile: `dist/${n.split('/')[1]}.js` }));
const cfgs = tests
  ? [{ ...common, entryPoints: ['test/integration/runTest.ts', 'test/integration/suite/index.ts', ...require('node:fs').readdirSync('test/integration/suite').filter((f) => f.endsWith('.test.ts')).map((f) => `test/integration/suite/${f}`)], outdir: 'out/test', outbase: 'test/integration', external: ['vscode', '@vscode/test-electron', 'mocha'] }]
  : [{ ...common, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js', external: ['vscode', 'bufferutil', 'utf-8-validate'] }, { ...common, entryPoints: ['src/cli.ts'], outfile: 'dist/cli.js', banner: { js: "#!/usr/bin/env node\nvar __imu = require('url').pathToFileURL(__filename).href;" } }, ...lazy];
const fs = require('node:fs');
Promise.all(cfgs.map((c) => esbuild.build(c))).then(() => {
  // the QuickJS sandbox loads its wasm next to the bundle
  if (!tests) { fs.mkdirSync('dist', { recursive: true }); fs.copyFileSync('node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm', 'dist/emscripten-module.wasm'); }
}).catch(() => process.exit(1));
