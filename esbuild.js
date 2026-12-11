const esbuild = require('esbuild');
const production = process.argv.includes('--production');
const tests = process.argv.includes('--tests');
const common = { bundle: true, platform: 'node', format: 'cjs', target: 'node18', sourcemap: !production, minify: production, logLevel: 'info' };
const cfg = tests
  ? { ...common, entryPoints: ['test/integration/runTest.ts', 'test/integration/suite/index.ts', 'test/integration/suite/smoke.test.ts'], outdir: 'out/test', outbase: 'test/integration', external: ['vscode', '@vscode/test-electron', 'mocha'] }
  : { ...common, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js', external: ['vscode'] };
esbuild.build(cfg).catch(() => process.exit(1));
