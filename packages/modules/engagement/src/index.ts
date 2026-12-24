import { registerEngagementModule } from './register';

export * from './permissions';
export * from './pure';
export { now as engagementNow, setEngagementClockOverride } from './clock';
export { orgToday, trustedSession } from './context';
export { engagementAccess, type EngagementAccess } from './access';
export { audienceInput, audienceOptions, audienceSize } from './audience';
export {
  DEFAULT_SETTINGS,
  MIN_GROUP_FLOOR,
  getSettings,
  saveSettings,
  settingsInput,
  type EngagementSettings,
} from './settings';
export { engagementEvents } from './events';
export {
  closeSurvey,
  createSurvey,
  enpsTrend,
  getSurvey,
  listSurveys,
  mySurveys,
  openNextRuns,
  publishSurvey,
  statusOn,
  stopRepeating,
  submitInput,
  submitSurvey,
  surveyForm,
  surveyInput,
  surveyResults,
  updateSurvey,
  type EnpsPoint,
  type MySurvey,
  type SurveyForm,
  type SurveyInput,
  type SurveyListItem,
  type SurveyResults,
} from './surveys';

export {
  KUDOS_LIMIT,
  colleagues,
  giveKudos,
  hideInput,
  hideKudos,
  kudosInput,
  listAwardTypes,
  listValues,
  namedItemInput,
  recognitionFeed,
  recognitionOf,
  saveAwardType,
  saveValue,
  type Colleague,
  type FeedItem,
  type NamedItem,
} from './kudos';
export { AWARD_ENTITY, listNominations, nominate, nominateInput, type Nomination } from './awards';
export {
  acknowledgeAnnouncement,
  announcementInput,
  announcementReport,
  createAnnouncement,
  getAnnouncement,
  listAnnouncements,
  myAnnouncements,
  openAnnouncement,
  publishAnnouncement,
  setPinned,
  updateAnnouncement,
  withdrawAnnouncement,
  type AnnouncementDetail,
  type AnnouncementInput,
  type AnnouncementListItem,
  type MyAnnouncement,
  type ReportRow,
} from './announcements';
export {
  listPolicies,
  policyReport,
  publishPolicy,
  publishPolicyInput,
  stopPublication,
  type PolicyItem,
  type PolicyReportRow,
} from './policies';
export { runEngagementJobs, type EngagementRun } from './jobs';
export {
  engagementWork,
  homeEngagement,
  homeRecognition,
  type EngagementWork,
  type HomeEngagement,
  type HomeRecognition,
} from './work';

registerEngagementModule();
