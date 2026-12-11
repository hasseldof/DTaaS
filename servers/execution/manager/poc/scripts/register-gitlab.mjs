import { api, getConfig } from './_lib.mjs';

const cfg = getConfig();

if (!cfg.gitlabProject || !cfg.gitlabToken) {
  console.error(
    'Missing GITLAB_PROJECT or GITLAB_TOKEN. Copy poc/scripts/config.env.example to poc/scripts/.env and fill them in.',
  );
  process.exit(1);
}

const host = new URL(cfg.gitlabUrl).host;

// 1. Reuse or create the GitLab compute_provider credential (rotate if already present)
const credsRes = await api('GET', '/me/credentials');
let cred = credsRes.json.find((c) => c.name === cfg.gitlabCredName);

if (cred) {
  const rotated = await api('PUT', `/credentials/${cred.id}/secret`, {
    body: { payload: { kind: 'token', token: cfg.gitlabToken } },
  });
  cred = rotated.json;
  console.log(`Updated credential "${cred.name}" (${cred.id}, v${cred.version})`);
} else {
  const created = await api('POST', '/me/credentials', {
    body: {
      name: cfg.gitlabCredName,
      domain: 'compute_provider',
      host,
      payload: { kind: 'token', token: cfg.gitlabToken },
    },
  });
  cred = created.json;
  console.log(`Created credential "${cred.name}" (${cred.id})`);
}

// 2. Reuse/update or create the GitLab compute provider
const providerConfig = {
  url: cfg.gitlabUrl,
  project: cfg.gitlabProject,
  branch: cfg.gitlabBranch,
  ...(cfg.gitlabRunnerTag ? { runnerTag: cfg.gitlabRunnerTag } : {}),
};

const provsRes = await api('GET', '/me/compute-providers');
let prov = provsRes.json.find((p) => p.name === cfg.gitlabProviderName);

if (prov) {
  const updated = await api('PATCH', `/compute-providers/${prov.id}`, {
    body: {
      config: providerConfig,
      credentialMetadataId: cred.id,
      status: 'ready',
    },
  });
  prov = updated.json;
  console.log(`Updated compute provider "${prov.name}" (${prov.id})`);
} else {
  const created = await api('POST', '/me/compute-providers', {
    body: {
      name: cfg.gitlabProviderName,
      providerKind: 'gitlab',
      isContinuousSupported: false,
      maxJobDurationSec: 3600,
      priority: 10,
      config: providerConfig,
      credentialMetadataId: cred.id,
    },
  });
  prov = created.json;
  console.log(`Created compute provider "${prov.name}" (${prov.id})`);
}

console.log(JSON.stringify(prov, null, 2));
