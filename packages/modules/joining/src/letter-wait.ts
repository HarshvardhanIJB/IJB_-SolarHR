/*
 * For the fixtures: waiting for one offer version's letter. A sweep makes every queued letter, so
 * joiners made side by side take each other's: a version that another sweep has claimed reads
 * "rendering", and sweeping again returns at once, having nothing to do. So the wait ends on the
 * version's own state, which the product moves to ready or to failed (after its own three attempts),
 * never on a count of sweeps.
 */

export interface LetterWait {
  /** Makes whatever is queued, this version or another's. */
  sweep: () => Promise<unknown>;
  /** This version's letter state. */
  state: () => Promise<string | undefined>;
}

/**
 * The time limit only ends a wait on a claim that nobody will finish (the product itself takes such a
 * claim back after ten minutes, longer than a test hook runs).
 */
export async function awaitOfferLetter(
  { sweep, state }: LetterWait,
  { limitMs = 120_000, pauseMs = 200 }: { limitMs?: number; pauseMs?: number } = {},
): Promise<void> {
  const until = Date.now() + limitMs;
  for (;;) {
    await sweep();
    const now = await state();
    if (now === 'ready') return;
    if (now === 'failed') throw new Error('An offer letter could not be made');
    if (now !== 'queued' && now !== 'rendering')
      throw new Error(`No offer letter was asked for: its state is ${now}`);
    if (Date.now() >= until)
      throw new Error(`The offer letter is still ${now} after ${limitMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
  }
}
