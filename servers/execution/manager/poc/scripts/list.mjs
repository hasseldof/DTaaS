import { api } from './_lib.mjs';

const [creds, providers, executions] = await Promise.all([
  api('GET', '/me/credentials'),
  api('GET', '/compute-providers'),
  api('GET', '/me/executions'),
]);

console.log('=== User Credentials ===');
if (creds.json.length === 0) {
  console.log('  (none)');
} else {
  for (const c of creds.json) {
    console.log(`  ${c.name}  [${c.domain}]  host=${c.host ?? '-'}  id=${c.id}`);
  }
}

console.log('\n=== Compute Providers ===');
if (providers.json.length === 0) {
  console.log('  (none)');
} else {
  for (const p of providers.json) {
    console.log(
      `  ${p.ownerType}:${p.name}  kind=${p.providerKind}  status=${p.status}  continuous=${p.isContinuousSupported}  id=${p.id}`,
    );
  }
}

console.log('\n=== Executions (newest first) ===');
const sorted = [...executions.json].sort(
  (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
);
if (sorted.length === 0) {
  console.log('  (none)');
} else {
  for (const e of sorted) {
    const outcome = e.outcome ? `  outcome=${e.outcome.reason}` : '';
    console.log(
      `  ${e.id}  dt=${e.dtId}  provider=${e.computeProviderKind}  status=${e.status}  release=${e.releaseState}${outcome}`,
    );
  }
}
