import { handleFeed } from '../../../../../server/calendar-feed/route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  return handleFeed(request, (await params).token);
}
