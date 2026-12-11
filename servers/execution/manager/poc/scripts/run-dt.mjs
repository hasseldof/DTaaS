import fs from 'node:fs';
import path from 'node:path';
import { loadAll } from 'js-yaml';
import { api, SCRIPTS_DIR } from './_lib.mjs';
import { watchExecution } from './watch-execution.mjs';

const args = process.argv.slice(2);
const watch = args.includes('--watch') || args.includes('-w');

let providerOverride;
const positional = [];
for (let i = 0; i < args.length; i += 1) {
  const a = args[i];
  if (a === '--watch' || a === '-w') continue;
  if (a === '--provider' || a === '-p') {
    providerOverride = args[++i];
    continue;
  }
  if (a.startsWith('--provider=')) {
    providerOverride = a.slice('--provider='.length);
    continue;
  }
  positional.push(a);
}

const fileArg = positional[0];
if (!fileArg) {
  const dtsDir = path.join(SCRIPTS_DIR, 'dts');
  const available = fs.existsSync(dtsDir)
    ? fs.readdirSync(dtsDir).map((f) => `poc/scripts/dts/${f}`)
    : [];
  console.error(
    'Usage: node poc/scripts/run-dt.mjs <dt-config.yaml> [--provider <scope>:<name>|auto] [--watch]',
  );
  if (available.length > 0) {
    console.error('Available DTs:\n  ' + available.join('\n  '));
  }
  process.exit(1);
}

const resolved = path.resolve(fileArg);
if (!fs.existsSync(resolved)) {
  console.error(`File not found: ${resolved}`);
  process.exit(1);
}

const rawYaml = fs.readFileSync(resolved, 'utf8');
let body = rawYaml;
let contentType = 'application/yaml';

if (providerOverride) {
  const docs = loadAll(rawYaml).filter((d) => d !== null && d !== undefined);
  const infra = docs.find(
    (d) =>
      d &&
      typeof d === 'object' &&
      d.schema === 'dtaas/dt/infrastructure/v1alpha1',
  );
  if (!infra) {
    console.error('No dtaas/dt/infrastructure/v1alpha1 document found in YAML');
    process.exit(1);
  }
  if (providerOverride === 'auto') {
    delete infra.provider;
  } else {
    const colon = providerOverride.indexOf(':');
    if (colon <= 0 || colon === providerOverride.length - 1) {
      console.error(
        'Invalid --provider format. Use <scope>:<name> (e.g. user:my-gitlab, platform:platform-docker) or auto.',
      );
      process.exit(1);
    }
    infra.provider = {
      scope: providerOverride.slice(0, colon),
      name: providerOverride.slice(colon + 1),
    };
  }
  body = docs;
  contentType = 'application/json';
}

const { json: created, headers } = await api('POST', '/me/executions', {
  body,
  contentType,
});

console.log(`Submitted execution: ${created.id}`);
console.log(`  dtId:     ${created.dtId}`);
console.log(
  `  provider: ${created.computeProviderKind} (${created.computeProviderId})`,
);
console.log(`  status:   ${created.status}`);
console.log(`  location: ${headers.get('location')}`);

if (watch) {
  await watchExecution(created.id);
}
