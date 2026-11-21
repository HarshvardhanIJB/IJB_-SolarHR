import { handleCandidateInvite } from '../../../../../../server/invite-route';

export const runtime = 'nodejs';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handleCandidateInvite(request, (await params).id);
}
