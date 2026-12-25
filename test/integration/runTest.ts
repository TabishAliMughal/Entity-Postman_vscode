import * as path from 'node:path';
import * as fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { runTests, downloadAndUnzipVSCode } from '@vscode/test-electron';

// Each phase is its own VS Code launch: the window shape (folders, trust, restart) cannot change from inside.
async function main() {
  const root = path.resolve(__dirname, '../..');
  const data = process.env.EAPI_TEST_DATA ?? 'F:/TrashCache/vscode-test-data';
  const work = `${data}-phases`; fs.rmSync(work, { recursive: true, force: true });
  const dir = (...p: string[]) => { const d = path.resolve(work, ...p); fs.mkdirSync(d, { recursive: true }); return d; };
  const multi = path.join(dir('multi'), 'two.code-workspace'); dir('multi', 'alpha'); dir('multi', 'beta');
  fs.writeFileSync(multi, JSON.stringify({ folders: [{ path: 'alpha' }, { path: 'beta' }] }));
  const extensions = process.env.EAPI_TEST_EXTENSIONS ?? 'F:/TrashCache/vscode-test-extensions';
  const args = (user: string, open?: string) => [...(open ? [open] : []), '--disable-extensions', '--user-data-dir', user, '--extensions-dir', extensions];
  const common = { extensionDevelopmentPath: root, extensionTestsPath: path.resolve(__dirname, 'suite/index'), version: process.env.EAPI_TEST_VSCODE, cachePath: process.env.EAPI_TEST_CACHE };
  const ws = dir('ws');
  const only = process.env.EAPI_PHASES?.split(',');
  const phases: [string, string, string | undefined][] = [['smoke,features', dir('user'), ws], ['multiroot', dir('user-multi'), multi], ['nofolder', dir('user-none'), undefined]];
  for (const [suite, u, open] of phases) if (!only || only.includes(suite.split(',')[0])) await runTests({ ...common, launchArgs: args(u, open), extensionTestsEnv: { EAPI_SUITE: suite } });
  // the remaining windows are started directly: runTests forces in-memory storage and --disable-workspace-trust
  const exe = await downloadAndUnzipVSCode({ version: common.version, cachePath: common.cachePath });
  const launch = (a: string[], extra: Record<string, string>) => {
    const env = { ...process.env, ...extra }; delete (env as Record<string, string>).ELECTRON_RUN_AS_NODE;
    return spawnSync(exe, [...a, '--no-sandbox', '--disable-gpu-sandbox', '--disable-updates', '--skip-welcome', '--skip-release-notes', `--extensionDevelopmentPath=${root}`], { env, stdio: 'inherit', timeout: 300000 });
  };
  if (!only || only.includes('restart')) {
    const u = dir('user-restart'); const folder = dir('restart'); const result = path.join(work, 'restart.txt');
    for (const step of ['setup', 'verify']) {
      fs.rmSync(result, { force: true });
      launch([...args(u, folder), '--disable-workspace-trust', `--extensionDevelopmentPath=${path.resolve(root, 'test/integration/driver')}`], { EAPI_RESTART: step, EAPI_RESULT: result });
      const got = fs.existsSync(result) ? fs.readFileSync(result, 'utf8') : 'no result';
      if (got !== 'ok') throw new Error(`restart ${step}: ${got}`);
      console.log(`restart ${step}: state survives a restart (FR-015, 013, 095) ok`);
    }
  }
  if (only && !only.includes('untrusted')) return;
  const u = dir('user-untrusted'); const folder = dir('untrusted'); dir('user-untrusted', 'User');
  fs.writeFileSync(path.join(u, 'User', 'settings.json'), JSON.stringify({ 'security.workspace.trust.enabled': true, 'security.workspace.trust.startupPrompt': 'never', 'security.workspace.trust.banner': 'never', 'security.workspace.trust.emptyWindow': false }));
  const r = launch([...args(u, folder), `--extensionTestsPath=${common.extensionTestsPath}`], { EAPI_SUITE: 'untrusted' });
  if (r.status !== 0) throw new Error(`untrusted phase failed: ${r.status} ${r.error?.message ?? ''}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
