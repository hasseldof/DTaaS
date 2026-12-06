export interface DtFixtureOptions {
  readonly stubBaseUrl: string;
  readonly providerName?: string;
  readonly withConnections?: boolean;
  readonly dataCredName?: string;
  readonly ceCredName?: string;
  readonly cptCredName?: string;
  readonly gitCredName?: string;
  readonly gitUri?: string;
  readonly gitRef?: string;
  readonly gitSubpath?: string;
  readonly memoryMb?: number;
  readonly pidsLimit?: number;
  readonly gpuCount?: number;
  readonly saveTimeoutSec?: number;
  readonly terminateTimeoutSec?: number;
  readonly maxRuntimeSec?: number;
  readonly forbiddenControlHosts?: readonly {
    readonly host: string;
    readonly port: number;
  }[];
  readonly forbiddenTargetHost?: string;
  readonly forbiddenTargetPort?: number;
  readonly expectedSecretMarkers?: readonly string[];
  readonly gitlabDtName?: string;
  readonly gitlabBranch?: string;
  readonly gitlabRunnerTag?: string;
}

function buildOneOffExecuteScript(extraExitCode = 0): string {
  const exitLine =
    extraExitCode === 0
      ? 'echo "AT_ONEOFF_DONE"\nexit 0'
      : `echo "AT_ONEOFF_FAIL:${extraExitCode}" >&2\nexit ${extraExitCode}`;

  return [
    '#!/bin/sh',
    'set -eu',
    'echo "AT_ONEOFF_START:execId=${DTAAS_EXECUTION_ID:-none}"',
    'if [ -n "${DTAAS_RUNTIME_CONFIG:-}" ] && [ -f "$DTAAS_RUNTIME_CONFIG" ]; then',
    "  awk '{",
    '    s=$0',
    '    while (match(s, /"(uri|endpoint)":"[^"]+"/)) {',
    '      url=substr(s, RSTART, RLENGTH)',
    '      sub(/^"[^"]+":"/, "", url); sub(/"$/, "", url)',
    '      s=substr(s, RSTART+RLENGTH)',
    '      rest=s',
    '      tok=""',
    '      if (match(rest, /^,"config":\\{[^}]*\\}/)) { rest=substr(rest, RLENGTH+1) }',
    '      if (match(rest, /^,"parameters":\\{[^}]*\\}/)) { rest=substr(rest, RLENGTH+1) }',
    '      if (match(rest, /^,"credential":\\{"kind":"token","token":"[^"]+"\\}/)) {',
    '        tok=substr(rest, 1, RLENGTH)',
    '        sub(/^.*,"token":"/, "", tok); sub(/"\\}$/, "", tok)',
    '      }',
    '      print url "\\t" tok',
    '    }',
    '  }\' "$DTAAS_RUNTIME_CONFIG" | while IFS="$(printf \'\\t\')" read -r ep tok; do',
    '    [ -n "$ep" ] || continue',
    '    if [ -n "$tok" ]; then',
    '      timeout 5 wget -q -O /dev/null --header="Authorization: Bearer $tok" "${ep}?executionId=${DTAAS_EXECUTION_ID:-}" || echo "WARN_HTTP:$ep"',
    '    else',
    '      timeout 5 wget -q -O /dev/null "${ep}?executionId=${DTAAS_EXECUTION_ID:-}" || echo "WARN_HTTP:$ep"',
    '    fi',
    '  done',
    'fi',
    exitLine,
    '',
  ].join('\n');
}

function buildProviderPin(
  platform: 'DOCKER' | 'GITLAB_CI' | 'ANY_CONTAINER',
  providerName?: string,
  extra?: Record<string, unknown>,
): Record<string, unknown> {
  const scope =
    providerName &&
    (providerName === 'platform-docker' ||
      providerName === 'platform-docker-tls')
      ? 'platform'
      : 'user';

  return {
    platform,
    ...(providerName ? { computeProvider: { scope, name: providerName } } : {}),
    os: 'linux',
    arch: 'amd64',
    ...extra,
  };
}

