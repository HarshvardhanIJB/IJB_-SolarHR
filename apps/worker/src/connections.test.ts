import { createServer, type Server, type Socket } from 'node:net';
import pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { connectionWatch } from './connections';

/*
 * Against a stand-in that speaks just enough of the Postgres protocol to accept a connection, and
 * hangs up a little after being told goodbye, as a server does. No database.
 */

const AUTHENTICATED = Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0]);
const READY = Buffer.from([0x5a, 0, 0, 0, 5, 0x49]);
const GOODBYE = 0x58;

let server: Server | undefined;
const sockets = new Set<Socket>();

async function standIn(hangUpAfterMs: number | null) {
  const open = new Set<Socket>();
  server = createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket);
    open.add(socket);
    let greeted = false;
    socket.on('data', (data) => {
      if (!greeted) {
        greeted = true;
        socket.write(Buffer.concat([AUTHENTICATED, READY]));
        return;
      }
      if (data.includes(GOODBYE) && hangUpAfterMs !== null)
        setTimeout(() => {
          open.delete(socket);
          socket.end();
        }, hangUpAfterMs);
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return { open, config: { host: '127.0.0.1', port, user: 'x', database: 'x', max: 3 } };
}

async function openThree(pool: pg.Pool) {
  const held = await Promise.all([pool.connect(), pool.connect(), pool.connect()]);
  held.forEach((client) => client.release());
}

afterEach(async () => {
  sockets.forEach((socket) => socket.destroy());
  sockets.clear();
  await new Promise((resolve) => server?.close(resolve));
  server = undefined;
});

describe('waiting for database connections to close', () => {
  it('waits past pool.end(), for a pool of our own and for one given our client class', async () => {
    const { open, config } = await standIn(150);
    const connections = connectionWatch();
    const ours = new pg.Pool(config);
    ours.on('connect', connections.watch);
    const theirs = new pg.Pool({ ...config, Client: connections.Client });
    await openThree(ours);
    await openThree(theirs);
    expect(open.size).toBe(6);

    await Promise.all([ours.end(), theirs.end()]);
    // Why this exists: the pools are "ended" while the server still has the connections.
    expect(open.size).toBe(6);
    expect(await connections.closed()).toBe(0);
    expect(open.size).toBe(0);
  });

  it('gives up on a connection the server never closes, and says so', async () => {
    const { config } = await standIn(null);
    const connections = connectionWatch(200);
    const pool = new pg.Pool(config);
    pool.on('connect', connections.watch);
    await openThree(pool);
    await pool.end();
    expect(await connections.closed()).toBe(3);
  });
});
