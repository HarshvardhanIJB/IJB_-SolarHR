import { eq } from '@solarhr/db/orm';
import { applicationPipeline } from '@solarhr/db';
import { registerApplicationCreatedHook } from '../applications/hooks';
import { queueExtraction } from '../extraction/service';
import { placeApplication } from './internal';

/**
 * What the pipeline adds when an application arrives: it is placed in the first stage of its
 * opening, linked to its candidate, and (when the organisation switched extraction on) its resume
 * is queued for reading. Runs in the transaction that stored the application.
 */
export function registerPipelineHooks(): void {
  registerApplicationCreatedHook(async (s, application) => {
    const orgId = s.actor.orgId;
    await placeApplication(s.tx, orgId, application);
    if (!application.resumeDocumentId) return;
    const [placed] = await s.tx
      .select({ candidateId: applicationPipeline.candidateId })
      .from(applicationPipeline)
      .where(eq(applicationPipeline.applicationId, application.id));
    await queueExtraction(s.tx, orgId, {
      applicationId: application.id,
      candidateId: placed?.candidateId ?? null,
      requestedBy: null,
    });
  });
}