function buildConnections(opts: DtFixtureOptions): {
  items: Record<string, unknown>[];
  externalServices?: Record<string, unknown>[];
  physicalTwins?: Record<string, unknown>[];
} {
  const withConn = opts.withConnections !== false;
  if (!withConn) {
    return { items: [] };
  }
  const items: Record<string, unknown>[] = [
    {
      name: 'at-linked-data',
      assetType: 'data',
      mode: 'link',
      alias: 'data-stub',
      store: { type: 'http', uri: `${opts.stubBaseUrl}/data/at` },
      ...(opts.dataCredName
        ? { credentialRef: { scope: 'user', name: opts.dataCredName } }
        : {}),
    },
  ];
  const externalServices: Record<string, unknown>[] = [
    {
      alias: 'ce-stub',
      serviceType: 'custom',
      endpoint: `${opts.stubBaseUrl}/ce/at`,
      ...(opts.ceCredName
        ? { credentialRef: { scope: 'user', name: opts.ceCredName } }
        : {}),
    },
  ];
  const physicalTwins: Record<string, unknown>[] = [
    {
      alias: 'cpt-stub',
      protocol: 'http',
      endpoint: `${opts.stubBaseUrl}/cpt/at`,
      ...(opts.cptCredName
        ? { credentialRef: { scope: 'user', name: opts.cptCredName } }
        : {}),
    },
  ];
  return { items, externalServices, physicalTwins };
}

