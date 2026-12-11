export type DtConfigPayload = Record<string, unknown>[];

export interface DtFixtureOptions {
  readonly stubBaseUrl: string;
  readonly providerName?: string;
  readonly withConnections?: boolean;
  readonly dataCredName?: string;
  readonly ceCredName?: string;
  readonly cptCredName?: string;
  readonly gitCredName?: string;
  readonly gitUri?: string;
  readonly gitBranch?: string;
  readonly gitTag?: string;
  readonly gitCommit?: string;
  readonly gitSubpath?: string;
  readonly memoryMb?: number;
  readonly resourceLimits?: boolean;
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
    'echo "AT_ONEOFF_ENV:uid=$(id -u):pids=$(cat /sys/fs/cgroup/pids.max 2>/dev/null || echo na):os=$(uname -s):arch=$(uname -m):alpine=$(cat /etc/alpine-release 2>/dev/null || echo na)"',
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
    '      timeout 5 wget -q -O /dev/null --header="Authorization: Bearer $tok" "${ep}?executionId=${DTAAS_EXECUTION_ID:-}"',
    '    else',
    '      timeout 5 wget -q -O /dev/null "${ep}?executionId=${DTAAS_EXECUTION_ID:-}"',
    '    fi',
    '  done',
    'fi',
    exitLine,
    '',
  ].join('\n');
}

function buildInfrastructurePart(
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
    schema: 'dtaas/dt/infrastructure/v1alpha1',
    ...(providerName ? { provider: { scope, name: providerName } } : {}),
    image: 'alpine:3.21',
    os: 'linux',
    arch: 'amd64',
    ...extra,
  };
}

function buildConnectionParts(
  opts: DtFixtureOptions,
): Record<string, unknown>[] {
  const withConn = opts.withConnections !== false;
  if (!withConn) {
    return [];
  }
  return [
    {
      schema: 'dtaas/dt/asset/v1alpha1',
      name: 'at-linked-data',
      mode: 'link',
      source: {
        type: 'http',
        uri: `${opts.stubBaseUrl}/data/at`,
        ...(opts.dataCredName
          ? { credentialRef: { scope: 'user', name: opts.dataCredName } }
          : {}),
      },
    },
    {
      schema: 'dtaas/dt/external-service/v1alpha1',
      name: 'ce-stub',
      endpoint: `${opts.stubBaseUrl}/ce/at`,
      ...(opts.ceCredName
        ? { credentialRef: { scope: 'user', name: opts.ceCredName } }
        : {}),
    },
    {
      schema: 'dtaas/dt/physical-twin/v1alpha1',
      name: 'cpt-stub',
      connections: [
        {
          endpoint: `${opts.stubBaseUrl}/cpt/at`,
          ...(opts.cptCredName
            ? { credentialRef: { scope: 'user', name: opts.cptCredName } }
            : {}),
        },
      ],
    },
  ];
}

