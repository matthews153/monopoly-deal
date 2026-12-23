import * as gameRules from './rules.js';

export class GameServiceError extends Error {
  constructor(message, status = 400, code = 'GAME_SERVICE_ERROR') {
    super(message);
    this.name = 'GameServiceError';
    this.status = status;
    this.code = code;
  }
}

export const safePublicEventData = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result = {};
  if (['bank', 'property', 'discard'].includes(value.destination)) result.destination = value.destination;
  if (typeof value.propertyGroup === 'string' && /^[a-z]{2,16}$/.test(value.propertyGroup)) {
    result.propertyGroup = value.propertyGroup;
  }
  if (Number.isFinite(value.amount) && value.amount >= 0 && value.amount <= 1000) result.amount = value.amount;
  return result;
};

const publicEventType = (value) => {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(value)) {
    throw new GameServiceError('The game engine returned an invalid event type.', 500, 'INVALID_GAME_EVENT');
  }
  return value;
};

const requirePool = (pool) => {
  if (!pool) throw new GameServiceError('DATABASE_URL is not configured.', 503, 'DATABASE_UNAVAILABLE');
};

const ensurePlayer = async (client, roomId, playerId) => {
  const result = await client.query(
    'SELECT id FROM game_players WHERE room_id = $1 AND id = $2',
    [roomId, playerId],
  );
  if (!result.rowCount) throw new GameServiceError('Player is not a member of this room.', 404, 'PLAYER_NOT_FOUND');
};

const roomState = async (pool, roomId, playerId) => {
  const result = await pool.query(
    `SELECT r.status, s.version, s.state
       FROM game_rooms r JOIN game_snapshots s ON s.room_id = r.id
      WHERE r.id = $1`,
    [roomId],
  );
  if (!result.rowCount) throw new GameServiceError('Room not found.', 404, 'ROOM_NOT_FOUND');
  if (result.rows[0].status !== 'playing' && result.rows[0].status !== 'finished') {
    throw new GameServiceError('The game has not started.', 409, 'GAME_NOT_STARTED');
  }
  await ensurePlayer(pool, roomId, playerId);
  return result.rows[0];
};

export function createGameService(pool, rules = gameRules) {
  const authenticatePlayer = async (code, token) => {
    requirePool(pool);
    if (typeof code !== 'string' || typeof token !== 'string' || token.length < 32) return null;
    const result = await pool.query(
      `SELECT r.id AS "roomId", p.id AS "playerId"
         FROM game_rooms r JOIN game_players p ON p.room_id = r.id
        WHERE r.code = $1 AND p.token_hash = encode(digest($2, 'sha256'), 'hex')`,
      [code.toUpperCase(), token],
    );
    return result.rows[0] ?? null;
  };

  const getPlayerViewWithVersion = async (roomId, playerId) => {
    requirePool(pool);
    const current = await roomState(pool, roomId, playerId);
    return {
      version: current.version,
      publicState: rules.getPublicGameState(current.state),
      privateState: rules.getPlayerPrivateState(current.state, playerId),
    };
  };

  const getPlayerView = async (roomId, playerId) => {
    return getPlayerViewWithVersion(roomId, playerId);
  };

  const applyPlayerActionWithVersion = async (roomId, playerId, action, expectedVersion) => {
    requirePool(pool);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const roomResult = await client.query(
        'SELECT status FROM game_rooms WHERE id = $1 FOR UPDATE',
        [roomId],
      );
      if (!roomResult.rowCount) throw new GameServiceError('Room not found.', 404, 'ROOM_NOT_FOUND');
      if (roomResult.rows[0].status !== 'playing') {
        throw new GameServiceError('The game is not accepting actions.', 409, 'GAME_NOT_PLAYING');
      }
      await ensurePlayer(client, roomId, playerId);
      const snapshotResult = await client.query(
        'SELECT version, state FROM game_snapshots WHERE room_id = $1 FOR UPDATE',
        [roomId],
      );
      if (!snapshotResult.rowCount) throw new GameServiceError('Room state not found.', 404, 'STATE_NOT_FOUND');
      const current = snapshotResult.rows[0];
      if (expectedVersion !== undefined && expectedVersion !== current.version) {
        throw new GameServiceError('Room state changed. Refresh before acting.', 409, 'VERSION_CONFLICT');
      }

      const applied = rules.applyGameAction(current.state, playerId, action);
      const eventType = publicEventType(applied?.event?.type);
      const eventData = applied.event.data && typeof applied.event.data === 'object' && !Array.isArray(applied.event.data)
        ? applied.event.data
        : {};
      const nextVersion = current.version + 1;
      const update = await client.query(
        `UPDATE game_snapshots
            SET version = $3, state = $4::jsonb, updated_by = $5, updated_at = now()
          WHERE room_id = $1 AND version = $2
          RETURNING version`,
        [roomId, current.version, nextVersion, JSON.stringify(applied.state), playerId],
      );
      const committedVersion = update.rows[0]?.version;
      if (!update.rowCount || committedVersion !== nextVersion) {
        throw new GameServiceError('Room state changed. Refresh before acting.', 409, 'VERSION_CONFLICT');
      }
      if (applied.state.winnerId) {
        const finished = await client.query(
          `UPDATE game_rooms SET status = 'finished'
            WHERE id = $1 AND status = 'playing'
            RETURNING id`,
          [roomId],
        );
        if (!finished.rowCount) {
          throw new GameServiceError('The game is no longer accepting actions.', 409, 'GAME_NOT_PLAYING');
        }
      }
      await client.query(
        `INSERT INTO turn_history (room_id, actor_id, snapshot_version, event_type, event_data)
         VALUES ($1, $2, $3, $4, $5::jsonb)`,
        [roomId, playerId, committedVersion, eventType, JSON.stringify(eventData)],
      );
      const playersResult = await client.query(
        'SELECT id FROM game_players WHERE room_id = $1 ORDER BY seat',
        [roomId],
      );
      const privateStates = Object.fromEntries(playersResult.rows.map(({ id }) => [
        id,
        rules.getPlayerPrivateState(applied.state, id),
      ]));
      const response = {
        version: committedVersion,
        publicState: rules.getPublicGameState(applied.state),
        privateStates,
      };
      await client.query('COMMIT');
      return response;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  };

  const applyPlayerAction = async (roomId, playerId, action, expectedVersion) => {
    return applyPlayerActionWithVersion(
      roomId,
      playerId,
      action,
      expectedVersion,
    );
  };

  const getRoomPlayerIds = async (roomId) => {
    requirePool(pool);
    const result = await pool.query(
      'SELECT id FROM game_players WHERE room_id = $1 ORDER BY seat',
      [roomId],
    );
    return result.rows.map(({ id }) => id);
  };

  return {
    authenticatePlayer,
    getPlayerView,
    getPlayerViewWithVersion,
    applyPlayerAction,
    applyPlayerActionWithVersion,
    getRoomPlayerIds,
  };
}

let activeService;

export const configureGameService = (pool) => {
  activeService = createGameService(pool);
  return activeService;
};

const activeCallback = (name) => (...args) => {
  if (!activeService) throw new GameServiceError('Game service has not been configured.', 503, 'SERVICE_UNAVAILABLE');
  return activeService[name](...args);
};

export const authenticatePlayer = activeCallback('authenticatePlayer');
export const getPlayerView = activeCallback('getPlayerView');
export const applyPlayerAction = activeCallback('applyPlayerAction');
export const getRoomPlayerIds = activeCallback('getRoomPlayerIds');
