import { createHash } from 'node:crypto';

/** A stable id for a named item (the same name always gives the same id). */
export const stableId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:incentives:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};
