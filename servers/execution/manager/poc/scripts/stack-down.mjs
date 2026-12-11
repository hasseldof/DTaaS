import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { SCRIPTS_DIR } from './_lib.mjs';

const args = new Set(process.argv.slice(2));
const wipeVolumes = args.has('--volumes') || args.has('-v');

const pocDir = path.resolve(SCRIPTS_DIR, '..');
const composeArgs = [
  'compose',
  '-f',
  path.join(pocDir, 'compose.poc.yml'),
  '-f',
  path.join(pocDir, 'compose.dev-ports.yml'),
  'down',
  '--remove-orphans',
];
if (wipeVolumes) composeArgs.push('-v');

console.log(`Stopping PoC stack (wipeVolumes=${wipeVolumes})...`);
const res = spawnSync('docker', composeArgs, { stdio: 'inherit' });
process.exit(res.status ?? 1);
