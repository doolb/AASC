import { pathToFileURL } from 'node:url';

export { EnvironmentRegistry, normalizeEnvironment } from './runtime/environment.js';
export { RoleHost, RoleRuntime, normalizeRole } from './runtime/index.js';
export {
  AutonomyCoordinator,
  InstinctLayer,
  MuscleMemoryLayer,
  IntelligenceLayer,
} from './computation/autonomy-layers.js';
export { GoalManager, manageGoals } from './computation/goal-manager.js';
export { ProgressStore, createFileProgressStorage } from './computation/progress-store.js';
export { ActiveGoalController } from './runtime/active-goal.js';
export { NavigationGapQueue } from './runtime/navigation-gap-queue.js';
export { GameTaskBridge } from './runtime/game-task-bridge.js';
export { PigNavigation } from './runtime/pig-navigation.js';
export { NeteaseCloudAdTime } from './runtime/netease-cloud-ad-time.js';
export { Localizer } from './computation/navigation/localizer.js';
export { BattleNavigator } from './computation/battle-navigator.js';
export { BattleHudRecognizer } from './recognition/battle-hud-recognizer.js';
export { ButtonStateRecognizer } from './recognition/button-state-recognizer.js';
export { GameStateRecognizer } from './recognition/game-state-recognizer.js';
export { SceneFingerprintClassifier } from './recognition/scene-fingerprint-classifier.js';
export { AdbVideoFrameSource } from './recognition/adb-video-frame-source.js';
export { VisionPipeline } from './recognition/vision-pipeline.js';
export { CombatSensor } from './recognition/combat-sensor.js';
export { checkDailyProfiles, comparePosition, replayDaily } from './recognition/daily-calibration.js';
export { ExecutionTraceRecorder, loadReplayTrace } from './recognition/execution-trace-recorder.js';
export { BattleScoringLayer, ScriptScoringAdapter, scoreBattle } from './computation/battle-scoring-layer.js';
export { FreezeAwareClock } from './computation/combat/freeze-clock.js';
export { CombatStateTracker, ElementCombatModel } from './computation/combat/combat-state.js';
export { RotationDslEngine } from './computation/combat/rotation-dsl.js';
export { PrioritySwitchPlanner } from './computation/combat/switch-planner.js';
export { CombatStrategyRegistry } from './computation/combat/strategy-registry.js';
export { RemoteGamepadClient } from './execution/remote-gamepad-client.js';
export { InputActionMapper } from './execution/input-action-mapper.js';
export { CombatExecutor } from './execution/combat-executor.js';
export { CombatRuntime } from './runtime/combat-runtime.js';
export { loadNativeCombatProfile, createNativeCombatRuntime } from './runtime/native-combat.js';
export { ScrollListTraverser } from './runtime/scroll-list-traverser.js';
export { EntityLocator } from './runtime/entity-locator.js';
export { SafeIncrementExecutor } from './runtime/safe-increment-executor.js';
export { RewardClaimExecutor } from './runtime/reward-claim-executor.js';
export { SessionGuard } from './runtime/session-guard.js';
export { createDailyRuntime, dailyDriver } from './runtime/daily-runtime.js';
export { ProfileRegistry, validateDailyProfile } from './runtime/profile-registry.js';
export { DailyJournal, checkDailyContext } from './runtime/daily-journal.js';
export { QuantityController, readResource } from './runtime/quantity-controller.js';
export { GoalOrchestrator } from './runtime/goal-orchestrator.js';

export function createApplication(options = {}) {
  return { options };
}

export function main() {
  console.log('AASC-HIE hierarchical autonomy engine ready.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
