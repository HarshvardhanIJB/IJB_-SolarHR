import { test as teardown } from '@playwright/test';
import { closeOffersDb, removeOffersData } from './support';

/**
 * Runs after every other offers project, whether or not they passed (it is the teardown of
 * `offers-setup`): removes this package's seat, opening, requisition and people again, so the other
 * packages' set-up (which clears seats it does not know) and screens never meet them.
 */
teardown('remove the seat, opening and people of the offers tests', async () => {
  await removeOffersData();
  await closeOffersDb();
});
