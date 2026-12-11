import * as path from 'node:path';
import Mocha from 'mocha';

export function run(): Promise<void> {
  const mocha = new Mocha({ ui: 'tdd', color: false, timeout: 60000 });
  mocha.addFile(path.resolve(__dirname, 'smoke.test.js'));
  return new Promise((ok, fail) => mocha.run((n) => (n ? fail(new Error(`${n} tests failed`)) : ok())));
}
