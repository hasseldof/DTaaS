import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  EM_BASE_URL,
  requireLiveGitLabEnv,
} from '../../dist/test/acceptance/support/poc-infra.js';
import '../../poc/scripts/_lib.mjs';

for (const suffix of ['URL', 'PROJECT', 'TOKEN', 'BRANCH', 'RUNNER_TAG']) {
  const demoValue = process.env[`GITLAB_${suffix}`];
  if (demoValue !== undefined) {
    process.env[`ACCEPTANCE_GITLAB_${suffix}`] ??= demoValue;
  }
}

const args = process.argv.slice(2);
const nonRunningOptions = [
  '--dry-run',
  '-d',
  '--help',
  '-h',
  '--version',
  '-v',
];

async function serverTime(target) {
  const response = await fetch(target, { method: 'HEAD', redirect: 'manual' });
  return Date.parse(response.headers.get('date'));
}

if (!args.some((arg) => nonRunningOptions.includes(arg))) {
  const { url } = requireLiveGitLabEnv();
  // An ExecMS that is not up is reported by the suite's BeforeAll hook.
  const execMsNow = await serverTime(`${EM_BASE_URL}/health/ready`).catch(
    () => NaN,
  );
  const skewSec = Math.round(
    Math.abs(execMsNow - (await serverTime(url))) / 1000,
  );
  if (skewSec > 10) {
    throw new Error(
      `The ExecMS clock is ${skewSec} s off GitLab's clock. ExecMS compares GitLab job start times with its own clock, so sync the Docker host's clock before running the GitLab suite.`,
    );
  }
}

const require = createRequire(import.meta.url);
const packagePath = require.resolve('@cucumber/cucumber/package.json');
const cucumber = path.resolve(path.dirname(packagePath), 'bin/cucumber.js');
const run = spawnSync(
  process.execPath,
  [cucumber, '--tags', '@gitlab', ...args],
  {
    stdio: 'inherit',
  },
);
if (run.error) throw run.error;
process.exitCode = run.status ?? 1;
