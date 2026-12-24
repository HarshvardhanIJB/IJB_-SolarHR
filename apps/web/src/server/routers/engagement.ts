import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { hasPermission } from '@solarhr/core';
import {
  acknowledgeAnnouncement,
  announcementInput,
  announcementReport,
  audienceInput,
  audienceOptions,
  audienceSize,
  closeSurvey,
  colleagues,
  createAnnouncement,
  createSurvey,
  engagementAccess,
  engagementPermissions,
  enpsTrend,
  getAnnouncement,
  getSettings,
  getSurvey,
  giveKudos,
  hideInput,
  hideKudos,
  homeEngagement,
  kudosInput,
  listAnnouncements,
  listAwardTypes,
  listNominations,
  listPolicies,
  listSurveys,
  listValues,
  myAnnouncements,
  mySurveys,
  namedItemInput,
  nominate,
  nominateInput,
  openAnnouncement,
  policyReport,
  publishAnnouncement,
  publishPolicy,
  publishPolicyInput,
  publishSurvey,
  recognitionFeed,
  recognitionOf,
  saveAwardType,
  saveSettings,
  saveValue,
  setPinned,
  settingsInput,
  stopPublication,
  stopRepeating,
  submitInput,
  submitSurvey,
  surveyForm,
  surveyInput,
  surveyResults,
  updateAnnouncement,
  updateSurvey,
  withdrawAnnouncement,
} from '@solarhr/module-engagement';
import { authedProcedure, permissionProcedure, router } from '../trpc';

/*
 * Recognition, surveys and announcements (WP-51). Every procedure requires its permission here and
 * again in the module's services; this file validates the shape of the input. No procedure returns
 * an anonymous answer beside a person, or says who has answered.
 */

const id = z.uuid();
const byId = z.object({ id });
const key = z.object({ key: z.string().min(1).max(100) });

const kudosRead = permissionProcedure('engagement.kudos.read');
const kudosGive = permissionProcedure('engagement.kudos.give');
const moderate = permissionProcedure('engagement.kudos.moderate');
const values = permissionProcedure('engagement.value.manage');
const awardNominate = permissionProcedure('engagement.award.nominate');
const surveyAnswer = permissionProcedure('engagement.survey.answer');
const surveyManage = permissionProcedure('engagement.survey.manage');
const surveyRead = permissionProcedure('engagement.survey.results');
const announcementRead = permissionProcedure('engagement.announcement.read');
const announcementManage = permissionProcedure('engagement.announcement.manage');
const announcementTrack = permissionProcedure('engagement.announcement.track');
const policyPublish = permissionProcedure('engagement.policy.publish');
const policyTrack = permissionProcedure('engagement.policy.track');
const settings = permissionProcedure('engagement.settings.manage');

/** Any permission of this module: what every screen of it starts with. */
const anyOfTheModule = authedProcedure.use(({ ctx, next }) => {
  if (!Object.keys(engagementPermissions).some((p) => hasPermission(ctx.actor, p))) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'errors.core.accessDenied' });
  }
  return next();
});

