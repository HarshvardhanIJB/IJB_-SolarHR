import { registerPerformanceModule } from './register';

export * from './constants';
export * from './pure';
export * from './permissions';
export { now as performanceNow, setPerformanceClockOverride } from './clock';
export { orgToday, ownPersonOrNull, trustedSession } from './context';
export {
  alignmentTree,
  checkIn,
  createGoal,
  getGoal,
  getGoalChange,
  goalsOfPerson,
  listGoals,
  updateGoal,
  type AlignmentNode,
  type ChangeOutcome,
  type CheckinInput,
  type CheckinView,
  type GoalChangeView,
  type GoalDetail,
  type GoalInput,
  type GoalPatch,
  type GoalView,
  type ListGoalsInput,
} from './goals';
export {
  addPerson,
  closeCycle,
  createCycle,
  deleteTemplate,
  excludePerson,
  getCycle,
  includePerson,
  listCycles,
  openCycle,
  populationDrift,
  previewPopulation,
  saveTemplate,
  setReviewManager,
  setupOptions,
  startCalibration,
  updateCycle,
  type CycleInput,
  type CycleProgress,
  type CycleView,
  type PopulationDrift,
  type PopulationRow,
  type SetupOptions,
  type TemplateInput,
  type TemplateView,
} from './cycles';
export {
  acknowledgeReview,
  decidePeer,
  getReview,
  myCycles,
  myReview,
  nominatePeer,
  peerRequests,
  relationsOf,
  saveManagerReview,
  savePeerFeedback,
  saveSelfReview,
  teamReviews,
  withdrawNomination,
  type InputPayload,
  type InputView,
  type NominationView,
  type PeerRequest,
  type ReviewView,
  type TeamReviewRow,
  type TeamReviews,
} from './reviews';
export {
  adjustRating,
  calibrationView,
  isHrViewer,
  type CalibrationRow,
  type CalibrationView,
} from './calibration';
export { amendReview, releaseCycle, type AmendField, type ReleaseSummary } from './release';
export { feedbackAbout, giveFeedback, myFeedback, type FeedbackView } from './feedback';
export {
  addNote,
  createOneOnOne,
  listOneOnOnes,
  type NoteView,
  type OneOnOneView,
} from './oneonones';
export { performanceWork, type PerformanceWork, type DueFact } from './work';
export { runPerformanceReminders } from './reminders';
export { getColleague, searchColleagues, type Colleague, type ColleagueCard } from './colleagues';
export { performanceEvents } from './events';
export { registerPerformanceModule };

registerPerformanceModule();
