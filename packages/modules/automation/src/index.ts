import { registerAutomationModule } from './register';

export * from './pure';
export * from './permissions';
export { automationEvents } from './events';
export {
  defineAutomationField,
  defineAutomationTrigger,
  listFields,
  listTriggers,
  type FieldDef,
  type FindContext,
  type Occurrence,
  type RecordType,
  type TriggerDef,
} from './catalogue';
export { runAutomationSweep, runRule, type SweepOptions, type SweepResult } from './engine';
export {
  closeSentBack,
  dismissTrouble,
  DRY_RUN_SHOWN,
  dryRun,
  editorOptions,
  getRule,
  listRules,
  saveRule,
  setRuleEnabled,
  validateDefinition,
  type DryRunMatch,
  type RuleDetail,
  type RuleSummary,
  type SaveRuleInput,
  type VersionView,
} from './rules';
export { listRuns, type RunView } from './log';
export {
  completeTask,
  listMyTasks,
  myTaskColumns,
  ruleTasks,
  setTaskItem,
  type TaskItem,
  type TaskView,
} from './tasks';
export {
  BACKOFF_MINUTES,
  createEndpoint,
  listDeliveries,
  listEndpoints,
  MAX_ATTEMPTS,
  runWebhookDeliveries,
  sendTest,
  setEndpointActive,
  type DeliveryOptions,
  type DeliveryResult,
  type DeliveryView,
  type EndpointView,
} from './webhook/deliveries';
export { checkWebhookUrl, isRefusedAddress } from './webhook/address';
export { signBody, type WebhookNet } from './webhook/send';
export { registerAutomationModule };

registerAutomationModule();