export function buildDtConfig(
  name: string,
  opts: DtFixtureOptions,
): DtConfigPayload {
  const prov = opts.providerName;

  switch (name) {
    case 'at-oneoff':
    case 'at-git-public':
    case 'at-git-private': {
      const connParts = buildConnectionParts(opts);
      const useGit =
        name === 'at-git-public' ||
        name === 'at-git-private' ||
        Boolean(opts.gitUri);
      const dtAssetPart: Record<string, unknown> = useGit
        ? {
            schema: 'dtaas/dt/asset/v1alpha1',
            name: 'dt-repo',
            mode: 'stage',
            targetPath: '/dt',
            source: {
              type: 'git',
              uri:
                opts.gitUri ??
                (name === 'at-git-private'
                  ? 'https://test-stubs:8443/git/at-private.git'
                  : 'https://test-stubs:8443/git/at-public.git'),
              ...(opts.gitBranch ? { branch: opts.gitBranch } : {}),
              ...(opts.gitTag ? { tag: opts.gitTag } : {}),
              ...(opts.gitCommit ? { commit: opts.gitCommit } : {}),
              ...(opts.gitSubpath ? { subpath: opts.gitSubpath } : {}),
              ...(opts.gitCredName
                ? { credentialRef: { scope: 'user', name: opts.gitCredName } }
                : {}),
            },
          }
        : {
            schema: 'dtaas/dt/asset/v1alpha1',
            name: 'dt-inline',
            mode: 'stage',
            targetPath: '/dt',
            source: {
              type: 'inline',
              files: { 'lifecycle/execute': buildOneOffExecuteScript(0) },
            },
          };

      return [
        {
          schema: 'dtaas/dt/manifest/v1alpha1',
          id: name,
          version: '1.0.0',
          mode: 'one_off',
          lifecycle: { execute: ['/dt/lifecycle/execute'] },
          parameters: { stepSec: 1 },
        },
        dtAssetPart,
        buildInfrastructurePart(prov, {
          ...(opts.resourceLimits === false
            ? {}
            : {
                resources: {
                  pidsLimit: opts.pidsLimit ?? 64,
                  ...(opts.gpuCount !== undefined
                    ? { gpuCount: opts.gpuCount }
                    : {}),
                },
              }),
          timeouts: {
            stagingSec: 30,
            maxRuntimeSec: opts.maxRuntimeSec ?? 60,
          },
        }),
        ...connParts,
      ];
    }

    case 'at-oneoff-offline': {
      return [
        {
          schema: 'dtaas/dt/manifest/v1alpha1',
          id: 'at-oneoff-offline',
          version: '1.0.0',
          mode: 'one_off',
          lifecycle: { execute: ['/dt/lifecycle/execute'] },
        },
        {
          schema: 'dtaas/dt/asset/v1alpha1',
          name: 'dt-inline',
          mode: 'stage',
          targetPath: '/dt',
          source: {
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
        buildInfrastructurePart(prov, {
          timeouts: { stagingSec: 30, maxRuntimeSec: 60 },
        }),
      ];
    }

    case 'at-oneoff-slow':
    case 'at-oneoff-long': {
      // GitLab receives a running job's output about once a minute, and a
      // cancel took up to 100 s to end the job. at-oneoff-long runs long
      // enough that a cancel or a later output batch still finds it running.
      const durationSec = name === 'at-oneoff-long' ? 180 : 60;
      return [
        {
          schema: 'dtaas/dt/manifest/v1alpha1',
          id: name,
          version: '1.0.0',
          mode: 'one_off',
          lifecycle: { execute: ['/dt/lifecycle/execute'] },
        },
        {
          schema: 'dtaas/dt/asset/v1alpha1',
          name: 'dt-inline',
          mode: 'stage',
          targetPath: '/dt',
          source: {
            type: 'inline',
            files: {
              'lifecycle/execute': [
                '#!/bin/sh',
                'set -u',
                'trap \'echo "AT_SLOW_SIGTERM"; exit 0\' TERM INT',
                'echo "AT_SLOW_STARTED"',
                'i=0',
                `while [ "$i" -lt ${durationSec} ]; do`,
                '  i=$((i + 1))',
                '  echo "AT_SLOW_TICK_$i"',
                '  sleep 1 &',
                '  wait $! || true',
                'done',
                'echo "AT_ONEOFF_DONE"',
              ].join('\n'),
            },
          },
        },
        buildInfrastructurePart(prov, {
          timeouts: {
            stagingSec: 30,
            maxRuntimeSec: opts.maxRuntimeSec ?? durationSec + 60,
          },
        }),
      ];
    }

    case 'at-oneoff-failing': {
      return [
        {
          schema: 'dtaas/dt/manifest/v1alpha1',
          id: 'at-oneoff-failing',
          version: '1.0.0',
          mode: 'one_off',
          lifecycle: { execute: ['/dt/lifecycle/execute'] },
        },
        {
          schema: 'dtaas/dt/asset/v1alpha1',
          name: 'dt-inline',
          mode: 'stage',
          targetPath: '/dt',
          source: {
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
        buildInfrastructurePart(prov, {
          timeouts: { stagingSec: 30, maxRuntimeSec: 60 },
        }),
      ];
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

      return [
        {
          schema: 'dtaas/dt/manifest/v1alpha1',
          id: name,
          version: '1.0.0',
          mode: 'continuous',
          lifecycle,
        },
        {
          schema: 'dtaas/dt/asset/v1alpha1',
          name: 'dt-inline',
          mode: 'stage',
          targetPath: '/dt',
          source: { type: 'inline', files },
        },
        buildInfrastructurePart(prov, {
          resources: { pidsLimit: 64 },
          timeouts: {
            stagingSec: 30,
            saveSec: opts.saveTimeoutSec ?? 15,
            terminateSec: opts.terminateTimeoutSec ?? 15,
          },
        }),
      ];
    }

    case 'probe-creds': {
      const parts: DtConfigPayload = [
        {
          schema: 'dtaas/dt/manifest/v1alpha1',
          id: 'probe-creds',
          version: '1.0.0',
          mode: 'one_off',
          lifecycle: { execute: ['/probe/run.sh'] },
        },
        {
          schema: 'dtaas/dt/asset/v1alpha1',
          name: 'store-allowed',
          mode: 'stage',
          targetPath: '/dt',
          source: {
            type: 'git',
            uri: 'https://test-stubs:8443/git/at-private.git',
            ...(opts.gitCredName
              ? { credentialRef: { scope: 'user', name: opts.gitCredName } }
              : {}),
          },
        },
        {
          schema: 'dtaas/dt/asset/v1alpha1',
          name: 'probe-runner',
          mode: 'stage',
          targetPath: '/probe',
          source: {
            type: 'inline',
            files: {
              'run.sh': [
                '#!/bin/sh',
                'set -eu',
                'test -x /dt/lifecycle/execute',
                "env_dump=\"$(tr '\\0' '\\n' < /proc/self/environ)\"",
                '! printf "%s" "$env_dump" | grep -qiE "OPENBAO|DATABASE|PGPASSWORD|RABBITMQ|POSTGRES"',
                'test "$DTAAS_RUNTIME_CONFIG" = "/run/dt-runtime/runtime-config.json"',
                'ls -ld /run/dt-runtime | grep -q "drwx------"',
                'ls -l /run/dt-runtime/runtime-config.json | grep -q "^-rw-------"',
                'df -T /run/dt-runtime | grep -qi tmpfs',
                'cfg="$(cat /run/dt-runtime/runtime-config.json)"',
                'echo "PROBE_CREDS_CFG=$cfg"',
                'echo "PROBE_CREDS_ENV=$env_dump"',
                'for f in /run/dt-runtime/*; do [ -f "$f" ] && echo "PROBE_RUNTIME_FILE:$f=$(cat "$f")"; done',
                'echo "PROBE_CREDS_OK"',
              ].join('\n'),
            },
          },
        },
        buildInfrastructurePart(prov, {
          timeouts: { stagingSec: 30, maxRuntimeSec: 60 },
        }),
      ];

      if (opts.ceCredName) {
        parts.push({
          schema: 'dtaas/dt/external-service/v1alpha1',
          name: 'svc-allowed',
          endpoint: `${opts.stubBaseUrl}/ce/probe`,
          credentialRef: { scope: 'user', name: opts.ceCredName },
        });
      }
      if (opts.cptCredName) {
        parts.push({
          schema: 'dtaas/dt/physical-twin/v1alpha1',
          name: 'pt-allowed',
          connections: [
            {
              endpoint: `${opts.stubBaseUrl}/cpt/probe`,
              credentialRef: { scope: 'user', name: opts.cptCredName },
            },
          ],
        });
      }
      return parts;
    }

    case 'probe-isolation': {
      const targetCheck =
        opts.forbiddenTargetHost && opts.forbiddenTargetPort
          ? `! nc -z -w 1 "${opts.forbiddenTargetHost}" ${opts.forbiddenTargetPort}`
          : 'true';
      return [
        {
          schema: 'dtaas/dt/manifest/v1alpha1',
          id: 'probe-isolation',
          version: '1.0.0',
          mode: 'one_off',
          lifecycle: { execute: ['/dt/probe.sh'] },
        },
        {
          schema: 'dtaas/dt/asset/v1alpha1',
          name: 'probe-inline',
          mode: 'stage',
          targetPath: '/dt',
          source: {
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
        buildInfrastructurePart(prov, {
          timeouts: { stagingSec: 30, maxRuntimeSec: 60 },
        }),
      ];
    }

    case 'probe-control': {
      const checks = (opts.forbiddenControlHosts ?? []).map(
        (target) => `! nc -z -w 1 "${target.host}" ${target.port}`,
      );
      return [
        {
          schema: 'dtaas/dt/manifest/v1alpha1',
          id: 'probe-control',
          version: '1.0.0',
          mode: 'one_off',
          lifecycle: { execute: ['/dt/probe.sh'] },
        },
        {
          schema: 'dtaas/dt/asset/v1alpha1',
          name: 'probe-control-inline',
          mode: 'stage',
          targetPath: '/dt',
          source: {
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
        {
          schema: 'dtaas/dt/external-service/v1alpha1',
          name: 'ce-egress',
          endpoint: `${opts.stubBaseUrl}/ce/control-probe`,
        },
        buildInfrastructurePart(prov, {
          timeouts: { stagingSec: 30, maxRuntimeSec: 60 },
        }),
      ];
    }

    case 'probe-oom': {
      return [
        {
          schema: 'dtaas/dt/manifest/v1alpha1',
          id: 'probe-oom',
          version: '1.0.0',
          mode: 'one_off',
          lifecycle: { execute: ['/dt/oom.sh'] },
        },
        {
          schema: 'dtaas/dt/asset/v1alpha1',
          name: 'oom-inline',
          mode: 'stage',
          targetPath: '/dt',
          source: {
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
        buildInfrastructurePart(prov, {
          resources: {
            memoryMb: opts.memoryMb ?? 16,
            pidsLimit: opts.pidsLimit ?? 32,
          },
          timeouts: { stagingSec: 30, maxRuntimeSec: 30 },
        }),
      ];
    }

    default:
      throw new Error(`Unknown DT fixture "${name}"`);
  }
}
