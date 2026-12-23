import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import pg from 'pg';
import * as gameRules from './rules.js';
import { attachRealtime } from './realtime.js';
import {
  configureGameService,
  GameServiceError,
  safePublicEventData,
} from './game-service.js';
import { projectActionResponse } from './http-projections.js';

const { Pool } = pg;
const app = express();
const port = Number(process.env.PORT || 3001);
const pool = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL }) : null;
const gameService = configureGameService(pool);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distPath = path.resolve(__dirname, '../dist');

app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));

const hashToken = (token) => createHash('sha256').update(token).digest('hex');
const roomCode = () => {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from(randomBytes(8), byte => alphabet[byte & 31]).join('');
};
const safeName = (value) => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, 24) : '';
const apiError = (res, status, message, extra = {}) => res.status(status).json({ error: message, ...extra });
const databaseUnavailable = (res) => apiError(res, 503, 'DATABASE_URL is not configured; room APIs are unavailable.');

const getRoom = async (code) => {
  const result = await pool.query(
    `SELECT r.id, r.code, r.status, r.created_at, s.version, s.state
       FROM game_rooms r LEFT JOIN game_snapshots s ON s.room_id = r.id
      WHERE r.code = $1`,
    [code.toUpperCase()],
  );
  return result.rows[0] ?? null;
};

const publicStateForRoom = (room) => {
  if (!room.state || room.status === 'waiting') return { turnNumber: 0, players: {} };
  return gameRules.getPublicGameState(room.state);
};

const authorizedPlayer = async (req, code) => {
  const token = req.get('authorization')?.match(/^Bearer (.+)$/i)?.[1];
  if (!token || token.length < 32) return null;
  const identity = await gameService.authenticatePlayer(code, token);
  if (!identity) return null;
  const result = await pool.query(
    'SELECT id, room_id, display_name, seat, is_host FROM game_players WHERE id = $1 AND room_id = $2',
    [identity.playerId, identity.roomId],
  );
  return result.rows[0] ?? null;
};

const sendServiceError = (res, error) => {
  if (error instanceof GameServiceError) {
    if (error.code === 'VERSION_CONFLICT') {
      return apiError(res, 409, error.message, { code: error.code });
    }
    return apiError(res, error.status, error.message, { code: error.code });
  }
  if (error instanceof gameRules.GameRuleError) {
    return apiError(res, 400, error.message || 'That action is not allowed.');
  }
  console.error('Room API request failed:', error instanceof Error ? error.message : error);
  return apiError(res, 500, 'Could not complete the room request.');
};

app.get('/api/health', async (_req, res) => {
  if (!pool) return apiError(res, 503, 'DATABASE_URL is not configured.');
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', database: 'connected' });
  } catch (error) {
    console.error('Database health check failed:', error instanceof Error ? error.message : error);
    apiError(res, 503, 'Neon database is unavailable. Check DATABASE_URL.');
  }
});

