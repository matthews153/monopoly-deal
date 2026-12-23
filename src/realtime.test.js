import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { afterEach, test } from 'node:test';
import { createServer as createViteServer } from 'vite';
import { attachRealtime } from '../server/realtime.js';

let connection;
let vite;
let httpServer;
let realtimeServer;

afterEach(async () => {
  connection?.disconnect();
  connection = undefined;
  await vite?.close();
  vite = undefined;
  if (httpServer?.listening) {
    await new Promise((resolve) => httpServer.close(resolve));
  }
  httpServer = undefined;
  realtimeServer = undefined;
});

test('reports connection lifecycle and ignores stale public-state versions', async () => {
  httpServer = createServer();
  realtimeServer = attachRealtime(httpServer, {
    authenticatePlayer: async () => ({ roomId: 'room-1', playerId: 'player-a' }),
    getPlayerView: async () => ({
      version: 1,
      publicState: { players: [] },
      privateState: { hand: [] },
    }),
    applyPlayerAction: async () => ({
      version: 2,
      publicState: { players: [] },
      privateStates: { 'player-a': { hand: [] } },
    }),
    getRoomPlayerIds: async () => ['player-a'],
  });
  httpServer.listen(0, '127.0.0.1');
  await once(httpServer, 'listening');

  const socketUrl = `http://127.0.0.1:${httpServer.address().port}`;
  vite = await createViteServer({
    configFile: false,
    root: process.cwd(),
    logLevel: 'silent',
    server: { middlewareMode: true },
    define: {
      'import.meta.env.VITE_SOCKET_URL': JSON.stringify(socketUrl),
      'import.meta.env.DEV': 'true',
    },
  });
  const { connectRoom } = await vite.ssrLoadModule('/src/realtime.ts');
  connection = connectRoom('ROOM', 'token');

  const states = [];
  const connectionStates = [];
  let resolveDisconnected;
  const disconnected = new Promise((resolve) => {
    resolveDisconnected = resolve;
  });
  const initialState = new Promise((resolve) => {
    connection.onPublicState((envelope) => {
      states.push(envelope);
      if (envelope.version === 1) resolve();
    });
  });
  const connected = new Promise((resolve) => {
    connection.onConnectionState((isConnected) => {
      connectionStates.push(isConnected);
      if (isConnected) resolve();
      else if (connectionStates.length > 1) resolveDisconnected();
    });
  });
  await Promise.all([initialState, connected]);

  realtimeServer.to('room-1').emit('game:state', { version: 3, publicState: { players: ['new'] } });
  await new Promise((resolve) => setTimeout(resolve, 30));
  realtimeServer.to('room-1').emit('game:state', { version: 2, publicState: { players: ['stale'] } });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(states.map(({ version }) => version), [1, 3]);

  realtimeServer.sockets.sockets.values().next().value.disconnect(true);
  await disconnected;
  assert.deepEqual(connectionStates, [false, true, false]);
});
