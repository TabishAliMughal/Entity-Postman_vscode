import * as path from 'node:path';
import { runTests } from '@vscode/test-electron';

async function main() {
  const root = path.resolve(__dirname, '../..');
  await runTests({
    extensionDevelopmentPath: root,
    extensionTestsPath: path.resolve(__dirname, 'suite/index'),
    launchArgs: [path.resolve(root, 'test/fixtures/ws'), '--disable-extensions', '--user-data-dir', process.env.EAPI_TEST_DATA ?? 'F:/TrashCache/vscode-test-data', '--extensions-dir', process.env.EAPI_TEST_EXTENSIONS ?? 'F:/TrashCache/vscode-test-extensions'],
    version: process.env.EAPI_TEST_VSCODE,
    cachePath: process.env.EAPI_TEST_CACHE,
  });
}
main().catch((e) => { console.error(e); process.exit(1); });
