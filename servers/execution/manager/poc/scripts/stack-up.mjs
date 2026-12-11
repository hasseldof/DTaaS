import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { SCRIPTS_DIR } from './_lib.mjs';

const args = new Set(process.argv.slice(2));
const devPorts = args.has('--dev-ports');
const build = args.has('--build');
const testTimeouts = args.has('--test-timeouts');

const pocDir = path.resolve(SCRIPTS_DIR, '..');
const composeArgs = ['compose', '-f', path.join(pocDir, 'compose.poc.yml')];
if (devPorts) {
  composeArgs.push('-f', path.join(pocDir, 'compose.dev-ports.yml'));
}
composeArgs.push('up', '-d', '--wait');
if (build) composeArgs.push('--build');

const env = {
  ...process.env,
  EXECUTION_MANAGER_EXECUTIONS_START_DEADLINE_SEC: testTimeouts
    ? '15'
    : process.env.EXECUTION_MANAGER_EXECUTIONS_START_DEADLINE_SEC || '300',
  EXECUTION_MANAGER_ASSETS_GIT_TIMEOUT_MS: testTimeouts
    ? '30000'
    : process.env.EXECUTION_MANAGER_ASSETS_GIT_TIMEOUT_MS || '120000',
};

console.log(
  `Starting PoC stack (devPorts=${devPorts}, build=${build}, startDeadlineSec=${env.EXECUTION_MANAGER_EXECUTIONS_START_DEADLINE_SEC}, gitTimeoutMs=${env.EXECUTION_MANAGER_ASSETS_GIT_TIMEOUT_MS})...`,
);
console.log(
  'Bootstraps platform-docker (socket-proxy) and platform-docker-tls (mTLS) automatically.',
);

const res = spawnSync('docker', composeArgs, { stdio: 'inherit', env });
process.exit(res.status ?? 1);
