import { registerMovementsModule } from './register';

export * from './client';
export * from './permissions';
export { movementInput, type MovementInput } from './plan';
export {
  cancelMovement,
  movableePeople,
  movementOptions,
  proposeMovement,
  resubmitMovement,
} from './propose';
export * from './read';
export { APPLY_MAX_ATTEMPTS, runDueMovements } from './apply';
export { movementLetterLink, runMovementLetters, signMovementLetter } from './letters';
export { registerMovementsModule };

registerMovementsModule();
