import { Module } from '@nestjs/common';
import DtaasAuthModule from '../auth/auth.module.js';
import CredentialsModule from '../credentials/credentials.module.js';
import MqttModule from '../mqtt/mqtt.module.js';
import ProviderAdaptersModule from '../provider-adapters/provider-adapters.module.js';
import ProviderRegistryModule from '../provider-registry/provider-registry.module.js';
import ExecutionJobWorker from './execution-job.worker.js';
import ExecutionReconciler from './execution.reconciler.js';
import ExecutionTicker from './execution.ticker.js';
import ExecutionsController from './executions.controller.js';
import ExecutionsPersistenceModule from './executions-persistence.module.js';
import ExecutionsService from './executions.service.js';
import ActionRunner from './tasks/action.runner.js';
import ExecutionSecretResolver from './tasks/execution-secret.resolver.js';
import LifecycleScriptHandler from './tasks/lifecycle-script.handler.js';
import ObservationRunner from './tasks/observation.runner.js';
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
    ActionRunner,
    ObservationRunner,
    ExecutionReconciler,
    ExecutionJobWorker,
    ExecutionTicker,
    ExecutionsService,
  ],
  exports: [
    ExecutionsPersistenceModule,
    ExecutionsService,
    ExecutionReconciler,
  ],
})
export default class ExecutionsModule {}
