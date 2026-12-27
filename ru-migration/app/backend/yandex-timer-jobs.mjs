export const YANDEX_TIMER_JOBS = Object.freeze({
  account_deletion_recovery: ['recoverAccountDeletions', true],
  coder_task_producer: ['enqueueSafeCoderTask', false],
  orchestrator_daily_digest: ['processOrchestratorDailyDigest', false],
  pending_media_cleanup: ['cleanupPendingMedia', true],
  runtime_health: [null, true],
  safe_agent_worker: ['runSafeAgentWorker', false],
  school_agent_report: ['refreshSchoolAgentReports', false],
  site_error_digest: ['processSiteErrorDigest', false],
});
