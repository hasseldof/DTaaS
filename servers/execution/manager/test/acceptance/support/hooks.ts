import {
  After,
  Before,
  setDefaultTimeout,
  setWorldConstructor,
} from '@cucumber/cucumber';
import {
  clearStubEvents,
  setDockerTlsBlockDelete,
  setStubAuthPolicy,
  waitForHealthReady,
} from './poc-infra.js';
import { AcceptanceWorld } from './world.js';

setDefaultTimeout(45_000);
setWorldConstructor(AcceptanceWorld);

Before(async function (this: AcceptanceWorld) {
  setDockerTlsBlockDelete(false);
  await setStubAuthPolicy('git-private', 'alice-git-token-v1');
  await setStubAuthPolicy('ce', null);
  await setStubAuthPolicy('cpt', null);
  await setStubAuthPolicy('data', null);
  await clearStubEvents();
});

After(async function (this: AcceptanceWorld) {
  this.reconnectDockerLinks();
  this.cleanupTempInfra();

  // Terminate any active executions left running by the scenario
  for (const id of [...this.createdExecutionIds]) {
    for (const user of this.users.keys()) {
      const check = await this.requestAs(user, 'GET', `/executions/${id}`);
      if (check.status !== 200) continue;
      const body = check.json as { status: string; releaseState: string };
      if (body.status === 'starting' || body.status === 'running') {
        await this.requestAs(user, 'POST', `/executions/${id}/terminate`);
      }
      if (
        body.status === 'starting' ||
        body.status === 'running' ||
        body.status === 'terminating' ||
        body.releaseState === 'pending'
      ) {
        await this.waitForExecution(
          user,
          id,
          (d) =>
            (d.status === 'completed' ||
              d.status === 'failed' ||
              d.status === 'terminated') &&
            d.releaseState !== 'pending',
          15_000,
        ).catch(() => {});
      }
      break;
    }
  }

  for (const { user, id } of [...this.createdProviderIds].reverse()) {
    let res = await this.requestAs(
      user,
      'DELETE',
      `/compute-providers/${id}`,
    ).catch(() => undefined);
    for (let i = 0; i < 8 && res?.status === 409; i += 1) {
      await new Promise((r) => setTimeout(r, 250));
      res = await this.requestAs(
        user,
        'DELETE',
        `/compute-providers/${id}`,
      ).catch(() => undefined);
    }
  }
  for (const { user, id } of [...this.createdCredentialIds].reverse()) {
    let res = await this.requestAs(user, 'DELETE', `/credentials/${id}`).catch(
      () => undefined,
    );
    for (let i = 0; i < 8 && res?.status === 409; i += 1) {
      await new Promise((r) => setTimeout(r, 250));
      res = await this.requestAs(user, 'DELETE', `/credentials/${id}`).catch(
        () => undefined,
      );
    }
  }

  await setStubAuthPolicy('git-private', 'alice-git-token-v1').catch(() => {});
  await setStubAuthPolicy('ce', null).catch(() => {});
  await setStubAuthPolicy('cpt', null).catch(() => {});
  await setStubAuthPolicy('data', null).catch(() => {});
  await this.closeMqtt();
  await waitForHealthReady(this.baseUrl, 15_000).catch(() => {});
});
