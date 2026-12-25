import { AccessDeniedError, hasPermission, type ScopedSession } from '@solarhr/core';
import type { ObjectStore } from '@solarhr/core/storage';
import { buildDocumentHtml } from '@solarhr/core/templates';
import { draftLayout, previewFrame, previewPage } from '@solarhr/module-payroll-outputs';
import { pageOf } from '@solarhr/module-payroll-outputs/pure';
import { sampleStatement, statementDocumentBody } from './pure';

/** A settlement layout drawn on an invented person, as a page, before anyone approves it. */
export async function previewStatement(
  s: ScopedSession,
  input: { legalEntityId: string | null; layout: unknown },
  deps: { store?: ObjectStore } = {},
): Promise<{ html: string; landscape: boolean; page: 'A4' | 'A3' }> {
  if (!hasPermission(s.actor, 'payroll.doclayout.read')) throw new AccessDeniedError();
  const layout = draftLayout('settlement', input.layout);
  const frame = await previewFrame(s, input.legalEntityId, deps.store);
  return {
    html: previewPage(
      buildDocumentHtml({
        title: layout.title,
        bodyHtml: statementDocumentBody(sampleStatement(frame.entity.legalName), layout),
        frame: layout.frame,
        ...pageOf(layout),
        entity: frame.entity,
        logoDataUri: frame.logo,
        letterheadDataUri: frame.letterhead,
        fontCss: '',
      }),
      layout,
    ),
    landscape: false,
    page: 'A4',
  };
}
