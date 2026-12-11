import { pathToFileURL } from 'node:url';
import { api, resolveExecutionId } from './_lib.mjs';

const TERMINAL = new Set(['completed', 'failed', 'terminated']);

export async function watchExecution(execId) {
  let afterId = null;
  let lastHeader = '';

  while (true) {
    const query = afterId !== null ? `?outputAfterId=${afterId}` : '';
    const { json: d } = await api('GET', `/executions/${execId}${query}`);

    const header =
      `status=${d.status}  release=${d.releaseState}  reachable=${d.reachability.isReachable}` +
      (d.outcome ? `  outcome=${d.outcome.reason}` : '');
    if (header !== lastHeader) {
      console.log(`\n[${new Date().toISOString()}] ${header}`);
      lastHeader = header;
    }

    for (const chunk of d.output) {
      process.stdout.write(`[${chunk.source}] ${chunk.content}`);
      if (!chunk.content.endsWith('\n')) process.stdout.write('\n');
    }
    if (d.nextOutputAfterId !== null && d.nextOutputAfterId !== undefined) {
      afterId = d.nextOutputAfterId;
    }

    if (TERMINAL.has(d.status) && d.releaseState !== 'pending') {
      console.log('\n=== Final execution record ===');
      console.log(
        JSON.stringify(
          {
            id: d.id,
            dtId: d.dtId,
            status: d.status,
            releaseState: d.releaseState,
            outcome: d.outcome,
            actions: d.actions.map((a) => ({
              kind: a.kind,
              status: a.status,
              exitCode: a.exitCode,
              failureReason: a.failureReason,
            })),
          },
          null,
          2,
        ),
      );
      return d;
    }

    await new Promise((r) => setTimeout(r, 1500));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const execId = await resolveExecutionId(process.argv[2]);
  console.log(`Watching execution ${execId}...`);
  await watchExecution(execId);
}
