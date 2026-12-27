import { registerDocumentOwner } from '@solarhr/core/documents';
import { and, eq } from '@solarhr/db/orm';
import { offers } from '@solarhr/db';
import { OFFER_OWNER_TYPE, offersPermissions as p } from './permissions';
import { offersResource } from './context';
import './approval';
import './extensions';

/*
 * What the module plugs into core, once at import: the owner of the letters (so the scope and the
 * person a letter belongs to come from the offer record, never from a client) and, through the
 * approval file, the two approval entities. Importing this file is enough; calling it twice is harmless.
 */

registerDocumentOwner(OFFER_OWNER_TYPE, async (s, offerId) => {
  const scope = await s.where(offersResource, p['offers.offer.read']);
  const [row] = await s.tx
    .select({
      legalEntityId: offers.legalEntityId,
      departmentId: offers.departmentId,
      userId: offers.candidateUserId,
    })
    .from(offers)
    .where(and(scope, eq(offers.id, offerId)));
  if (!row) return null;
  return {
    legalEntityId: row.legalEntityId,
    departmentId: row.departmentId,
    subjectUserId: row.userId,
  };
});

export {};
