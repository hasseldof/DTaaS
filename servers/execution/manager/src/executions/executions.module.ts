import { Module } from '@nestjs/common';
import DtaasAuthModule from '../auth/auth.module.js';
import CredentialsModule from '../credentials/credentials.module.js';
import MqttModule from '../mqtt/mqtt.module.js';
import ProviderAdaptersModule from '../provider-adapters/provider-adapters.module.js';
import ProviderRegistryModule from '../provider-registry/provider-registry.module.js';
import ExecutionJobWorker from './execution-job.worker.js';
import ExecutionReconciliationService from './execution-reconciliation.service.js';
import ExecutionScheduler from './execution.scheduler.js';
import ExecutionsController from './executions.controller.js';
import ExecutionsPersistenceModule from './executions-persistence.module.js';
import ExecutionsService from './executions.service.js';
import { EXECUTION_ACTION_HANDLERS } from './executions.tokens.js';
import ActionExecutionService from './tasks/action-execution.service.js';
import type { IActionHandler } from './tasks/action-handler.interface.js';
import ExecutionObservationService from './tasks/execution-observation.service.js';
import ExecutionSecretResolver from './tasks/execution-secret.resolver.js';
import LifecycleScriptHandler from './tasks/lifecycle-script.handler.js';
import ProvisionHandler from './tasks/provision.handler.js';
import ReleaseHandler from './tasks/release.handler.js';
import StopHandler from './tasks/stop.handler.js';

@Module({
  imports: [
    DtaasAuthModule,
    ExecutionsPersistenceModule,
    CredentialsModule,
    ProviderRegistryModule,
    ProviderAdaptersModule,
    MqttModule,
  ],
  controllers: [ExecutionsController],
  providers: [
    ExecutionSecretResolver,
    ProvisionHandler,
    LifecycleScriptHandler,
    StopHandler,
    ReleaseHandler,
    {
      provide: EXECUTION_ACTION_HANDLERS,
      inject: [
        ProvisionHandler,
        LifecycleScriptHandler,
        StopHandler,
        ReleaseHandler,
      ],
      useFactory: (
        provision: ProvisionHandler,
        lifecycle: LifecycleScriptHandler,
        stop: StopHandler,
        release: ReleaseHandler,
      ): readonly IActionHandler[] => [provision, lifecycle, stop, release],
    },
    ActionExecutionService,
    ExecutionObservationService,
    ExecutionReconciliationService,
    ExecutionJobWorker,
    ExecutionScheduler,
    ExecutionsService,
  ],
  exports: [ExecutionsPersistenceModule, ExecutionsService],
})
export default class ExecutionsModule {}
