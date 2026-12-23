export type PropertyGroup =
  | 'blue'
  | 'green'
  | 'orange'
  | 'pink'
  | 'red'
  | 'yellow'
  | 'lightBlue'
  | 'brown'
  | 'rail'
  | 'utility';

export const PROPERTY_GROUP_META: Record<PropertyGroup, { name: string; color: string; complete: number; rentSchedule: number[] }> = {
  blue: { name: 'DARK BLUE', color: '#1f4e8c', complete: 2, rentSchedule: [3, 8] },
  green: { name: 'GREEN', color: '#55936a', complete: 3, rentSchedule: [2, 4, 7] },
  orange: { name: 'ORANGE', color: '#df883b', complete: 3, rentSchedule: [1, 3, 5] },
  pink: { name: 'PINK', color: '#cf79a8', complete: 3, rentSchedule: [1, 2, 4] },
  red: { name: 'RED', color: '#c94c4c', complete: 3, rentSchedule: [2, 3, 6] },
  yellow: { name: 'YELLOW', color: '#d8b63e', complete: 3, rentSchedule: [2, 4, 6] },
  lightBlue: { name: 'LIGHT BLUE', color: '#79b9d1', complete: 3, rentSchedule: [1, 2, 3] },
  brown: { name: 'BROWN', color: '#8b5a3c', complete: 2, rentSchedule: [1, 2] },
  rail: { name: 'RAILROAD', color: '#494746', complete: 4, rentSchedule: [1, 2, 3, 4] },
  utility: { name: 'UTILITIES', color: '#567e7b', complete: 2, rentSchedule: [1, 2] },
};

export interface GameCard {
  id: string;
  type: 'money' | 'property' | 'wild' | 'rent' | 'action' | 'house' | 'hotel';
  title: string;
  value: number;
  group?: PropertyGroup;
  groups?: PropertyGroup[];
  action?: string;
  rent?: number[];
  rentSchedule?: number[];
  rentSchedules?: Partial<Record<PropertyGroup, number[]>>;
  rentScope?: 'all' | 'single';
  setSize?: number;
}

export interface GamePlayerPublicState {
  id: string;
  displayName: string;
  handCount: number;
  bank: GameCard[];
  properties: Record<PropertyGroup, GameCard[]>;
  completeSets: number;
}

export interface GamePublicState {
  status: 'playing' | 'finished';
  turnNumber: number;
  currentPlayerId: string | null;
  cardsPlayedThisTurn: number;
  drewThisTurn: boolean;
  deckCount: number;
  discardPile: GameCard[];
  players: GamePlayerPublicState[];
  pendingAction: null | {
    actorId: string;
    targetId: string;
    currentResponder: string;
    type: string;
    cardTitle?: string;
    group?: PropertyGroup;
    amount?: number;
  };
  winnerId: string | null;
}

export interface PlayerPrivateState {
  hand: GameCard[];
}

export interface RoomPlayer {
  id: string;
  displayName: string;
  seat: number;
  isHost: boolean;
}

export interface RoomView {
  room: {
    id: string;
    code: string;
    status: 'waiting' | 'playing' | 'finished';
    version: number;
    state: GamePublicState | { turnNumber: number; players: Record<string, never> };
    createdAt?: string;
  };
  players: RoomPlayer[];
  history: Array<{
    id: string;
    eventType: string;
    eventData: Record<string, string | number>;
    snapshotVersion: number;
    actorName: string | null;
    createdAt: string;
  }>;
}

export interface RoomSession {
  token: string;
  code: string;
  playerId: string;
  displayName: string;
  isHost: boolean;
}

export interface GameAction {
  type: string;
  [key: string]: unknown;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });
  const body = await response.json().catch(() => ({})) as { error?: string; code?: string } & T;
  if (!response.ok) {
    const error = new Error(body.error || `Request failed (${response.status}).`) as Error & { code?: string; status?: number };
    error.code = body.code;
    error.status = response.status;
    throw error;
  }
  return body;
}

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

export const getDatabaseHealth = () =>
  request<{ status: 'ok'; database: 'connected' }>('/api/health');

export const createRoom = (displayName: string) =>
  request<{ token: string; player: RoomPlayer; room: RoomView['room']; players: RoomPlayer[]; history: [] }>(
    '/api/rooms',
    { method: 'POST', body: JSON.stringify({ displayName }) },
  );

export const joinRoom = (code: string, displayName: string) =>
  request<{ token: string; player: RoomPlayer; room: RoomView['room']; players: RoomPlayer[]; history: [] }>(
    `/api/rooms/${encodeURIComponent(code)}/join`,
    { method: 'POST', body: JSON.stringify({ displayName }) },
  );

export const startRoom = (code: string, token: string) =>
  request<{ room: { id: string; code: string; status: 'playing'; version: number }; publicState: GamePublicState; privateState: PlayerPrivateState }>(
    `/api/rooms/${encodeURIComponent(code)}/start`,
    { method: 'POST', headers: bearer(token) },
  );

export const getRoom = (code: string) => request<RoomView>(`/api/rooms/${encodeURIComponent(code)}`);

export const getPlayerState = (code: string, token: string) =>
  request<{
    room: { id: string; code: string; status: 'playing' | 'finished'; version: number };
    publicState: GamePublicState;
    privateState: PlayerPrivateState;
  }>(
    `/api/rooms/${encodeURIComponent(code)}/state`,
    { headers: bearer(token) },
  );

export const sendRoomAction = (
  code: string,
  token: string,
  action: GameAction,
  expectedVersion?: number,
) =>
  request<{
    version: number;
    publicState: GamePublicState;
    privateState?: PlayerPrivateState;
    privateStates?: Record<string, PlayerPrivateState>;
  }>(
    `/api/rooms/${encodeURIComponent(code)}/actions`,
    {
      method: 'POST',
      headers: bearer(token),
      body: JSON.stringify({ action, ...(expectedVersion ? { expectedVersion } : {}) }),
    },
  );
