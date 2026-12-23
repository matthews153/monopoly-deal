import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { afterEach, test } from 'node:test';
import { io as connect } from 'socket.io-client';
import { attachRealtime } from './realtime.js';

const servers = [];
const clients = [];
const propertyGroups = [
  'blue',
  'green',
  'orange',
  'pink',
  'red',
  'yellow',
  'lightBlue',
  'brown',
  'rail',
  'utility',
];

const publicStateFor = (playerIds) => ({
  players: playerIds.map((id) => ({
    id,
    handCount: 1,
    properties: Object.fromEntries(propertyGroups.map((group) => [group, []])),
  })),
});

const privateStateFor = (playerId) => ({
  hand: [{
    id: `${playerId}-wild`,
    type: 'wild',
    groups: propertyGroups,
  }],
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.disconnect();
  for (const server of servers.splice(0)) {
    await new Promise((resolve) => server.close(resolve));
  }
});

async function setup({
  applyPlayerAction = async (_roomId, _playerId, action) => {
    if (action?.type === 'fail') throw new Error('Rejected');
    return {
      version: 2,
      publicState: { ...publicStateFor(['player-a', 'player-b']), updated: true },
      privateStates: {
        'player-a': privateStateFor('player-a'),
        'player-b': privateStateFor('player-b'),
      },
    };
  },
  getRoomPlayerIds = async () => ['player-a', 'player-b'],
} = {}) {
  const httpServer = createServer();
  servers.push(httpServer);
  const io = attachRealtime(httpServer, {
    authenticatePlayer: async (code, token) => {
      if (code !== 'ROOM' || !['a', 'b'].includes(token)) throw new Error('Unauthorized');
      return { roomId: 'room-1', playerId: token === 'a' ? 'player-a' : 'player-b' };
    },
    getPlayerView: async (_roomId, playerId) => ({
      version: 1,
      publicState: publicStateFor([playerId]),
      privateState: privateStateFor(playerId),
    }),
    applyPlayerAction,
    getRoomPlayerIds,
  });
  httpServer.listen(0, '127.0.0.1');
  await once(httpServer, 'listening');
  return {
    io,
    url: `http://127.0.0.1:${httpServer.address().port}`,
  };
}

function connectClient(url, token) {
  const client = connect(url, { auth: { code: 'ROOM', token }, reconnection: false });
  clients.push(client);
  return client;
}

function eventOnce(socket, event) {
  return new Promise((resolve) => socket.once(event, resolve));
}

test('authenticates, scopes private updates per player, and acknowledges actions', async () => {
  const { url } = await setup();
  const playerA = connectClient(url, 'a');
  const playerASecondSocket = connectClient(url, 'a');
  const playerB = connectClient(url, 'b');
  const [initialA, initialPrivateA, initialB, initialPrivateB] = await Promise.all([
    eventOnce(playerA, 'game:state'),
    eventOnce(playerA, 'game:privateState'),
    eventOnce(playerASecondSocket, 'game:privateState'),
    eventOnce(playerB, 'game:state'),
    eventOnce(playerB, 'game:privateState'),
    once(playerA, 'connect'),
    once(playerASecondSocket, 'connect'),
    once(playerB, 'connect'),
  ]).then((events) => [events[0], events[1], events[3], events[4]]);

  assert.deepEqual(initialA, { version: 1, publicState: publicStateFor(['player-a']) });
  assert.deepEqual(initialPrivateA, { version: 1, privateState: privateStateFor('player-a') });
  assert.deepEqual(initialB, { version: 1, publicState: publicStateFor(['player-b']) });
  assert.deepEqual(initialPrivateB, { version: 1, privateState: privateStateFor('player-b') });
  assert.deepEqual(Object.keys(initialA.publicState.players[0].properties), propertyGroups);

  const publicForB = eventOnce(playerB, 'game:state');
  const privateForA = eventOnce(playerA, 'game:privateState');
  const privateForASecondSocket = eventOnce(playerASecondSocket, 'game:privateState');
  const privateForB = eventOnce(playerB, 'game:privateState');
  const observedPrivateB = [];
  const observePrivateB = (payload) => observedPrivateB.push(payload);
  playerB.on('game:privateState', observePrivateB);
  const acknowledgement = new Promise((resolve) => {
    playerA.emit('game:action', { type: 'play' }, resolve);
  });

  assert.deepEqual(await acknowledgement, { ok: true, version: 2 });
  assert.deepEqual(await publicForB, {
    version: 2,
    publicState: { ...publicStateFor(['player-a', 'player-b']), updated: true },
  });
  assert.deepEqual(await privateForA, { version: 2, privateState: privateStateFor('player-a') });
  assert.deepEqual(await privateForASecondSocket, { version: 2, privateState: privateStateFor('player-a') });
  assert.deepEqual(await privateForB, { version: 2, privateState: privateStateFor('player-b') });
  await new Promise((resolve) => setTimeout(resolve, 50));
  playerB.off('game:privateState', observePrivateB);
  assert.deepEqual(observedPrivateB, [{ version: 2, privateState: privateStateFor('player-b') }]);

  const failedAcknowledgement = new Promise((resolve) => {
    playerA.emit('game:action', { type: 'fail' }, resolve);
  });
  assert.deepEqual(await failedAcknowledgement, { ok: false, error: 'Could not apply that action.' });
});

test('rejects unauthorized connections', async () => {
  const { url } = await setup();
  const client = connect(url, { auth: { code: 'ROOM', token: 'wrong' }, reconnection: false });
  clients.push(client);
  const [error] = await once(client, 'connect_error');
  assert.equal(error.message, 'Unauthorized.');
});

test('does not apply an action if recipient lookup fails first', async () => {
  let actionCalls = 0;
  const { url } = await setup({
    getRoomPlayerIds: async () => {
      throw new Error('Database unavailable');
    },
    applyPlayerAction: async () => {
      actionCalls += 1;
      throw new Error('This action must not run.');
    },
  });
  const playerA = connectClient(url, 'a');
  await Promise.all([
    eventOnce(playerA, 'game:state'),
    once(playerA, 'connect'),
  ]);

  const acknowledgement = new Promise((resolve) => {
    playerA.emit('game:action', { type: 'play' }, resolve);
  });

  assert.deepEqual(await acknowledgement, { ok: false, error: 'Could not apply that action.' });
  assert.equal(actionCalls, 0);
});