export const engagementRouter = router({
  me: anyOfTheModule.query(({ ctx }) => ctx.scope(engagementAccess)),
  // The home page's own parts of this module, in a request of its own.
  home: anyOfTheModule.query(({ ctx }) => ctx.scope(homeEngagement)),

  kudos: router({
    values: kudosRead.query(({ ctx }) => ctx.scope(listValues)),
    awardTypes: kudosRead.query(({ ctx }) => ctx.scope(listAwardTypes)),
    feed: kudosRead.query(({ ctx }) => ctx.scope((s) => recognitionFeed(s))),
    person: kudosRead
      .input(z.object({ personId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => recognitionOf(s, input.personId))),
    colleagues: kudosGive.query(({ ctx }) => ctx.scope(colleagues)),
    give: kudosGive
      .input(kudosInput)
      .mutation(({ ctx, input }) => ctx.scope((s) => giveKudos(s, input))),
    hide: moderate
      .input(hideInput)
      .mutation(({ ctx, input }) => ctx.scope((s) => hideKudos(s, input))),
    saveValue: values
      .input(namedItemInput)
      .mutation(({ ctx, input }) => ctx.scope((s) => saveValue(s, input))),
    saveAwardType: values
      .input(namedItemInput)
      .mutation(({ ctx, input }) => ctx.scope((s) => saveAwardType(s, input))),
  }),

  awards: router({
    list: awardNominate.query(({ ctx }) => ctx.scope(listNominations)),
    nominate: awardNominate
      .input(nominateInput)
      .mutation(({ ctx, input }) => ctx.scope((s) => nominate(s, input))),
  }),

  surveys: router({
    mine: surveyAnswer.query(({ ctx }) => ctx.scope(mySurveys)),
    form: surveyAnswer
      .input(byId)
      .query(({ ctx, input }) => ctx.scope((s) => surveyForm(s, input.id))),
    submit: surveyAnswer
      .input(submitInput)
      .mutation(({ ctx, input }) => ctx.scope((s) => submitSurvey(s, input))),

    list: surveyManage.query(({ ctx }) => ctx.scope(listSurveys)),
    get: surveyManage
      .input(byId)
      .query(({ ctx, input }) => ctx.scope((s) => getSurvey(s, input.id))),
    audienceOptions: surveyManage.query(({ ctx }) => ctx.scope(audienceOptions)),
    audienceSize: surveyManage
      .input(audienceInput)
      .query(({ ctx, input }) => ctx.scope((s) => audienceSize(s, input))),
    create: surveyManage
      .input(surveyInput)
      .mutation(({ ctx, input }) => ctx.scope((s) => createSurvey(s, input))),
    update: surveyManage
      .input(z.object({ id, survey: surveyInput }))
      .mutation(({ ctx, input }) => ctx.scope((s) => updateSurvey(s, input.id, input.survey))),
    publish: surveyManage
      .input(byId)
      .mutation(({ ctx, input }) => ctx.scope((s) => publishSurvey(s, input.id))),
    close: surveyManage
      .input(byId)
      .mutation(({ ctx, input }) => ctx.scope((s) => closeSurvey(s, input.id))),
    stopRepeating: surveyManage
      .input(byId)
      .mutation(({ ctx, input }) => ctx.scope((s) => stopRepeating(s, input.id))),

    results: surveyRead
      .input(byId)
      .query(({ ctx, input }) => ctx.scope((s) => surveyResults(s, input.id))),
    trend: surveyRead.query(({ ctx }) => ctx.scope(enpsTrend)),
  }),

  announcements: router({
    mine: announcementRead.query(({ ctx }) => ctx.scope(myAnnouncements)),
    // A mutation: opening one records that it was read.
    open: announcementRead
      .input(byId)
      .mutation(({ ctx, input }) => ctx.scope((s) => openAnnouncement(s, input.id))),
    acknowledge: announcementRead
      .input(byId)
      .mutation(({ ctx, input }) => ctx.scope((s) => acknowledgeAnnouncement(s, input.id))),

    list: announcementTrack.query(({ ctx }) => ctx.scope(listAnnouncements)),
    report: announcementTrack
      .input(byId)
      .query(({ ctx, input }) => ctx.scope((s) => announcementReport(s, input.id))),

    get: announcementManage
      .input(byId)
      .query(({ ctx, input }) => ctx.scope((s) => getAnnouncement(s, input.id))),
    audienceOptions: announcementManage.query(({ ctx }) => ctx.scope(audienceOptions)),
    create: announcementManage
      .input(announcementInput)
      .mutation(({ ctx, input }) => ctx.scope((s) => createAnnouncement(s, input))),
    update: announcementManage
      .input(z.object({ id, announcement: announcementInput }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) => updateAnnouncement(s, input.id, input.announcement)),
      ),
    publish: announcementManage
      .input(byId)
      .mutation(({ ctx, input }) => ctx.scope((s) => publishAnnouncement(s, input.id))),
    withdraw: announcementManage
      .input(byId)
      .mutation(({ ctx, input }) => ctx.scope((s) => withdrawAnnouncement(s, input.id))),
    pin: announcementManage
      .input(z.object({ id, pinned: z.boolean() }))
      .mutation(({ ctx, input }) => ctx.scope((s) => setPinned(s, input.id, input.pinned))),
  }),

  policies: router({
    list: policyTrack.query(({ ctx }) => ctx.scope(listPolicies)),
    report: policyTrack
      .input(key)
      .query(({ ctx, input }) => ctx.scope((s) => policyReport(s, input.key))),
    audienceOptions: policyPublish.query(({ ctx }) => ctx.scope(audienceOptions)),
    publish: policyPublish
      .input(publishPolicyInput)
      .mutation(({ ctx, input }) => ctx.scope((s) => publishPolicy(s, input))),
    stop: policyPublish
      .input(key)
      .mutation(({ ctx, input }) => ctx.scope((s) => stopPublication(s, input.key))),
  }),

  settings: router({
    get: settings.query(({ ctx }) => ctx.scope(getSettings)),
    save: settings
      .input(settingsInput)
      .mutation(({ ctx, input }) => ctx.scope((s) => saveSettings(s, input))),
  }),
});
