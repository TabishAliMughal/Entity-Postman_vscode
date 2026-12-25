import * as path from 'node:path';

export async function run(): Promise<void> {
  // mocha 12 needs Node 20.19+; point EAPI_MOCHA at a mocha 10 folder to test the oldest supported VS Code (engines.vscode)
  const Mocha = process.env.EAPI_MOCHA ? (require(process.env.EAPI_MOCHA) as typeof import('mocha')) : (await import('mocha')).default;
  const mocha = new Mocha({ ui: 'tdd', color: false, timeout: 60000 });
  for (const f of (process.env.EAPI_SUITE ?? 'smoke,features').split(',')) mocha.addFile(path.resolve(__dirname, `${f}.test.js`));
  return new Promise((ok, fail) => mocha.run((n) => (n ? fail(new Error(`${n} tests failed`)) : ok())));
}
