import { api, getConfig } from './_lib.mjs';

const cfg = getConfig();
const deleteAll = process.argv.includes('--all');

const targetProvs = new Set([cfg.gitlabProviderName, cfg.dockerProviderName]);
const targetCreds = new Set([cfg.gitlabCredName, cfg.dockerCredName]);

const provs = (await api('GET', '/me/compute-providers')).json;
for (const p of provs) {
  if (!deleteAll && !targetProvs.has(p.name)) continue;
  const res = await api('DELETE', `/compute-providers/${p.id}`, {
    allowError: true,
  });
  console.log(`DELETE provider "${p.name}" (${p.id}) -> HTTP ${res.status}`);
  if (res.status >= 400) console.log(`  ${res.text}`);
}

const creds = (await api('GET', '/me/credentials')).json;
for (const c of creds) {
  if (!deleteAll && !targetCreds.has(c.name)) continue;
  const res = await api('DELETE', `/credentials/${c.id}`, {
    allowError: true,
  });
  console.log(`DELETE credential "${c.name}" (${c.id}) -> HTTP ${res.status}`);
  if (res.status >= 400) console.log(`  ${res.text}`);
}
