/** What a clean-up could not do, for the worker's log: an id and a kind of error, nothing else. */
export interface SweepFailure {
  id: string;
  errorClass: string;
}

export const sweepFailure = (id: string, error: unknown): SweepFailure => ({
  id,
  errorClass: error instanceof Error ? error.constructor.name : typeof error,
});
