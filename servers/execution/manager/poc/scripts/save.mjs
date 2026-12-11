import { api, resolveExecutionId } from './_lib.mjs';

const execId = await resolveExecutionId(process.argv[2]);
const { status, json } = await api('POST', `/executions/${execId}/save`);
console.log(`POST /executions/${execId}/save -> HTTP ${status}`);
console.log(JSON.stringify(json, null, 2));
