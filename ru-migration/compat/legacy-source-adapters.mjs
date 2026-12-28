import {createPostgresAccountDeletionRequestSnapshotReader,exportLegacyAccountDeletionRequests} from './account-deletion-request-source-export.mjs';
import {createPostgresAgentDailyReportReader,exportAgentDailyReports} from './agent-daily-report-source-export.mjs';
import {createPostgresAgentIdeaReader,exportLegacyAgentIdeas} from './agent-idea-source-export.mjs';
import {createPostgresAvatarQueueReader,exportLegacyAvatarQueue} from './avatar-queue-source-export.mjs';
import {createPostgresEventRegistrationSnapshotReader,exportLegacyEventRegistrations} from './event-registration-source-export.mjs';
import {createPostgresFavoriteSnapshotReader,exportLegacyFavorites} from './favorite-source-export.mjs';
import {createPostgresFeedbackSnapshotReader,exportLegacyFeedback} from './feedback-source-export.mjs';
import {createPostgresIdeaQueueReader,exportLegacyIdeaQueue} from './idea-queue-source-export.mjs';
import {createPostgresIdeaSnapshotReader,exportLegacyIdeas} from './idea-source-export.mjs';
import {createPostgresLegacyEventSnapshotReader,exportLegacyEvents} from './legacy-event-source-export.mjs';
import {createPostgresLegacyProfileSnapshotReader,exportLegacyProfiles} from './legacy-profile-source-export.mjs';
import {createPostgresListingSnapshotReader,exportPublicListings} from './listing-source-export.mjs';
import {createPostgresMessageSnapshotReader,exportLegacyMessages} from './message-source-export.mjs';
import {createPostgresNotificationReadSnapshotReader,exportLegacyNotificationReads} from './notification-read-source-export.mjs';
import {createPostgresSafetyIncidentReader,exportLegacySafetyIncidents} from './safety-incident-source-export.mjs';
import {createPostgresSchoolAdminAuditReader,exportLegacySchoolAdminAudit} from './school-admin-audit-source-export.mjs';
import {exportPrivateSchoolAgentReports} from './school-agent-report-source-export.mjs';
import {exportPublicSchoolCatalog} from './school-catalog-source-export.mjs';
import {createPostgresSchoolPulseSnapshotReader,exportLegacySchoolPulse} from './school-pulse-source-export.mjs';
import {createPostgresSchoolRoleRequestSnapshotReader,exportLegacySchoolRoleRequests} from './school-role-request-source-export.mjs';
import {createPostgresSubmissionQuotaSnapshotReader,exportLegacySubmissionQuotas} from './submission-quota-source-export.mjs';
import {createPostgresSuspensionSnapshotReader,exportLegacySuspensions} from './suspension-source-export.mjs';
import {createPostgresSchoolAccountReader,reviewSchoolAccountDisposition} from './school-accounts-disposition.mjs';
import {createPostgresAgentEventArchiveReader,prepareAgentEventArchive} from './legacy-agent-event-archive.mjs';
import {createPostgresSchoolCatalogPageReader,createPostgresSchoolAgentReportReader} from './postgres-catalog-report-readers.mjs';
import {createPostgresRestartSourceReader,reviewRestartSource} from './restart-source-disposition.mjs';
import {exportCompleteMigrationSources} from './coordinated-migration-catalog.mjs';
import {createLegacyStorageObjectReader} from './legacy-storage-object-reader.mjs';
import {createSourceSnapshotReferences} from './source-snapshot-references.mjs';

