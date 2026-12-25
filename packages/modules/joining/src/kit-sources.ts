import { and, eq } from '@solarhr/db/orm';
import { joiningReports, joinings, orgs } from '@solarhr/db';
import { NotFoundError, type ScopedSession } from '@solarhr/core';
import { registerKitSource, registerLeavingPeople } from '@solarhr/module-onboarding';

/*
 * What a joiner's forms can print that lives above onboarding: the joining report's date, time and
 * place, and the company assets the person holds with the return line of their exit. The assets
 * module depends on this one, so its reads are handed in by whoever composes the two (the web app).
 */

const printDate = (iso: string) => iso.split('-').reverse().join('/');

registerKitSource('joining.report', async (s, { personId }) => {
  const orgId = s.actor.orgId;
  const [row] = await s.tx
    .select({
      date: joiningReports.reportedDate,
      at: joiningReports.reportedAt,
      place: joiningReports.place,
      zone: orgs.timezone,
    })
    .from(joiningReports)
    .innerJoin(joinings, eq(joinings.id, joiningReports.joiningId))
    .innerJoin(orgs, eq(orgs.id, joiningReports.orgId))
    .where(and(eq(joiningReports.orgId, orgId), eq(joinings.personId, personId)));
  if (!row) return {};
  return {
    values: {
      'job.reportedDate': row.date,
      'job.reportedTime': new Intl.DateTimeFormat('en-GB', {
        timeZone: row.zone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(row.at),
      'job.reportedPlace': row.place,
    },
  };
});

/** The two reads of the assets module the handover form needs, as that module exports them. */
export interface HandoverReads {
  outstanding(
    s: ScopedSession,
    input: { personId: string },
  ): Promise<
    {
      id: string;
      typeName: string;
      description: string;
      tag: string | null;
      issueCondition: string;
      issuedOn: string;
    }[]
  >;
  clearance(
    s: ScopedSession,
    personId: string,
  ): Promise<{
    clearance: {
      status: string;
      clearanceDate: string;
      approvedBy: string | null;
    } | null;
  }>;
  /** People leaving who hold something, and every clearance in progress or done. */
  leaving(s: ScopedSession): Promise<{ personId: string }[]>;
}

export function registerHandoverSource(reads: HandoverReads): void {
  registerLeavingPeople(async (s) => (await reads.leaving(s)).map((row) => row.personId));
  registerKitSource('joining.assets', async (s, { personId }) => {
    try {
      const held = await reads.outstanding(s, { personId });
      const { clearance } = await reads.clearance(s, personId);
      return {
        rows: {
          assets: held.map((h) => ({
            key: h.id,
            fields: {
              category: h.typeName,
              item: h.description,
              serial: h.tag,
              condition: h.issueCondition,
              issuedOn: printDate(h.issuedOn),
              returned: 'No',
              returnedOn: null,
            },
          })),
        },
        // The return line is filled once an exit clearance exists.
        values: clearance
          ? {
              'exit.assetsReturned':
                clearance.status === 'approved' && held.length === 0 ? 'yes' : 'no',
              'exit.clearedBy': clearance.approvedBy,
              'exit.clearedOn': clearance.clearanceDate,
            }
          : {},
      };
    } catch (error) {
      // Somebody with no record the assets module can place has been handed nothing.
      if (error instanceof NotFoundError) return {};
      throw error;
    }
  });
}
