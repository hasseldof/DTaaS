import { api, resolveExecutionId } from './_lib.mjs';

const execId = await resolveExecutionId(process.argv[2]);
const { status, json } = await api('POST', `/executions/${execId}/terminate`);
console.log(`POST /executions/${execId}/terminate -> HTTP ${status}`);
console.log(
  JSON.stringify(
    { id: json.id, status: json.status, releaseState: json.releaseState },
    null,
    2,
  ),
);
