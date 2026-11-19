import { getAuth } from '../../../../server/auth';

// Better Auth endpoints: /api/auth/sign-in/email, /api/auth/phone-number/send-otp, /api/auth/two-factor/*, …
const handler = async (request: Request) => (await getAuth()).handler(request);

export { handler as GET, handler as POST };
