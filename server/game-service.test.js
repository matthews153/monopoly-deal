import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGameService, GameServiceError, safePublicEventData } from './game-service.js';

const initialState = () => ({
  revision: 0,
  deck: ['deck-only-card'],
  winnerId: null,
  players: [
    { id: 'p1', hand: ['p1-private-card'], bank: [] },
    { id: 'p2', hand: ['p2-private-card'], bank: [] },
  ],
});

const fakeRules = {
  getPublicGameState: (state) => ({
    revision: state.revision,
    players: state.players.map(({ id, hand, bank }) => ({ id, handCount: hand.length, bank: [...bank] })),
    deckCount: state.deck.length,
  }),
  getPlayerPrivateState: (state, playerId) => ({
    hand: [...state.players.find(({ id }) => id === playerId).hand],
  }),
  applyGameAction: (state, playerId, action) => {
    const next = structuredClone(state);
    next.revision += 1;
    next.players.find(({ id }) => id === playerId).bank.push(action.card);
    if (action.winner) next.winnerId = playerId;
    return {
      state: next,
      event: { type: 'card_played', data: { playerId, cardTitle: 'Private card title', destination: 'bank' } },
    };
  },
};

function fakePool() {
  const db = {
    state: initialState(),
    version: 3,
    status: 'playing',
    eventHistory: [],
    transactionLog: [],
    players: [{ id: 'p1' }, { id: 'p2' }],
  };
  const query = async (sql, params = []) => {
    const statement = sql.replace(/\s+/g, ' ').trim();
    db.transactionLog.push(statement.split(' ')[0]);
    if (statement === 'BEGIN' || statement === 'COMMIT' || statement === 'ROLLBACK') {
      return { rowCount: 0, rows: [] };
    }
    if (statement.startsWith('SELECT status FROM game_rooms')) {
      return { rowCount: 1, rows: [{ status: db.status }] };
    }
    if (statement.startsWith("UPDATE game_rooms SET status = 'finished'")) {
      if (db.status !== 'playing') return { rowCount: 0, rows: [] };
      db.status = 'finished';
      return { rowCount: 1, rows: [{ id: 'room-1' }] };
    }
    if (statement.startsWith('SELECT id FROM game_players WHERE room_id') && statement.includes('ORDER BY seat')) {
      return { rowCount: db.players.length, rows: db.players };
    }
    if (statement.startsWith('SELECT id FROM game_players WHERE room_id')) {
      return { rowCount: db.players.some(({ id }) => id === params[1]) ? 1 : 0, rows: [{ id: params[1] }] };
    }
    if (statement.startsWith('SELECT version, state FROM game_snapshots')) {
      return { rowCount: 1, rows: [{ version: db.version, state: db.state }] };
    }
    if (statement.startsWith('UPDATE game_snapshots')) {
      if (db.version !== params[1]) return { rowCount: 0, rows: [] };
      db.version = params[2];
      db.state = JSON.parse(params[3]);
      return { rowCount: 1, rows: [{ version: db.version }] };
    }
    if (statement.startsWith('INSERT INTO turn_history')) {
      db.eventHistory.push({
        roomId: params[0],
        actorId: params[1],
        snapshotVersion: params[2],
        eventType: params[3],
        eventData: JSON.parse(params[4]),
      });
      return { rowCount: 1, rows: [] };
    }
    if (statement.startsWith('SELECT r.status, s.version, s.state')) {
      return { rowCount: 1, rows: [{ status: 'playing', version: db.version, state: db.state }] };
    }
    throw new Error(`Unexpected SQL in fake pool: ${statement}`);
  };
  return {
    db,
    query,
    connect: async () => ({ query, release() {} }),
  };
}

test('player view separates the public projection from only the requesting player hand', async () => {
  const pool = fakePool();
  const service = createGameService(pool, fakeRules);

  const view = await service.getPlayerView('room-1', 'p1');

  assert.equal(view.version, 3);
  assert.deepEqual(view.publicState, {
    revision: 0,
    players: [{ id: 'p1', handCount: 1, bank: [] }, { id: 'p2', handCount: 1, bank: [] }],
    deckCount: 1,
  });
  assert.deepEqual(view.privateState, { hand: ['p1-private-card'] });
  assert.equal(JSON.stringify(view.publicState).includes('private-card'), false);
  assert.equal(JSON.stringify(view.privateState).includes('p2-private-card'), false);
});

test('player action persists the versioned snapshot and event before returning private-state map', async () => {
  const pool = fakePool();
  const service = createGameService(pool, fakeRules);

  const result = await service.applyPlayerAction('room-1', 'p1', { card: 'visible-bank-card' }, 3);

  assert.equal(result.version, 4);
  assert.equal(pool.db.version, 4);
  assert.equal(pool.db.state.revision, 1);
  assert.equal(pool.db.eventHistory.length, 1);
  assert.equal(pool.db.eventHistory[0].snapshotVersion, 4);
  assert.deepEqual(result.publicState.players[0].bank, ['visible-bank-card']);
  assert.deepEqual(result.privateStates, {
    p1: { hand: ['p1-private-card'] },
    p2: { hand: ['p2-private-card'] },
  });
  assert.equal(pool.db.transactionLog.at(-1), 'COMMIT');
});

test('stale action versions roll back without writing snapshot or event', async () => {
  const pool = fakePool();
  const service = createGameService(pool, fakeRules);

  await assert.rejects(
    service.applyPlayerAction('room-1', 'p1', { card: 'card' }, 2),
    (error) => error instanceof GameServiceError && error.status === 409,
  );
  assert.equal(pool.db.version, 3);
  assert.equal(pool.db.eventHistory.length, 0);
  assert.equal(pool.db.transactionLog.at(-1), 'ROLLBACK');
});

test('terminal action atomically finishes the room and prevents subsequent actions', async () => {
  const pool = fakePool();
  const service = createGameService(pool, fakeRules);

  await service.applyPlayerAction('room-1', 'p1', { card: 'winning-card', winner: true }, 3);

  assert.equal(pool.db.status, 'finished');
  assert.equal(pool.db.version, 4);
  assert.equal(pool.db.eventHistory.length, 1);
  assert.equal(pool.db.transactionLog.at(-1), 'COMMIT');

  await assert.rejects(
    service.applyPlayerAction('room-1', 'p2', { card: 'late-card' }, 4),
    (error) => error instanceof GameServiceError && error.code === 'GAME_NOT_PLAYING',
  );
  assert.equal(pool.db.version, 4);
  assert.equal(pool.db.eventHistory.length, 1);
  assert.equal(pool.db.transactionLog.at(-1), 'ROLLBACK');
});

test('public event data strips card identities and player identifiers', () => {
  assert.deepEqual(safePublicEventData({
    cardTitle: 'A private card',
    cardId: 'secret-id',
    playerId: 'p1',
    destination: 'bank',
    amount: 3,
  }), { destination: 'bank', amount: 3 });
});

