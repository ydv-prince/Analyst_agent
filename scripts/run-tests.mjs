import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const SUITES = [
  { name: 'server/test/test_phase2.js', group: 'server', offline: true },
  { name: 'server/test/adapters.test.js', group: 'server', offline: true },
  { name: 'server/test/auth.test.js', group: 'server', offline: false },
  { name: 'server/test/keys.test.js', group: 'server', offline: false },
  { name: 'server/test/sessions.test.js', group: 'server', offline: false },
  { name: 'server/test/chat_byok.test.js', group: 'server', offline: false },
  { name: 'client/test_phase3.js', group: 'client', offline: true },
  { name: 'client/test_phase4.js', group: 'client', offline: true },
  { name: 'client/test_phase3_4.js', group: 'client', offline: true }
];

const args = new Set(process.argv.slice(2));
const offlineOnly = args.has('--offline');
const serverOnly = args.has('--server');
const clientOnly = args.has('--client');

const selectedSuites = SUITES.filter((suite) => {
  if (offlineOnly && !suite.offline) return false;
  if (serverOnly && suite.group !== 'server') return false;
  if (clientOnly && suite.group !== 'client') return false;
  return true;
});

function runSuite(relativePath) {
  return new Promise((resolve) => {
    const absPath = path.join(rootDir, relativePath);
    const child = spawn(process.execPath, [absPath], {
      cwd: rootDir,
      stdio: 'inherit',
      env: process.env
    });

    child.on('exit', (code) => {
      resolve({ name: relativePath, code: code ?? 1 });
    });

    child.on('error', (err) => {
      console.error(`Failed to launch ${relativePath}: ${err.message}`);
      resolve({ name: relativePath, code: 1 });
    });
  });
}

async function main() {
  const results = [];
  for (const suite of selectedSuites) {
    console.log(`\n>>> Running ${suite.name} ...`);
    const result = await runSuite(suite.name);
    results.push(result);
    if (result.code !== 0) {
      console.error(`\n[RUNNER] Suite failed: ${suite.name} (exit code ${result.code})`);
      process.exit(result.code);
    }
  }

  console.log('\n' + '='.repeat(70));
  console.log(`ALL ${results.length} SELECTED TEST SUITES PASSED`);
  console.log('='.repeat(70));
}

main();