app.post('/api/rooms', async (req, res) => {
  if (!pool) return databaseUnavailable(res);
  const displayName = safeName(req.body?.displayName);
  if (!displayName) return apiError(res, 400, 'Enter a player name (1–24 characters).');
  const token = randomBytes(32).toString('base64url');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const roomId = randomUUID();
    let code;
    for (let attempt = 0; attempt < 4; attempt++) {
      const candidate = roomCode();
      const exists = await client.query('SELECT 1 FROM game_rooms WHERE code = $1', [candidate]);
      if (!exists.rowCount) {
        code = candidate;
        break;
      }
    }
    if (!code) throw new Error('Could not allocate a room code.');
    const playerId = randomUUID();
    await client.query('INSERT INTO game_rooms (id, code) VALUES ($1, $2)', [roomId, code]);
    await client.query(
      'INSERT INTO game_players (id, room_id, display_name, seat, is_host, token_hash) VALUES ($1, $2, $3, 0, true, $4)',
      [playerId, roomId, displayName, hashToken(token)],
    );
    await client.query(
      `INSERT INTO game_snapshots (room_id, state, updated_by)
       VALUES ($1, '{}'::jsonb, $2)`,
      [roomId, playerId],
    );
    await client.query('COMMIT');
    const player = { id: playerId, displayName, seat: 0, isHost: true };
    res.status(201).json({
      token,
      player,
      room: { id: roomId, code, status: 'waiting', version: 1, state: { turnNumber: 0, players: {} } },
      players: [player],
      history: [],
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Room creation failed:', error instanceof Error ? error.message : error);
    apiError(res, 500, 'Could not create the room.');
  } finally {
    client.release();
  }
});

app.post('/api/rooms/:code/join', async (req, res) => {
  if (!pool) return databaseUnavailable(res);
  const displayName = safeName(req.body?.displayName);
  const code = req.params.code.toUpperCase();
  if (!displayName) return apiError(res, 400, 'Enter a player name (1–24 characters).');
  const token = randomBytes(32).toString('base64url');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const roomResult = await client.query(
      'SELECT id, code, status FROM game_rooms WHERE code = $1 FOR UPDATE',
      [code],
    );
    if (!roomResult.rowCount) {
      await client.query('ROLLBACK');
      return apiError(res, 404, 'Room not found.');
    }
    const room = roomResult.rows[0];
    if (room.status !== 'waiting') {
      await client.query('ROLLBACK');
      return apiError(res, 409, 'This room is no longer accepting players.');
    }
    const players = await client.query(
      'SELECT id, display_name, seat, is_host FROM game_players WHERE room_id = $1 ORDER BY seat',
      [room.id],
    );
    if (players.rowCount >= 5) {
      await client.query('ROLLBACK');
      return apiError(res, 409, 'This room is full.');
    }
    const playerId = randomUUID();
    const seat = players.rowCount;
    await client.query(
      'INSERT INTO game_players (id, room_id, display_name, seat, token_hash) VALUES ($1, $2, $3, $4, $5)',
      [playerId, room.id, displayName, seat, hashToken(token)],
    );
    const snapshot = await client.query('SELECT version FROM game_snapshots WHERE room_id = $1', [room.id]);
    const player = { id: playerId, displayName, seat, isHost: false };
    const roomPlayers = [...players.rows.map(item => ({
      id: item.id, displayName: item.display_name, seat: item.seat, isHost: item.is_host,
    })), player];
    await client.query('COMMIT');
    res.status(201).json({
      token,
      player,
      room: { ...room, version: snapshot.rows[0]?.version ?? 1, state: { turnNumber: 0, players: {} } },
      players: roomPlayers,
      history: [],
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Room join failed:', error instanceof Error ? error.message : error);
    apiError(res, 500, 'Could not join the room.');
  } finally {
    client.release();
  }
});

app.get('/api/rooms/:code', async (req, res) => {
  if (!pool) return databaseUnavailable(res);
  try {
    const room = await getRoom(req.params.code);
    if (!room) return apiError(res, 404, 'Room not found.');
    const [playersResult, historyResult] = await Promise.all([
      pool.query(
        'SELECT id, display_name, seat, is_host, joined_at FROM game_players WHERE room_id = $1 ORDER BY seat',
        [room.id],
      ),
      pool.query(
        `SELECT h.id, h.event_type, h.event_data, h.snapshot_version, h.created_at, p.display_name AS actor_name
           FROM turn_history h LEFT JOIN game_players p ON p.id = h.actor_id
          WHERE h.room_id = $1 ORDER BY h.id DESC LIMIT 20`,
        [room.id],
      ),
    ]);
    res.json({
      room: {
        id: room.id, code: room.code, status: room.status, version: room.version,
        state: publicStateForRoom(room), createdAt: room.created_at,
      },
      players: playersResult.rows.map(player => ({
        id: player.id, displayName: player.display_name, seat: player.seat,
        isHost: player.is_host, joinedAt: player.joined_at,
      })),
      history: historyResult.rows.reverse().map(event => ({
        id: String(event.id),
        eventType: event.event_type,
        eventData: safePublicEventData(event.event_data),
        snapshotVersion: event.snapshot_version,
        actorName: event.actor_name,
        createdAt: event.created_at,
      })),
    });
  } catch (error) {
    return sendServiceError(res, error);
  }
});

app.post('/api/rooms/:code/start', async (req, res) => {
  if (!pool) return databaseUnavailable(res);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const roomResult = await client.query(
      'SELECT id, code, status FROM game_rooms WHERE code = $1 FOR UPDATE',
      [req.params.code.toUpperCase()],
    );
    if (!roomResult.rowCount) throw new GameServiceError('Room not found.', 404, 'ROOM_NOT_FOUND');
    const room = roomResult.rows[0];
    const player = await authorizedPlayer(req, room.code);
    if (!player || player.room_id !== room.id) {
      throw new GameServiceError('Join this room before starting it.', 401, 'UNAUTHORIZED');
    }
    if (!player.is_host) throw new GameServiceError('Only the host can start the game.', 403, 'HOST_REQUIRED');
    if (room.status !== 'waiting') throw new GameServiceError('This room has already started.', 409, 'GAME_ALREADY_STARTED');
    const playersResult = await client.query(
      'SELECT id, display_name FROM game_players WHERE room_id = $1 ORDER BY seat',
      [room.id],
    );
    if (playersResult.rowCount < 2 || playersResult.rowCount > 5) {
      throw new GameServiceError('A game needs 2 to 5 players to start.', 409, 'INVALID_PLAYER_COUNT');
    }
    const currentResult = await client.query(
      'SELECT version FROM game_snapshots WHERE room_id = $1 FOR UPDATE',
      [room.id],
    );
    if (!currentResult.rowCount) throw new GameServiceError('Room state not found.', 404, 'STATE_NOT_FOUND');
    const state = gameRules.createInitialGame(playersResult.rows.map(item => ({
      id: item.id,
      displayName: item.display_name,
    })));
    const version = currentResult.rows[0].version + 1;
    await client.query(
      `UPDATE game_rooms SET status = 'playing' WHERE id = $1 AND status = 'waiting'`,
      [room.id],
    );
    const updated = await client.query(
      `UPDATE game_snapshots SET version = $2, state = $3::jsonb, updated_by = $4, updated_at = now()
        WHERE room_id = $1 AND version = $5 RETURNING version`,
      [room.id, version, JSON.stringify(state), player.id, currentResult.rows[0].version],
    );
    if (!updated.rowCount) throw new GameServiceError('Room state changed. Refresh and retry.', 409, 'VERSION_CONFLICT');
    await client.query(
      `INSERT INTO turn_history (room_id, actor_id, snapshot_version, event_type, event_data)
       VALUES ($1, $2, $3, 'game_started', '{}'::jsonb)`,
      [room.id, player.id, version],
    );
    await client.query('COMMIT');
    res.json({
      room: { id: room.id, code: room.code, status: 'playing', version },
      publicState: gameRules.getPublicGameState(state),
      privateState: gameRules.getPlayerPrivateState(state, player.id),
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    return sendServiceError(res, error);
  } finally {
    client.release();
  }
});

app.get('/api/rooms/:code/state', async (req, res) => {
  if (!pool) return databaseUnavailable(res);
  try {
    const room = await getRoom(req.params.code);
    if (!room) return apiError(res, 404, 'Room not found.');
    const player = await authorizedPlayer(req, room.code);
    if (!player || player.room_id !== room.id) return apiError(res, 401, 'Authenticate as a player in this room.');
    const view = await gameService.getPlayerView(room.id, player.id);
    res.json({
      room: { id: room.id, code: room.code, status: room.status, version: view.version },
      publicState: view.publicState,
      privateState: view.privateState,
    });
  } catch (error) {
    return sendServiceError(res, error);
  }
});

app.post('/api/rooms/:code/actions', async (req, res) => {
  if (!pool) return databaseUnavailable(res);
  const action = req.body?.action;
  if (!action || typeof action !== 'object' || Array.isArray(action)) {
    return apiError(res, 400, 'A game action object is required.');
  }
  const expectedVersion = req.body?.expectedVersion;
  if (expectedVersion !== undefined && (!Number.isInteger(expectedVersion) || expectedVersion < 1)) {
    return apiError(res, 400, 'expectedVersion must be a positive integer.');
  }
  try {
    const room = await getRoom(req.params.code);
    if (!room) return apiError(res, 404, 'Room not found.');
    const player = await authorizedPlayer(req, room.code);
    if (!player || player.room_id !== room.id) return apiError(res, 401, 'Authenticate as a player in this room.');
    const result = await gameService.applyPlayerAction(room.id, player.id, action, expectedVersion);
    res.json(projectActionResponse(result, player.id));
  } catch (error) {
    return sendServiceError(res, error);
  }
});

app.use('/api', (_req, res) => apiError(res, 404, 'API endpoint not found.'));
if (existsSync(distPath)) {
  app.use(express.static(distPath));
  app.use((req, res, next) => {
    if (req.method !== 'GET') return next();
    res.sendFile(path.join(distPath, 'index.html'));
  });
}

const httpServer = createServer(app);
attachRealtime(httpServer, gameService);
httpServer.listen(port, () => {
  console.log(`Game API listening on http://localhost:${port}${pool ? '' : ' (DATABASE_URL missing; room APIs return 503)'}`);
});