// Each adapter is bound to the supplied scoped pool, never to a connection string.
// Context contains independently prepared identity links, review decisions and
// private media handlers. Missing inputs fail in the underlying exporter.
export function createLegacySourceAdapters(context={}, {storage,restartReviewVerification}={}){
  const adapters={};
  const references=createSourceSnapshotReferences();
  // Storage access is opt-in. The caller must separately supply the isolated
  // destination store and review decisions in the relevant job contexts.
  const media=storage===undefined?null:{
    readSourceObject:createLegacyStorageObjectReader(storage),
    sourceOrigin:new URL(storage.sourceOrigin).origin,
  };
  const mediaJobs=new Set(['listing-source-export.mjs','idea-source-export.mjs','avatar-queue-source-export.mjs']);
  const snapshot=(name,reader,run)=>{
    adapters[name]=async pool=>{
      const bound=references.options(name);
      if(!bound)return references.fail();
      const options={...context[name],...(media&&mediaJobs.has(name)?media:{}),...bound};
      if(media&&name==='legacy-profile-source-export.mjs'&&options.avatarMedia)
        options.avatarMedia={...options.avatarMedia,...media};
      const result=await run({...options,snapshotReader:reader(pool)});
      if(result.ok&&!references.record(name,result))return references.fail();
      return result;
    };
  };
  snapshot('account-deletion-request-source-export.mjs',createPostgresAccountDeletionRequestSnapshotReader,exportLegacyAccountDeletionRequests);
  snapshot('agent-idea-source-export.mjs',createPostgresAgentIdeaReader,exportLegacyAgentIdeas);
  snapshot('avatar-queue-source-export.mjs',createPostgresAvatarQueueReader,exportLegacyAvatarQueue);
  snapshot('event-registration-source-export.mjs',createPostgresEventRegistrationSnapshotReader,exportLegacyEventRegistrations);
  snapshot('favorite-source-export.mjs',createPostgresFavoriteSnapshotReader,exportLegacyFavorites);
  snapshot('feedback-source-export.mjs',createPostgresFeedbackSnapshotReader,exportLegacyFeedback);
  snapshot('idea-queue-source-export.mjs',createPostgresIdeaQueueReader,exportLegacyIdeaQueue);
  snapshot('idea-source-export.mjs',createPostgresIdeaSnapshotReader,exportLegacyIdeas);
  snapshot('legacy-event-source-export.mjs',createPostgresLegacyEventSnapshotReader,exportLegacyEvents);
  snapshot('legacy-profile-source-export.mjs',createPostgresLegacyProfileSnapshotReader,exportLegacyProfiles);
  snapshot('listing-source-export.mjs',createPostgresListingSnapshotReader,exportPublicListings);
  snapshot('message-source-export.mjs',createPostgresMessageSnapshotReader,exportLegacyMessages);
  snapshot('notification-read-source-export.mjs',createPostgresNotificationReadSnapshotReader,exportLegacyNotificationReads);
  snapshot('safety-incident-source-export.mjs',createPostgresSafetyIncidentReader,exportLegacySafetyIncidents);
  snapshot('school-admin-audit-source-export.mjs',createPostgresSchoolAdminAuditReader,exportLegacySchoolAdminAudit);
  snapshot('school-pulse-source-export.mjs',createPostgresSchoolPulseSnapshotReader,exportLegacySchoolPulse);
  snapshot('school-role-request-source-export.mjs',createPostgresSchoolRoleRequestSnapshotReader,exportLegacySchoolRoleRequests);
  snapshot('submission-quota-source-export.mjs',createPostgresSubmissionQuotaSnapshotReader,exportLegacySubmissionQuotas);
  snapshot('suspension-source-export.mjs',createPostgresSuspensionSnapshotReader,exportLegacySuspensions);
  snapshot('school-accounts-disposition.mjs',createPostgresSchoolAccountReader,reviewSchoolAccountDisposition);
  adapters['agent-daily-report-source-export.mjs']=pool=>exportAgentDailyReports({
    ...context['agent-daily-report-source-export.mjs'],readPage:createPostgresAgentDailyReportReader(pool)});
  adapters['school-catalog-source-export.mjs']=async pool=>{
    const result=await exportPublicSchoolCatalog({
      ...context['school-catalog-source-export.mjs'],readPage:createPostgresSchoolCatalogPageReader(pool)});
    return result.ok&&!references.record('school-catalog-source-export.mjs',result)?references.fail():result;
  };
  adapters['school-agent-report-source-export.mjs']=pool=>exportPrivateSchoolAgentReports({
    ...context['school-agent-report-source-export.mjs'],reader:createPostgresSchoolAgentReportReader(pool)});
  adapters['legacy-agent-event-archive.mjs']=async pool=>{
    const result=await prepareAgentEventArchive({...context['legacy-agent-event-archive.mjs'],
      reader:createPostgresAgentEventArchiveReader(pool)});
    return result.ok?{...result,source_table:'private.fam_agent_task_events'}:result;
  };
  for(const table of ['private.fam_agent_tasks','private.fam_site_error_counts','private.fam_agent_inspector_signals']){
    const key='restart:'+table;
    adapters[key]=pool=>reviewRestartSource({reader:createPostgresRestartSourceReader(pool),table,decision:context[key]?.decision,verification:restartReviewVerification});
  }
  return Object.freeze(adapters);
}

export function exportLegacyMigrationSources({pool,context,storage,schemaSecurityReview,schemaSecurityVerification,restartReviewVerification,maxDurationMs=60000}={}){
  return exportCompleteMigrationSources({pool,adapters:createLegacySourceAdapters(context,{storage,restartReviewVerification}),schemaSecurityReview,schemaSecurityVerification,maxDurationMs});
}
