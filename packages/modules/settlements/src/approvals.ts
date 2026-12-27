import { and, eq } from '@solarhr/db/orm';
import { settlements } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  defineApprovalEntity,
  type ScopedSession,
} from '@solarhr/core';
import { now as clockNow } from './clock';
import { APPROVE_ENTITY, VERIFY_ENTITY } from './constants';
import { settlementPermissions as p } from './permissions';
import { refuseActor } from './pure';
import {
  digestOf,
  moveSettlement,
  resultOf,
  submitStage,
  type SettlementRow,
  refuseNoticeRunning,
  refuseStale,
} from './settlements';
import { registerBonusApproval } from './bonus';
import { refuseBlocked } from './gates';

/*
 * The two stages a settlement passes through the approval engine (one-step workflows held as data):
 * verification (payroll) and approval (HR). The engine refuses the maker; these handlers refuse the
 * leaver and anyone who acted on an earlier stage, and the database refuses them again.
 */

async function load(trusted: ScopedSession, id: string): Promise<SettlementRow> {
  const [row] = await trusted.tx
    .select()
    .from(settlements)
    .where(and(eq(settlements.orgId, trusted.actor.orgId), eq(settlements.id, id)))
    .for('update');
  if (!row) throw new ConflictError('errors.settlements.notFound');
  return row;
}

function refuse(action: 'verify' | 'approve', session: ScopedSession, row: SettlementRow) {
  const me = session.actor.userId;
  if (!me) throw new AccessDeniedError();
  const key = refuseActor(action, me, {
    personUserId: row.personUserId,
    preparedBy: row.preparedBy,
    verifiedBy: row.verifiedBy,
  });
  if (key) throw new AccessDeniedError(key);
}

let registered = false;

export function registerSettlementApprovals(): void {
  if (registered) return;
  registered = true;
  type Args = {
    session: ScopedSession;
    trusted: ScopedSession;
    request: { entityId: string };
    comment: string | null;
  };
  const back =
    (label: string) =>
    async ({ session, trusted, request, comment }: Args) => {
      const row = await load(trusted, request.entityId);
      if (row.status !== 'verifying' && row.status !== 'verified') return;
      await moveSettlement(
        session,
        row,
        'draft',
        { sentBackComment: comment ?? label },
        'sent_back',
        comment,
      );
    };
  defineApprovalEntity({
    entityType: VERIFY_ENTITY,
    readPermission: p['settlements.settlement.read'],
    // About the leaver: the engine never assigns them, and `refuse` bars them again.
    subject: 'person',
    onApproved: async ({ session, trusted, request, comment }) => {
      const row = await load(trusted, request.entityId);
      if (row.status !== 'verifying') throw new ConflictError('errors.settlements.notVerifying');
      refuse('verify', session, row);
      await refuseBlocked(trusted, row);
      await refuseStale(trusted, row);
      const moved = await moveSettlement(
        session,
        row,
        'verified',
        { verifiedBy: session.actor.userId, verifiedAt: clockNow() },
        'verified',
        comment,
      );
      // The approval: the preparer is its maker; the engine bars them and the verifier (submitter).
      await submitStage(session, {
        entityType: APPROVE_ENTITY,
        row: moved,
        makerId: row.preparedBy ?? session.actor.userId!,
        verb: 'Approve',
      });
    },
    onRejected: back('Rejected at verification.'),
    onSentBack: back('Sent back at verification.'),
    onWithdrawn: back('Withdrawn.'),
  });
  defineApprovalEntity({
    entityType: APPROVE_ENTITY,
    readPermission: p['settlements.settlement.read'],
    // About the leaver: the engine never assigns them, and `refuse` bars them again.
    subject: 'person',
    onApproved: async ({ session, trusted, request, comment }) => {
      const row = await load(trusted, request.entityId);
      if (row.status !== 'verified') throw new ConflictError('errors.settlements.notVerified');
      refuse('approve', session, row);
      await refuseBlocked(trusted, row);
      const result = await resultOf(trusted, row);
      if (!result || result.status !== 'ok')
        throw new ConflictError('errors.settlements.notComputed');
      // Whichever screen approves: the approver has decided the days found absent, and the notice
      // period counted by attendance is over.
      if (
        row.noticeExtraDays > 0 &&
        !(row.noticeExtraDecision === 'recover' && row.noticeExtraBy === session.actor.userId)
      )
        throw new ConflictError('errors.settlements.noticeDaysDecision');
      await refuseNoticeRunning(trusted, row);
      // Last: what attendance, pay and the rest say now is what the figures were worked from.
      await refuseStale(trusted, row);
      await moveSettlement(
        session,
        row,
        'approved',
        {
          approvedBy: session.actor.userId,
          approvedAt: clockNow(),
          approvedDigest: digestOf(session.actor.orgId, result),
        },
        'approved',
        comment,
      );
    },
    onRejected: back('Rejected at approval.'),
    onSentBack: back('Sent back at approval.'),
    onWithdrawn: back('Withdrawn.'),
  });
  registerBonusApproval();
}
