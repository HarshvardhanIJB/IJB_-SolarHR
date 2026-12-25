import { notFound, redirect } from 'next/navigation';
import { getServerSession, loadOfferForSigningRequest } from '../../../lib/server-session';

/*
 * The link a signing notice carries. For a candidate's offer letter it opens the offer, also when
 * an extension has replaced that signing request: the offer page says what changed. Other signing
 * requests have no screen of their own, as before.
 */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getServerSession();
  if (session?.userType !== 'candidate') notFound();
  const offerId = await loadOfferForSigningRequest(id);
  if (!offerId) notFound();
  redirect(`/candidate/offers/${offerId}`);
}
