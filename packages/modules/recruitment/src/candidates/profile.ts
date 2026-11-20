import { eq, sql } from '@solarhr/db/orm';
import { candidates, type Executor } from '@solarhr/db';
import type { ExtractionFieldKey, ExtractionValues } from '../extraction/schema';

type CandidateRow = typeof candidates.$inferSelect;
export type ProfileFields = { [K in ExtractionFieldKey]?: ExtractionValues[K] };

/** The confirmed profile as the screens show it. */
export interface ProfileView {
  skills: string[];
  totalExperienceYears: number | null;
  solarExperience: {
    has: boolean | null;
    years: number | null;
    projectKinds: string[];
    evidence: string | null;
  };
  location: string | null;
  education: ExtractionValues['education'];
  experience: ExtractionValues['experience'];
  certifications: string[];
  updatedAt: string | null;
}

export function profileView(row: CandidateRow): ProfileView {
  const extra = row.profile as Partial<{
    education: ExtractionValues['education'];
    experience: ExtractionValues['experience'];
    certifications: string[];
    solarProjectKinds: string[];
    solarEvidence: string | null;
  }>;
  return {
    skills: row.skills,
    totalExperienceYears:
      row.totalExperienceYears === null ? null : Number(row.totalExperienceYears),
    solarExperience: {
      has: row.solarExperience,
      years: row.solarExperienceYears === null ? null : Number(row.solarExperienceYears),
      projectKinds: extra.solarProjectKinds ?? [],
      evidence: extra.solarEvidence ?? null,
    },
    location: row.location,
    education: extra.education ?? [],
    experience: extra.experience ?? [],
    certifications: extra.certifications ?? [],
    updatedAt: row.profileUpdatedAt?.toISOString() ?? null,
  };
}

/** Writes confirmed values to a candidate. Only called after a person accepted, edited or typed them. */
export async function applyProfileFields(
  ex: Executor,
  row: CandidateRow,
  fields: ProfileFields,
): Promise<void> {
  const set: Partial<typeof candidates.$inferInsert> = {};
  const profile: Record<string, unknown> = { ...row.profile };
  if (fields.skills) set.skills = fields.skills;
  if (fields.totalYears !== undefined) set.totalExperienceYears = fields.totalYears.toFixed(1);
  if (fields.solarExperience) {
    set.solarExperience = fields.solarExperience.has;
    set.solarExperienceYears =
      fields.solarExperience.has && fields.solarExperience.years !== null
        ? fields.solarExperience.years.toFixed(1)
        : null;
    profile.solarProjectKinds = fields.solarExperience.projectKinds;
    profile.solarEvidence = fields.solarExperience.evidence;
  }
  if (fields.location) set.location = fields.location;
  if (fields.education) profile.education = fields.education;
  if (fields.experience) profile.experience = fields.experience;
  if (fields.certifications) profile.certifications = fields.certifications;
  await ex
    .update(candidates)
    .set({ ...set, profile, profileUpdatedAt: sql`now()`, updatedAt: sql`now()` })
    .where(eq(candidates.id, row.id));
}
