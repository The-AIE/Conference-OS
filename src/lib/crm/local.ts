/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";

/**
 * Compatibility barrel for callers that have not migrated to focused CRM
 * boundaries. Production code must import the owning module directly; the
 * import-graph sensor keeps this file from regaining implementation logic.
 */
export {
  getCrmContactRoleHistory,
  type CrmContactRoleHistoryContactDto,
  type CrmContactRoleHistoryResult,
  type CrmContactRoleHistoryRoleDto,
} from "@/lib/crm/contact-history";
export {
  recordCrmActivity,
  type RecordCrmActivityInput,
} from "@/lib/crm/activity";
export {
  addCrmNote,
  addCrmTask,
  assignCrmTag,
  type CrmMutationResult,
} from "@/lib/crm/subject-commands";
export {
  setCrmPipelineStage,
  type CrmPipelineStageResult,
  type CrmPipelineStageResultData,
  type SetCrmPipelineStageInput,
} from "@/lib/crm/pipeline-command";
export {
  listCrmOrgs,
  listCrmPipelineDeals,
  type CrmOrgRow,
  type CrmPipelineBoardData,
  type CrmPipelineDealRow,
} from "@/lib/crm/pipeline-read";
export { resolveCrmSubject, type CrmSubjectDetail } from "@/lib/crm/subject";
export {
  buildSubjectTimeline,
  getCrmSubjectBundle,
  loadCrmSubjectEnrichment,
} from "@/lib/crm/subject-bundle";
export {
  listCrmPeople,
  type CrmPersonRow,
  type ListCrmPeopleOptions,
  type ListCrmPeopleResult,
} from "@/lib/crm/people-read";
export { listEventCrmTags } from "@/lib/crm/tag-read";
export { listUnrenewedSponsors } from "@/lib/crm/renewal-read";
export { listSupportCases } from "@/lib/crm/support-case-read";
export type { CrmPipelineStage, CrmSubjectKind } from "@prisma/client";
export {
  isCrmPersonKind,
  isCrmPipelineStage,
  isCrmSubjectKind,
} from "@/lib/crm/local-core";
