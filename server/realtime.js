import { Server } from 'socket.io';

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isValidVersion = (version) => Number.isSafeInteger(version) && version >= 1;

export function attachRealtime(httpServer, callbacks) {
  for (const name of [
    'authenticatePlayer',
    'getPlayerView',
    'applyPlayerAction',
    'getRoomPlayerIds',
  ]) {
    if (typeof callbacks?.[name] !== 'function') {
      throw new TypeError(`attachRealtime requires a ${name} callback.`);
    }
  }

  const allowedOrigins = new Set([
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    ...(process.env.SOCKET_ALLOWED_ORIGINS ?? '').split(',').map((origin) => origin.trim()).filter(Boolean),
  ]);
  const io = new Server(httpServer, {
    cors: {
      origin: (origin, callback) => {
        if (!origin || allowedOrigins.has(origin)) {
          callback(null, true);
        } else {
          callback(new Error('Origin not allowed.'));
        }
      },
    },
  });
  const connectedPlayers = new Map();

  const presenceFor = (roomId) => ({
    playerIds: [...(connectedPlayers.get(roomId)?.keys() ?? [])],
  });

  const addPlayerSocket = (roomId, playerId, socketId) => {
    let players = connectedPlayers.get(roomId);
    if (!players) {
      players = new Map();
      connectedPlayers.set(roomId, players);
    }
    let socketIds = players.get(playerId);
    if (!socketIds) {
      socketIds = new Set();
      players.set(playerId, socketIds);
    }
    socketIds.add(socketId);
  };

  const removePlayerSocket = (roomId, playerId, socketId) => {
    const players = connectedPlayers.get(roomId);
    const socketIds = players?.get(playerId);
    if (!players || !socketIds) return false;
    socketIds.delete(socketId);
    if (socketIds.size === 0) players.delete(playerId);
    if (players.size === 0) connectedPlayers.delete(roomId);
    return true;
  };

  io.use(async (socket, next) => {
    const { code, token } = socket.handshake.auth ?? {};
    if (typeof code !== 'string' || typeof token !== 'string' || !code || !token) {
      next(new Error('Unauthorized.'));
      return;
    }

    try {
      const identity = await callbacks.authenticatePlayer(code, token);
      if (
        !isRecord(identity)
        || typeof identity.roomId !== 'string'
        || typeof identity.playerId !== 'string'
        || !identity.roomId
        || !identity.playerId
      ) {
        next(new Error('Unauthorized.'));
        return;
      }
      socket.data.roomId = identity.roomId;
      socket.data.playerId = identity.playerId;
      next();
    } catch {
      next(new Error('Unauthorized.'));
    }
  });

  io.on('connection', (socket) => {
    const { roomId, playerId } = socket.data;
    socket.data.ready = false;

    socket.on('game:action', async (action, acknowledge) => {
      const reply = typeof acknowledge === 'function' ? acknowledge : () => {};
      if (!socket.data.ready) {
        reply({ ok: false, error: 'Connection is not ready.' });
        return;
      }

      try {
        const playerIds = await callbacks.getRoomPlayerIds(roomId);
        if (!Array.isArray(playerIds) || !playerIds.every((recipientId) => typeof recipientId === 'string')) {
          throw new Error('Invalid room players.');
        }
        const result = await callbacks.applyPlayerAction(roomId, playerId, action);
        if (
          !isRecord(result)
          || !isValidVersion(result.version)
          || !Object.hasOwn(result, 'publicState')
          || !isRecord(result.privateStates)
        ) {
          throw new Error('Invalid action result.');
        }

        const publicEnvelope = { version: result.version, publicState: result.publicState };
        io.to(roomId).emit('game:state', publicEnvelope);
        for (const recipientId of playerIds) {
          if (typeof recipientId !== 'string' || !Object.hasOwn(result.privateStates, recipientId)) {
            continue;
          }
          for (const connectedSocket of io.sockets.sockets.values()) {
            if (
              connectedSocket.data.ready
              && connectedSocket.data.roomId === roomId
              && connectedSocket.data.playerId === recipientId
            ) {
              connectedSocket.emit('game:privateState', {
                version: result.version,
                privateState: result.privateStates[recipientId],
              });
            }
          }
        }
        reply({ ok: true, version: result.version });
      } catch {
        reply({ ok: false, error: 'Could not apply that action.' });
      }
    });

    socket.on('disconnect', () => {
      if (removePlayerSocket(roomId, playerId, socket.id)) {
        io.to(roomId).emit('game:presence', presenceFor(roomId));
      }
    });

    void (async () => {
      try {
        const view = await callbacks.getPlayerView(roomId, playerId);
        if (!socket.connected) return;
        if (
          !isRecord(view)
          || !isValidVersion(view.version)
          || !Object.hasOwn(view, 'publicState')
          || !Object.hasOwn(view, 'privateState')
        ) {
          throw new Error('Invalid player view.');
        }
        await socket.join(roomId);
        if (!socket.connected) {
          await socket.leave(roomId);
          return;
        }
        addPlayerSocket(roomId, playerId, socket.id);
        socket.data.ready = true;
        socket.emit('game:state', { version: view.version, publicState: view.publicState });
        socket.emit('game:privateState', { version: view.version, privateState: view.privateState });
        socket.to(roomId).emit('game:presence', presenceFor(roomId));
      } catch {
        socket.disconnect(true);
      }
    })();
  });

  return io;
}
