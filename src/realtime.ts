/// <reference types="vite/client" />

import { io, type Socket } from 'socket.io-client';

export type PublicState = unknown;
export type PrivateState = unknown;
export type PlayerAction = unknown;

export interface PresencePayload {
  playerIds: string[];
}

export interface ActionAcknowledgement {
  ok: true;
  version: number;
}

export interface ActionErrorAcknowledgement {
  ok: false;
  error: string;
  version?: number;
}

export interface PublicStateEnvelope<TPublicState = PublicState> {
  version: number;
  publicState: TPublicState;
}

export interface PrivateStateEnvelope<TPrivateState = PrivateState> {
  version: number;
  privateState: TPrivateState;
}

interface ServerToClientEvents<TPublicState, TPrivateState> {
  'game:state': (state: PublicStateEnvelope<TPublicState>) => void;
  'game:privateState': (state: PrivateStateEnvelope<TPrivateState>) => void;
  'game:presence': (presence: PresencePayload) => void;
}

interface ClientToServerEvents<TAction> {
  'game:action': (
    action: TAction,
    acknowledge: (result: ActionAcknowledgement | ActionErrorAcknowledgement) => void,
  ) => void;
}

export interface RoomConnection<
  TPublicState = PublicState,
  TPrivateState = PrivateState,
  TAction = PlayerAction,
> {
  onPublicState(callback: (state: PublicStateEnvelope<TPublicState>) => void): () => void;
  onPrivateState(callback: (state: PrivateStateEnvelope<TPrivateState>) => void): () => void;
  onPresence(callback: (presence: PresencePayload) => void): () => void;
  onConnectionState(callback: (connected: boolean) => void): () => void;
  onError(callback: (error: Error) => void): () => void;
  sendAction(action: TAction): Promise<ActionAcknowledgement>;
  disconnect(): void;
}

const actionTimeoutMs = 10_000;
const isValidVersion = (version: number) => Number.isSafeInteger(version) && version >= 1;

export function connectRoom<
  TPublicState = PublicState,
  TPrivateState = PrivateState,
  TAction = PlayerAction,
>(code: string, token: string): RoomConnection<TPublicState, TPrivateState, TAction> {
  const socketUrl = import.meta.env.VITE_SOCKET_URL
    ?? (import.meta.env.DEV
      ? `${window.location.protocol}//${window.location.hostname}:3001`
      : window.location.origin);
  const socket: Socket<
    ServerToClientEvents<TPublicState, TPrivateState>,
    ClientToServerEvents<TAction>
  > = io(socketUrl, { auth: { code, token } });
  let latestPublicVersion = 0;
  let latestPrivateVersion = 0;

  return {
    onPublicState: (callback) => {
      const onState = (envelope: PublicStateEnvelope<TPublicState>) => {
        if (!isValidVersion(envelope.version) || envelope.version < latestPublicVersion) return;
        latestPublicVersion = envelope.version;
        callback(envelope);
      };
      socket.on('game:state', onState);
      return () => socket.off('game:state', onState);
    },
    onPrivateState: (callback) => {
      const onState = (envelope: PrivateStateEnvelope<TPrivateState>) => {
        if (!isValidVersion(envelope.version) || envelope.version < latestPrivateVersion) return;
        latestPrivateVersion = envelope.version;
        callback(envelope);
      };
      socket.on('game:privateState', onState);
      return () => socket.off('game:privateState', onState);
    },
    onPresence: (callback) => {
      socket.on('game:presence', callback);
      return () => socket.off('game:presence', callback);
    },
    onConnectionState: (callback) => {
      const onConnect = () => callback(true);
      const onDisconnect = () => callback(false);
      socket.on('connect', onConnect);
      socket.on('disconnect', onDisconnect);
      callback(socket.connected);
      return () => {
        socket.off('connect', onConnect);
        socket.off('disconnect', onDisconnect);
      };
    },
    onError: (callback) => {
      socket.on('connect_error', callback);
      return () => socket.off('connect_error', callback);
    },
    sendAction: (action) => new Promise((resolve, reject) => {
      if (!socket.connected) {
        reject(new Error('Not connected to the room.'));
        return;
      }
      const timeout = setTimeout(
        () => reject(new Error('Timed out waiting for the action acknowledgement.')),
        actionTimeoutMs,
      );
      socket.emit('game:action', action, (acknowledgement) => {
        clearTimeout(timeout);
        if (!acknowledgement?.ok) {
          reject(new Error(acknowledgement?.error ?? 'Could not apply that action.'));
        } else {
          resolve(acknowledgement);
        }
      });
    }),
    disconnect: () => {
      socket.disconnect();
      socket.removeAllListeners();
    },
  };
}
