import { z } from 'zod';

/** What the browser answered when asked where it is. Refusing is allowed and recorded. */
export const positionInput = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('recorded'),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    accuracyM: z.number().min(0).max(1_000_000),
  }),
  z.object({
    state: z.literal('none'),
    reason: z.enum(['refused', 'unavailable', 'not_asked']),
  }),
]);
