import { execFileSync } from 'node:child_process';
import { api, getConfig } from './_lib.mjs';

const cfg = getConfig();
const plain = process.argv.includes('--plain');

const dockerUrl = plain
  ? 'http://docker-socket-proxy:2375'
  : cfg.dockerUrl || 'https://docker-remote-tls:2376';

function readPocCertFile(containerPath) {
  return execFileSync(
    'docker',
    ['exec', 'dtaas-execms-poc-docker-remote-tls-1', 'cat', containerPath],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
}

let credId = null;
if (dockerUrl.startsWith('https://')) {
  const payload = {
    kind: 'tls_client_cert',
    ca: readPocCertFile('/certs/ca.crt'),
    cert: readPocCertFile('/certs/client.crt'),
    key: readPocCertFile('/certs/client.key'),
  };
  const host = new URL(dockerUrl).host;
  const creds = (await api('GET', '/me/credentials')).json;
  let cred = creds.find((c) => c.name === cfg.dockerCredName);
  if (cred) {
    cred = (
      await api('PUT', `/credentials/${cred.id}/secret`, {
        body: { payload },
      })
    ).json;
    console.log(
      `Updated Docker TLS credential "${cred.name}" (${cred.id}, v${cred.version})`,
    );
  } else {
    cred = (
      await api('POST', '/me/credentials', {
        body: {
          name: cfg.dockerCredName,
          domain: 'compute_provider',
          host,
          payload,
        },
      })
    ).json;
    console.log(`Created Docker TLS credential "${cred.name}" (${cred.id})`);
  }
  credId = cred.id;
}

const providerConfig = {
  url: dockerUrl,
  defaultUser: '1000:1000',
};

const provs = (await api('GET', '/me/compute-providers')).json;
let prov = provs.find((p) => p.name === cfg.dockerProviderName);
if (prov) {
  prov = (
    await api('PATCH', `/compute-providers/${prov.id}`, {
      body: {
        config: providerConfig,
        credentialMetadataId: credId,
        status: 'ready',
      },
    })
  ).json;
  console.log(`Updated Docker compute provider "${prov.name}" (${prov.id})`);
} else {
  prov = (
    await api('POST', '/me/compute-providers', {
      body: {
        name: cfg.dockerProviderName,
        providerKind: 'docker',
        isContinuousSupported: true,
        maxJobDurationSec: 0,
        priority: 10,
        capabilities: {
          gpuCount: 0,
          defaultLimits: { pidsLimit: 256 },
        },
        config: providerConfig,
        credentialMetadataId: credId,
      },
    })
  ).json;
  console.log(`Created Docker compute provider "${prov.name}" (${prov.id})`);
}

console.log(JSON.stringify(prov, null, 2));
