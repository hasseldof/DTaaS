import { spawn } from 'node:child_process';

const container =
  process.argv[2] || 'dtaas-execms-poc-execution-manager-1';

const child = spawn('docker', ['logs', '-f', '--tail', '100', container], {
  stdio: 'inherit',
});

child.on('exit', (code) => process.exit(code ?? 0));