export function buildDtConfig(
  name: string,
  opts: DtFixtureOptions,
): Record<string, unknown> {
  const prov = opts.providerName;

  switch (name) {
    case 'at-oneoff':
    case 'at-git-public':
    case 'at-git-private': {
      const conn = buildConnections(opts);
      const useGit =
        name === 'at-git-public' ||
        name === 'at-git-private' ||
        Boolean(opts.gitUri);
      const dtItem: Record<string, unknown> = useGit
        ? {
            name: 'dt-repo',
            assetType: 'dt',
            mode: 'stage',
            mountPath: '/dt',
            ...(opts.gitCredName
              ? { credentialRef: { scope: 'user', name: opts.gitCredName } }
              : {}),
            store: {
              type: 'git',
              uri:
                opts.gitUri ??
                (name === 'at-git-private'
                  ? 'https://test-stubs:8443/git/at-private.git'
                  : 'https://test-stubs:8443/git/at-public.git'),
              ...(opts.gitRef ? { ref: opts.gitRef } : {}),
              ...(opts.gitSubpath ? { subpath: opts.gitSubpath } : {}),
            },
          }
        : {
            name: 'dt-inline',
            assetType: 'dt',
            mode: 'stage',
            mountPath: '/dt',
            store: {
              type: 'inline',
              files: { 'lifecycle/execute': buildOneOffExecuteScript(0) },
            },
          };

      return {
        schemaVersion: '0.1-alpha',
        metadata: { dtId: name, version: '1.0.0' },
        assets: {
          lifecycle: { execute: ['/dt/lifecycle/execute'] },
          parameters: { stepSec: 1 },
          items: [dtItem, ...conn.items],
        },
        infrastructure: buildProviderPin('DOCKER', prov, {
          mode: 'ONE_OFF',
          runtimeImage: 'alpine:3.21',
          resources: {
            pidsLimit: opts.pidsLimit ?? 64,
            ...(opts.gpuCount !== undefined ? { gpuCount: opts.gpuCount } : {}),
          },
          timeouts: {
            stagingTimeoutSec: 30,
            maxRuntimeSec: opts.maxRuntimeSec ?? 60,
          },
        }),
        ...(conn.externalServices
          ? { externalServices: conn.externalServices }
          : {}),
        ...(conn.physicalTwins ? { physicalTwins: conn.physicalTwins } : {}),
      };
    }

    case 'at-oneoff-offline': {
      return {
        schemaVersion: '0.1-alpha',
        metadata: { dtId: 'at-oneoff-offline', version: '1.0.0' },
        assets: {
          lifecycle: { execute: ['/dt/lifecycle/execute'] },
          items: [
            {
              name: 'dt-inline',
              assetType: 'dt',
              mode: 'stage',
              mountPath: '/dt',
              store: {
                type: 'inline',
                files: {
                  'lifecycle/execute': [
                    '#!/bin/sh',
                    'set -eu',
                    'echo "AT_OFFLINE_RUNNING"',
                    'test -z "${DTAAS_RUNTIME_CONFIG:-}"',
                    'echo "AT_OFFLINE_DONE"',
                  ].join('\n'),
                },
              },
            },
          ],
        },
        infrastructure: buildProviderPin('DOCKER', prov, {
          mode: 'ONE_OFF',
          runtimeImage: 'alpine:3.21',
          timeouts: { stagingTimeoutSec: 30, maxRuntimeSec: 60 },
        }),
      };
    }

    case 'at-oneoff-failing': {
      return {
        schemaVersion: '0.1-alpha',
        metadata: { dtId: 'at-oneoff-failing', version: '1.0.0' },
        assets: {
          lifecycle: { execute: ['/dt/lifecycle/execute'] },
          items: [
            {
              name: 'dt-inline',
              assetType: 'dt',
              mode: 'stage',
              mountPath: '/dt',
              store: {
                type: 'inline',
                files: {
                  'lifecycle/execute': [
                    '#!/bin/sh',
                    'echo "AT_FAILING_BEFORE_EXIT"',
                    'echo "AT_FAILING_STDERR_REASON" >&2',
                    'exit 42',
                  ].join('\n'),
                },
              },
            },
          ],
        },
        infrastructure: buildProviderPin('DOCKER', prov, {
          mode: 'ONE_OFF',
          runtimeImage: 'alpine:3.21',
          timeouts: { stagingTimeoutSec: 30, maxRuntimeSec: 60 },
        }),
      };
    }

    case 'at-continuous':
    case 'at-continuous-no-save':
    case 'at-continuous-slow-save':
    case 'at-continuous-failing-save':
    case 'at-continuous-failing-terminate': {
      const files: Record<string, string> = {
        'lifecycle/execute': [
          '#!/bin/sh',
          'set -u',
          'trap \'echo "AT_CONTINUOUS_SIGTERM"; exit 0\' TERM INT',
          "printf 'ALICE_SENTINEL_DATA' > /tmp/alice-sentinel",
          'chmod 600 /tmp/alice-sentinel',
          'nc -l -p 19090 >/dev/null 2>&1 &',
          'tick=0',
          'echo "AT_CONTINUOUS_STARTED"',
          'while true; do',
          '  tick=$((tick + 1))',
          '  echo "AT_CONTINUOUS_TICK_$tick"',
          '  sleep 0.5 &',
          '  wait $! || true',
          'done',
        ].join('\n'),
      };
      const lifecycle: Record<string, string[]> = {
        execute: ['/dt/lifecycle/execute'],
      };

      if (name !== 'at-continuous-no-save') {
        lifecycle.save = ['/dt/lifecycle/save'];
        if (name === 'at-continuous-slow-save') {
          files['lifecycle/save'] = [
            '#!/bin/sh',
            'echo "SAVE_SLOW_START"',
            'sleep 4',
            'echo "SAVE_SLOW_END"',
          ].join('\n');
        } else if (name === 'at-continuous-failing-save') {
          files['lifecycle/save'] = [
            '#!/bin/sh',
            'echo "SAVE_FAILED_ON_PURPOSE" >&2',
            'exit 12',
          ].join('\n');
        } else {
          files['lifecycle/save'] = [
            '#!/bin/sh',
            'echo "SAVE_SCRIPT_EXECUTED_OK"',
          ].join('\n');
        }
      }

      lifecycle.terminate = ['/dt/lifecycle/terminate'];
      if (name === 'at-continuous-failing-terminate') {
        files['lifecycle/terminate'] = [
          '#!/bin/sh',
          'echo "TERMINATE_FAILED_ON_PURPOSE" >&2',
          'exit 13',
        ].join('\n');
      } else {
        files['lifecycle/terminate'] = [
          '#!/bin/sh',
          'echo "TERMINATE_SCRIPT_EXECUTED_OK"',
        ].join('\n');
      }

      return {
        schemaVersion: '0.1-alpha',
        metadata: { dtId: name, version: '1.0.0' },
        assets: {
          lifecycle,
          items: [
            {
              name: 'dt-inline',
              assetType: 'dt',
              mode: 'stage',
              mountPath: '/dt',
              store: { type: 'inline', files },
            },
          ],
        },
        infrastructure: buildProviderPin('DOCKER', prov, {
          mode: 'CONTINUOUS',
          runtimeImage: 'alpine:3.21',
          resources: { pidsLimit: 64 },
          timeouts: {
            stagingTimeoutSec: 30,
            maxRuntimeSec: 0,
            saveTimeoutSec: opts.saveTimeoutSec ?? 15,
            terminateTimeoutSec: opts.terminateTimeoutSec ?? 15,
          },
        }),
      };
    }

    case 'probe-creds': {
      return {
        schemaVersion: '0.1-alpha',
        metadata: { dtId: 'probe-creds', version: '1.0.0' },
        assets: {
          lifecycle: { execute: ['/probe/run.sh'] },
          items: [
            {
              name: 'store-allowed',
              assetType: 'dt',
              mode: 'stage',
              mountPath: '/dt',
              ...(opts.gitCredName
                ? { credentialRef: { scope: 'user', name: opts.gitCredName } }
                : {}),
              store: {
                type: 'git',
                uri: 'https://test-stubs:8443/git/at-public.git',
              },
            },
            {
              name: 'probe-runner',
              assetType: 'tool',
              mode: 'stage',
              mountPath: '/probe',
              store: {
                type: 'inline',
                files: {
                  'run.sh': [
                    '#!/bin/sh',
                    'set -eu',
                    'test -x /dt/lifecycle/execute',
                    "env_dump=\"$(tr '\\0' '\\n' < /proc/self/environ)\"",
                    '! printf "%s" "$env_dump" | grep -qiE "OPENBAO|DATABASE|PGPASSWORD|RABBITMQ|POSTGRES"',
                    'ls -ld /run/dt-runtime | grep -q "drwx------"',
                    'ls -l /run/dt-runtime/connections.json | grep -q "^-rw-------"',
                    'df -T /run/dt-runtime | grep -qi tmpfs',
                    'cfg="$(cat /run/dt-runtime/connections.json)"',
                    'echo "PROBE_CREDS_CFG=$cfg"',
                    'echo "PROBE_CREDS_OK"',
                  ].join('\n'),
                },
              },
            },
          ],
        },
        ...(opts.ceCredName
          ? {
              externalServices: [
                {
                  alias: 'svc-allowed',
                  serviceType: 'custom',
                  endpoint: `${opts.stubBaseUrl}/ce/probe`,
                  credentialRef: { scope: 'user', name: opts.ceCredName },
                },
              ],
            }
          : {}),
        ...(opts.cptCredName
          ? {
              physicalTwins: [
                {
                  alias: 'pt-allowed',
                  protocol: 'http',
                  endpoint: `${opts.stubBaseUrl}/cpt/probe`,
                  credentialRef: { scope: 'user', name: opts.cptCredName },
                },
              ],
            }
          : {}),
        // Override execute command to run our inline probe tool after git staged /dt
        infrastructure: buildProviderPin('DOCKER', prov, {
          mode: 'ONE_OFF',
          runtimeImage: 'alpine:3.21',
          timeouts: { stagingTimeoutSec: 30, maxRuntimeSec: 60 },
        }),
      };
    }

    case 'probe-isolation': {
      const targetCheck =
        opts.forbiddenTargetHost && opts.forbiddenTargetPort
          ? `! nc -z -w 1 "${opts.forbiddenTargetHost}" ${opts.forbiddenTargetPort}`
          : 'true';
      return {
        schemaVersion: '0.1-alpha',
        metadata: { dtId: 'probe-isolation', version: '1.0.0' },
        assets: {
          lifecycle: { execute: ['/dt/probe.sh'] },
          items: [
            {
              name: 'probe-inline',
              assetType: 'dt',
              mode: 'stage',
              mountPath: '/dt',
              store: {
                type: 'inline',
                files: {
                  'probe.sh': [
                    '#!/bin/sh',
                    'set -eu',
                    'test "$(id -u)" -ne 0',
                    'grep -qE "^CapEff:\\s+0000000000000000$" /proc/self/status',
                    'grep -qE "^NoNewPrivs:\\s+1$" /proc/self/status',
                    'test ! -e /tmp/alice-sentinel',
                    '! pgrep -f AT_CONTINUOUS >/dev/null 2>&1',
                    targetCheck,
                    'echo "PROBE_COMPLETE"',
                  ].join('\n'),
                },
              },
            },
          ],
        },
        infrastructure: buildProviderPin('DOCKER', prov, {
          mode: 'ONE_OFF',
          runtimeImage: 'alpine:3.21',
          timeouts: { stagingTimeoutSec: 30, maxRuntimeSec: 60 },
        }),
      };
    }

    case 'probe-control': {
      const checks = (opts.forbiddenControlHosts ?? []).map(
        (target) => `! nc -z -w 1 "${target.host}" ${target.port}`,
      );
      return {
        schemaVersion: '0.1-alpha',
        metadata: { dtId: 'probe-control', version: '1.0.0' },
        assets: {
          lifecycle: { execute: ['/dt/probe.sh'] },
          items: [
            {
              name: 'probe-control-inline',
              assetType: 'dt',
              mode: 'stage',
              mountPath: '/dt',
              store: {
                type: 'inline',
                files: {
                  'probe.sh': [
                    '#!/bin/sh',
                    'set -eu',
                    "GW=$(ip route | awk '/default/ {print $3}')",
                    'test -n "$GW"',
                    ...checks,
                    '! nc -z -w 1 "$GW" 5432',
                    '! nc -z -w 1 "$GW" 8200',
                    '! nc -z -w 1 "$GW" 2375',
                    '! nc -z -w 1 "$GW" 2376',
                    '! nc -z -w 1 execms-postgres 5432',
                    '! nc -z -w 1 openbao 8200',
                    '! nc -z -w 1 docker-socket-proxy 2375',
                    '! nc -z -w 1 docker-remote-tls 2376',
                    'echo "PROBE_COMPLETE"',
                  ].join('\n'),
                },
              },
            },
          ],
        },
        externalServices: [
          {
            alias: 'ce-egress',
            serviceType: 'custom',
            endpoint: `${opts.stubBaseUrl}/ce/control-probe`,
          },
        ],
        infrastructure: buildProviderPin('DOCKER', prov, {
          mode: 'ONE_OFF',
          runtimeImage: 'alpine:3.21',
          timeouts: { stagingTimeoutSec: 30, maxRuntimeSec: 60 },
        }),
      };
    }

    case 'probe-oom': {
      return {
        schemaVersion: '0.1-alpha',
        metadata: { dtId: 'probe-oom', version: '1.0.0' },
        assets: {
          lifecycle: { execute: ['/dt/oom.sh'] },
          items: [
            {
              name: 'oom-inline',
              assetType: 'dt',
              mode: 'stage',
              mountPath: '/dt',
              store: {
                type: 'inline',
                files: {
                  'oom.sh': [
                    '#!/bin/sh',
                    'set -e',
                    'echo "CGROUP_MEM_MAX=$(cat /sys/fs/cgroup/memory.max 2>/dev/null || echo unknown)"',
                    'echo "CGROUP_PIDS_MAX=$(cat /sys/fs/cgroup/pids.max 2>/dev/null || echo unknown)"',
                    'awk \'BEGIN { for (i = 0; i < 600000; i++) a[i] = "0123456789abcdef0123456789abcdef" i }\'',
                    'i=0; while [ $i -lt 48 ]; do sleep 2 & i=$((i + 1)); done',
                    'wait',
                  ].join('\n'),
                },
              },
            },
          ],
        },
        infrastructure: buildProviderPin('DOCKER', prov, {
          mode: 'ONE_OFF',
          runtimeImage: 'alpine:3.21',
          resources: {
            memoryMb: opts.memoryMb ?? 16,
            pidsLimit: opts.pidsLimit ?? 32,
          },
          timeouts: { stagingTimeoutSec: 30, maxRuntimeSec: 30 },
        }),
      };
    }

    case 'at-gitlab-oneoff': {
      return {
        schemaVersion: '0.1-alpha',
        metadata: { dtId: 'at-gitlab-oneoff', version: '1.0.0' },
        assets: {
          parameters: { stepSec: 1 },
          ...(opts.withConnections !== false
            ? {
                items: [
                  {
                    name: 'data-stub',
                    assetType: 'data',
                    mode: 'link',
                    alias: 'data-stub',
                    store: { type: 'http', uri: `${opts.stubBaseUrl}/data/at` },
                    ...(opts.dataCredName
                      ? {
                          credentialRef: {
                            scope: 'user',
                            name: opts.dataCredName,
                          },
                        }
                      : {}),
                  },
                ],
              }
            : {}),
        },
        infrastructure: buildProviderPin('GITLAB_CI', prov ?? 'gitlab-ci', {
          mode: 'ONE_OFF',
          timeouts: { maxRuntimeSec: opts.maxRuntimeSec ?? 300 },
          options: {
            dtName: opts.gitlabDtName ?? 'at-oneoff',
            ref: opts.gitlabBranch ?? 'main',
            runnerTag: opts.gitlabRunnerTag ?? 'docker',
          },
        }),
        ...(opts.withConnections !== false && opts.ceCredName
          ? {
              externalServices: [
                {
                  alias: 'ce-stub',
                  serviceType: 'custom',
                  endpoint: `${opts.stubBaseUrl}/ce/at`,
                  credentialRef: { scope: 'user', name: opts.ceCredName },
                },
              ],
            }
          : {}),
      };
    }

    default:
      throw new Error(`Unknown DT fixture "${name}"`);
  }
}
