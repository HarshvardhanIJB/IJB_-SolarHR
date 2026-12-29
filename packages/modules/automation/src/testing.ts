import { randomUUID } from 'node:crypto';
import { createServer, request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { and, asc, eq } from '@solarhr/db/orm';
import {
  departments,
  employmentDetails,
  employments,
  grades,
  legalEntities,
  locations,
  people,
  positions,
  positionVersions,
  roleAssignments,
  roles,
  users,
} from '@solarhr/db';
import { loadActor, type Actor } from '@solarhr/core';
import { nextTestPhone, type SeededTestDatabase } from '@solarhr/core/testing';
import { seedAutomationReference } from './seed';
import type { WebhookNet } from './webhook/send';

/*
 * Test helpers: the module's reference data, invented people with seats and logins, and a local
 * receiver for webhooks. The receiver is reached through an injected network, because a local
 * address is exactly what the real one refuses.
 */

export const seedAutomationForTest = (t: Pick<SeededTestDatabase, 'client' | 'orgId'>) =>
  seedAutomationReference(t.client.db, t.orgId);

type Handle = Pick<SeededTestDatabase, 'client' | 'orgId'>;
export type Login = Actor & { userId: string };

/** A new active staff login holding one role for the whole company. */
export async function addLogin(
  t: Handle,
  input: { name: string; roleKey: string },
): Promise<Login> {
  const db = t.client.db;
  const id = randomUUID();
  const [role] = await db
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.orgId, t.orgId), eq(roles.key, input.roleKey)));
  await db.insert(users).values({
    id,
    orgId: t.orgId,
    name: input.name,
    email: `${id}@demo.solarhr.test`,
    emailVerified: true,
    phoneNumber: await nextTestPhone(t.client.pool),
    phoneNumberVerified: true,
    userType: 'staff',
  });
  await db.insert(roleAssignments).values({
    orgId: t.orgId,
    userId: id,
    roleId: role!.id,
    scopeType: 'all',
    effectiveFrom: '2024-04-01',
  });
  return (await loadActor(db, { orgId: t.orgId, userId: id })) as Login;
}

export interface TestPerson {
  personId: string;
  positionId: string;
  departmentId: string;
  name: string;
  actor: Login;
}

/** An invented person in a seat, with an `employee` login. */
export async function addPerson(
  t: Handle,
  input: {
    name: string;
    roleKey?: string;
    reportsTo?: string;
    startDate?: string;
    contractEndDate?: string;
    departmentId?: string;
  },
): Promise<TestPerson> {
  const db = t.client.db;
  const orgId = t.orgId;
  const [department] = await db
    .select({ id: departments.id })
    .from(departments)
    .where(eq(departments.orgId, orgId))
    .orderBy(asc(departments.code))
    .limit(1);
  const [grade] = await db
    .select({ id: grades.id })
    .from(grades)
    .where(eq(grades.orgId, orgId))
    .orderBy(asc(grades.code))
    .limit(1);
  const [entity] = await db
    .select({ id: legalEntities.id })
    .from(legalEntities)
    .where(eq(legalEntities.orgId, orgId))
    .orderBy(asc(legalEntities.code))
    .limit(1);
  const [location] = await db
    .select({ id: locations.id })
    .from(locations)
    .where(eq(locations.orgId, orgId))
    .orderBy(asc(locations.code))
    .limit(1);
  const actor = await addLogin(t, { name: input.name, roleKey: input.roleKey ?? 'employee' });
  const startDate = input.startDate ?? '2020-01-01';
  const [position] = await db
    .insert(positions)
    .values({ orgId, code: `AUT-${randomUUID().slice(0, 8)}` })
    .returning({ id: positions.id });
  await db.insert(positionVersions).values({
    orgId,
    positionId: position!.id,
    effectiveFrom: '2020-01-01',
    status: 'active',
    title: 'Technician',
    departmentId: input.departmentId ?? department!.id,
    gradeId: grade!.id,
    legalEntityId: entity!.id,
    locationId: location!.id,
    reportsToPositionId: input.reportsTo ?? null,
    changeReason: 'Invented for a test',
  });
  const [person] = await db
    .insert(people)
    .values({
      orgId,
      fullName: input.name,
      userId: actor.userId,
      workEmail: `${actor.userId}@demo.solarhr.test`,
    })
    .returning({ id: people.id });
  const [employment] = await db
    .insert(employments)
    .values({ orgId, personId: person!.id, positionId: position!.id, startDate })
    .returning({ id: employments.id });
  await db.insert(employmentDetails).values({
    orgId,
    employmentId: employment!.id,
    dateOfJoining: startDate,
    employmentType: input.contractEndDate ? 'fixed_term' : 'permanent',
    contractEndDate: input.contractEndDate ?? null,
  });
  return {
    personId: person!.id,
    positionId: position!.id,
    departmentId: input.departmentId ?? department!.id,
    name: input.name,
    actor,
  };
}

export interface Received {
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

export interface Receiver {
  requests: Received[];
  /** What the next requests are answered with. */
  answer: { status: number; location?: string };
  /** A network whose every name is this receiver. */
  net: WebhookNet;
  close(): Promise<void>;
}

export async function startReceiver(): Promise<Receiver> {
  const requests: Received[] = [];
  const answer: Receiver['answer'] = { status: 200 };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      requests.push({
        path: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      res.writeHead(answer.status, answer.location ? { location: answer.location } : {});
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    requests,
    answer,
    net: {
      resolve: async () => [{ address: '127.0.0.1', family: 4 }],
      refused: () => false,
      request: (url, options, onResponse) =>
        httpRequest(
          { ...options, hostname: url.hostname, port, path: `${url.pathname}${url.search}` },
          onResponse,
        ),
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
