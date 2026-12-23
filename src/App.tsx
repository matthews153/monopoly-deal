import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import {
  createRoom,
  getDatabaseHealth,
  getPlayerState,
  getRoom,
  joinRoom,
  PROPERTY_GROUP_META,
  sendRoomAction,
  startRoom,
  type GameAction,
  type GameCard,
  type GamePublicState,
  type PlayerPrivateState,
  type PropertyGroup,
  type RoomSession,
  type RoomView,
} from './api';
import { connectRoom, type RoomConnection } from './realtime';

const sessionStorageKey = 'monopoly-deal-room-session';
const art: Record<string, ReactNode> = {
  building: <path d="M27 67V37l23-14 23 14v30M20 67h60M38 43h8v9h-8zm18 0h8v9h-8zM43 67V54h14v13" />,
  bolt: <path d="m55 19-25 34h17l-5 23 28-38H52z" />,
  train: <path d="M34 22h32a8 8 0 0 1 8 8v29a8 8 0 0 1-8 8H34a8 8 0 0 1-8-8V30a8 8 0 0 1 8-8Zm-8 28h48M36 67l-8 9m36-9 8 9M36 34h12m8 0h12" />,
  wild: <path d="M27 28c10-8 17 10 25 0s15 8 24 0M27 49c10-8 17 10 25 0s15 8 24 0M27 70c10-8 17 10 25 0s15 8 24 0" />,
  house: <path d="m22 47 28-24 28 24M30 43v29h40V43M44 72V53h14v19" />,
  key: <><circle cx="37" cy="42" r="15" /><path d="m48 53 24 24m-9-9 8-8m-15 1 8-8" /></>,
  hotel: <path d="m21 42 29-20 29 20M29 39v34h42V39M40 50h20M40 59h20M40 68h20M47 22v-8h8v8" />,
  banknote: <><rect x="14" y="21" width="72" height="58" rx="4" /><rect x="19" y="26" width="62" height="48" rx="2" /><circle cx="50" cy="50" r="17" /><circle cx="50" cy="50" r="12" /><path d="M24 35c5 0 8-3 8-7m36 0c0 4 3 7 8 7M24 65c5 0 8 3 8 7m36 0c0-4 3-7 8-7M28 49h5m34 0h5M50 29v4m0 34v4" /></>,
  exchange: <><path d="M24 35h49l-9-9m9 9-9 9M76 65H27l9 9m-9-9 9-9" /><path d="M50 41v18" /></>,
  stop: <><circle cx="50" cy="50" r="29" /><path d="M35 35l30 30" /></>,
  birthday: <><path d="M27 63h46v14H27zM34 63V49h32v14M42 49V35m16 14V35" /><path d="M38 31c-5-7 5-7 0-14m20 14c-5-7 5-7 0-14" /></>,
  pass: <><path d="M24 50h49m-11-11 11 11-11 11" /><path d="M30 31h22M30 69h22" /></>,
  double: <><path d="M28 34h44v32H28zM50 34v32M34 47h10m12 0h10m-5-5v10" /><path d="M38 58h4m16 0h4" /></>,
};

const groupClass = (group?: PropertyGroup) => group ? `property-${group}` : '';
const getGroupName = (group: PropertyGroup) => PROPERTY_GROUP_META[group]?.name ?? group.toUpperCase();
const getRentText = (card: GameCard) => {
  if (card.type === 'property' && card.rentSchedule?.length) {
    return `RENT ${card.rentSchedule.map((value, index) => `${index + 1}:$${value}M`).join(' · ')}`;
  }
  if (card.type === 'wild' && card.groups?.length) {
    return card.groups.length === Object.keys(PROPERTY_GROUP_META).length
      ? 'ANY PROPERTY COLOR'
      : card.groups.map(getGroupName).join(' · ');
  }
  if (card.type === 'rent') {
    return card.rentScope === 'single'
      ? 'ONE PLAYER · ANY COLOR'
      : `ALL PLAYERS · ${card.groups?.map(getGroupName).join(' / ') ?? 'RENT'}`;
  }
  if (card.type === 'house' || card.action === 'house') return '+$3M RENT ON A SET';
  if (card.type === 'hotel' || card.action === 'hotel') return '+$4M RENT ON A SET';
  return card.action?.replaceAll('-', ' ').toUpperCase() ?? card.type.toUpperCase();
};
const isActionCard = (card: GameCard) => ['rent', 'action', 'house', 'hotel'].includes(card.type);

function CardFace({ card, discard = false }: { card: GameCard; discard?: boolean }) {
  const rentSchedule = card.rentSchedule
    ?? (card.group ? PROPERTY_GROUP_META[card.group]?.rentSchedule : undefined);
  const banner = card.type === 'money'
    ? ''
    : card.type === 'property'
    ? card.title
    : card.type === 'wild'
      ? 'WILD PROPERTY'
      : card.type === 'action'
        ? 'ACTION'
        : card.type.toUpperCase();
  const illustration = card.type === 'wild' ? art.wild
      : card.action === 'house' ? art.house
        : card.action === 'hotel' ? art.hotel
      : card.type === 'house' ? art.house
        : card.type === 'hotel' ? art.hotel
          : card.type === 'rent' ? art.house
            : card.action === 'deal-breaker' || card.action === 'sly-deal' ? art.key
              : card.action === 'forced-deal' ? art.exchange
                : card.action === 'just-say-no' ? art.stop
                  : card.action === 'birthday' ? art.birthday
                    : card.action === 'pass-go' ? art.pass
                      : card.action === 'double-rent' ? art.double
              : card.type === 'property' && card.group === 'rail' ? art.train
                : card.type === 'property' && card.group === 'utility' ? art.bolt
                  : art.building;
  const groupColors = card.groups?.map(group => PROPERTY_GROUP_META[group].color) ?? [];
  const classes = [
    'card-face',
    `face-${card.type}`,
    card.group ? groupClass(card.group) : '',
    card.action ? `action-${card.action}` : '',
    card.groups?.length === 2 ? 'face-dual' : '',
    card.groups?.length === Object.keys(PROPERTY_GROUP_META).length ? 'face-all-colors' : '',
  ].filter(Boolean).join(' ');
  return (
    <span className={classes} style={groupColors.length ? { '--group-colors': groupColors.join(',') } as CSSProperties : undefined}>
      {!discard && card.type !== 'money' && <span className="card-corner">{card.value ? `$${card.value}` : '↔'}</span>}
      {card.type !== 'money' && <span className="card-banner">{banner}</span>}
      {card.type !== 'property' && card.type !== 'money' && <span className="card-title">{card.title}</span>}
      {card.groups && card.groups.length > 0 && <span className="card-groups" aria-hidden="true">
        {card.groups.length === Object.keys(PROPERTY_GROUP_META).length
          ? <span className="all-colors">ALL COLORS</span>
          : card.groups.map(group => <i key={group} style={{ backgroundColor: PROPERTY_GROUP_META[group].color }} />)}
      </span>}
      {card.type === 'money'
        ? <span className="banknote-art" aria-hidden="true">
          <svg viewBox="0 0 100 100">{art.banknote}</svg>
          <strong>${card.value}<small>M</small></strong>
        </span>
        : card.type === 'property' && rentSchedule?.length
        ? <span className="rent-chart" role="img" aria-label={`Rent: ${rentSchedule.map((value, index) => `${index + 1} ${index === 0 ? 'property' : 'properties'}, $${value} million`).join('; ')}`}>
          {rentSchedule.map((value, index) => <span className="rent-row" key={index}>
            <span className="rent-set" aria-hidden="true">
              <span className="rent-count">{index + 1}</span>
              <span className="rent-pips">{Array.from({ length: index + 1 }, (_, pip) => <i key={pip} />)}</span>
            </span>
            <strong>${value}M</strong>
          </span>)}
        </span>
        : <span className="card-art"><svg viewBox="0 0 100 100" aria-hidden="true">{illustration}</svg></span>}
      {card.type !== 'property' && card.type !== 'money' && <span className="card-footer">{getRentText(card)}</span>}
      {!discard && card.type !== 'property' && card.type !== 'money' && <span className="card-corner bottom">{card.value ? `$${card.value}` : '↔'}</span>}
    </span>
  );
}

function GameCard({
  card,
  onSelect,
  selected = false,
  style,
}: {
  card: GameCard;
  onSelect?: () => void;
  selected?: boolean;
  style?: CSSProperties;
}) {
  const classes = `game-card card-type-${card.type} ${groupClass(card.group)} ${selected ? 'is-selected' : ''}`;
  if (!onSelect) return <span className={classes}><CardFace card={card} discard /></span>;
  return (
    <button className={classes} style={style} type="button" onClick={onSelect} aria-pressed={selected} aria-label={`Select ${card.title}`}>
      <CardFace card={card} />
    </button>
  );
}

function RoomDialog({
  open,
  busy,
  error,
  session,
  room,
  onClose,
  onLeave,
  onCreate,
  onJoin,
  onStart,
}: {
  open: boolean;
  busy: boolean;
  error: string;
  session: RoomSession | null;
  room: RoomView | null;
  onClose: () => void;
  onLeave: () => void;
  onCreate: (name: string) => void;
  onJoin: (name: string, code: string) => void;
  onStart: () => void;
}) {
  const [mode, setMode] = useState<'create' | 'join'>('create');
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  if (!open) return null;

  if (session) {
    const waiting = room?.room.status === 'waiting';
    const canStart = Boolean(session.isHost && waiting && (room?.players.length ?? 0) >= 2);
    return (
      <div className="dialog-backdrop" onMouseDown={event => event.target === event.currentTarget && onClose()}>
        <section className="end-dialog room-dialog" role="dialog" aria-modal="true" aria-labelledby="room-dialog-title">
          <button className="dialog-close" type="button" onClick={onClose} aria-label="Close dialog">×</button>
          <span className="dialog-kicker">NEON ROOM · {room?.room.status.toUpperCase() ?? 'LOADING'}</span>
          <h2 id="room-dialog-title">{room?.room.code ?? session.code}</h2>
          <p>Share this code with guests. Player seats, private hands, public state, and turn history are stored server-side.</p>
          <div className="room-details"><span>{room?.players.length ?? 1} / 5 seats</span><span>Snapshot v{room?.room.version ?? 1}</span></div>
          {waiting && <p className="room-note">{session.isHost ? 'Start when at least two players have joined.' : 'Waiting for the host to start the game.'}</p>}
          {room?.history.length ? <div className="room-history">
            <strong>RECENT TABLE EVENTS</strong>
            {room.history.slice(-4).reverse().map(event => <span key={event.id}>{event.actorName ?? 'A player'} · {event.eventType.replaceAll('_', ' ')}</span>)}
          </div> : null}
          {canStart && <button className="end-turn-button" type="button" onClick={onStart} disabled={busy}>START GAME <span aria-hidden="true">→</span></button>}
          <button className="room-copy-button" type="button" onClick={() => {
            void navigator.clipboard?.writeText(room?.room.code ?? session.code);
          }}>COPY ROOM CODE</button>
          <button className="leave-room-link" type="button" onClick={onLeave}>Leave this room on this tab</button>
          {error && <p className="room-error" role="alert">{error}</p>}
        </section>
      </div>
    );
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (mode === 'create') onCreate(name);
    else onJoin(name, code);
  };
  return (
    <div className="dialog-backdrop" onMouseDown={event => event.target === event.currentTarget && onClose()}>
      <section className="end-dialog room-dialog" role="dialog" aria-modal="true" aria-labelledby="room-dialog-title">
        <button className="dialog-close" type="button" onClick={onClose} aria-label="Close dialog">×</button>
        <span className="dialog-kicker">NEON ROOM</span>
        <h2 id="room-dialog-title">{mode === 'create' ? 'Set the table.' : 'Join the table.'}</h2>
        <p>Guest rooms are stored in Neon. Game state and turn actions are validated by the server.</p>
        <div className="room-tabs" role="tablist" aria-label="Room action">
          <button type="button" role="tab" aria-selected={mode === 'create'} onClick={() => setMode('create')}>CREATE ROOM</button>
          <button type="button" role="tab" aria-selected={mode === 'join'} onClick={() => setMode('join')}>JOIN ROOM</button>
        </div>
        <form className="room-form" onSubmit={submit}>
          <label htmlFor="guest-name">Your name</label>
          <input id="guest-name" autoComplete="nickname" maxLength={24} required value={name} onChange={event => setName(event.target.value)} placeholder="Choose a table name" />
          {mode === 'join' && <>
            <label htmlFor="room-code">Room code</label>
            <input id="room-code" autoComplete="off" maxLength={8} required value={code} onChange={event => setCode(event.target.value.toUpperCase())} placeholder="8-character code" />
          </>}
          {error && <p className="room-error" role="alert">{error}</p>}
          <button className="end-turn-button" type="submit" disabled={busy}>{busy ? 'CONNECTING…' : mode === 'create' ? 'CREATE ROOM' : 'JOIN ROOM'} <span aria-hidden="true">→</span></button>
        </form>
        <small className="room-note">Guest access only. Your room token stays in this browser tab.</small>
      </section>
    </div>
  );
}

function readSession(): RoomSession | null {
  try {
    const stored = sessionStorage.getItem(sessionStorageKey);
    return stored ? JSON.parse(stored) as RoomSession : null;
  } catch {
    sessionStorage.removeItem(sessionStorageKey);
    return null;
  }
}

export default function App() {
  const [roomSession, setRoomSession] = useState<RoomSession | null>(readSession);
  const [room, setRoom] = useState<RoomView | null>(null);
  const [game, setGame] = useState<GamePublicState | null>(null);
  const [privateState, setPrivateState] = useState<PlayerPrivateState | null>(null);
  const [presence, setPresence] = useState<string[]>([]);
  const [databaseStatus, setDatabaseStatus] = useState<'checking' | 'connected' | 'offline'>('checking');
  const [socketConnected, setSocketConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [roomDialogOpen, setRoomDialogOpen] = useState(false);
  const [roomError, setRoomError] = useState('');
  const [toast, setToast] = useState('');
  const [muted, setMuted] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [actionCard, setActionCard] = useState<GameCard | null>(null);
  const [actionTarget, setActionTarget] = useState('');
  const [actionGroup, setActionGroup] = useState<PropertyGroup | ''>('');
  const [ownPropertyId, setOwnPropertyId] = useState('');
  const [targetPropertyId, setTargetPropertyId] = useState('');
  const [doubleRentCardId, setDoubleRentCardId] = useState('');
  const [discardIds, setDiscardIds] = useState<string[]>([]);
  const [turnDialogOpen, setTurnDialogOpen] = useState(false);
  const socketRef = useRef<RoomConnection<GamePublicState, PlayerPrivateState, GameAction> | null>(null);
  const sessionRef = useRef(roomSession);
  const versionRef = useRef(1);
  const actionLock = useRef(false);
  const toastTimer = useRef<number | undefined>(undefined);

  useEffect(() => { sessionRef.current = roomSession; }, [roomSession]);
  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 2600);
  }, []);

  const connectToGame = useCallback((session: RoomSession) => {
    if (socketRef.current) return;
    const connection = connectRoom<GamePublicState, PlayerPrivateState, GameAction>(session.code, session.token);
    socketRef.current = connection;
    connection.onPublicState(envelope => {
      if (envelope.version < versionRef.current) return;
      versionRef.current = envelope.version;
      setGame(envelope.publicState);
    });
    connection.onPrivateState(envelope => {
      if (envelope.version < versionRef.current) return;
      versionRef.current = envelope.version;
      setPrivateState(envelope.privateState);
    });
    connection.onPresence(value => setPresence(value.playerIds));
    connection.onConnectionState(setSocketConnected);
    connection.onError(error => notify(error.message));
  }, [notify]);

  const refreshRoom = useCallback(async (session: RoomSession) => {
    const latest = await getRoom(session.code);
    setRoom(latest);
    if (latest.room.status === 'playing' || latest.room.status === 'finished') {
      if (!socketRef.current) {
        const view = await getPlayerState(session.code, session.token);
        versionRef.current = view.room.version;
        setGame(view.publicState);
        setPrivateState(view.privateState);
        connectToGame(session);
      } else if (latest.room.version > versionRef.current) {
        const view = await getPlayerState(session.code, session.token);
        versionRef.current = view.room.version;
        setGame(view.publicState);
        setPrivateState(view.privateState);
      }
    }
    return latest;
  }, [connectToGame, socketConnected]);

  useEffect(() => {
    let active = true;
    getDatabaseHealth().then(() => active && setDatabaseStatus('connected')).catch(() => active && setDatabaseStatus('offline'));
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!roomSession) return;
    let active = true;
    const refresh = async () => {
      try {
        const latest = await refreshRoom(roomSession);
        if (active && latest.room.status === 'playing' && !socketRef.current) connectToGame(roomSession);
      } catch {
        if (active) setDatabaseStatus('offline');
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, socketConnected ? 6000 : 2500);
    return () => { active = false; window.clearInterval(timer); };
  }, [connectToGame, refreshRoom, roomSession, socketConnected]);

  useEffect(() => () => {
    socketRef.current?.disconnect();
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
  }, []);

  const acceptSession = (result: Awaited<ReturnType<typeof createRoom>>) => {
    const session: RoomSession = {
      token: result.token,
      code: result.room.code,
      playerId: result.player.id,
      displayName: result.player.displayName,
      isHost: result.player.isHost,
    };
    sessionStorage.setItem(sessionStorageKey, JSON.stringify(session));
    sessionRef.current = session;
    setRoomSession(session);
    setRoom({ room: result.room, players: result.players, history: result.history });
    setRoomDialogOpen(false);
    setRoomError('');
    notify(`Room ${result.room.code} is ready. Share the code with guests.`);
  };

  const handleCreateRoom = async (displayName: string) => {
    setBusy(true);
    setRoomError('');
    try { acceptSession(await createRoom(displayName)); }
    catch (error) { setRoomError(error instanceof Error ? error.message : 'Could not create the room.'); }
    finally { setBusy(false); }
  };

  const handleJoinRoom = async (displayName: string, code: string) => {
    setBusy(true);
    setRoomError('');
    try { acceptSession(await joinRoom(code, displayName)); }
    catch (error) { setRoomError(error instanceof Error ? error.message : 'Could not join the room.'); }
    finally { setBusy(false); }
  };

  const handleStartRoom = async () => {
    const session = sessionRef.current;
    if (!session) return;
    setBusy(true);
    setRoomError('');
    try {
      const started = await startRoom(session.code, session.token);
      versionRef.current = started.room.version;
      setGame(started.publicState);
      setPrivateState(started.privateState);
      setRoom(current => current ? { ...current, room: { ...current.room, ...started.room, state: started.publicState } } : current);
      setRoomDialogOpen(false);
      connectToGame(session);
      notify('Game started. Your hand is private to this seat.');
    } catch (error) {
      setRoomError(error instanceof Error ? error.message : 'Could not start the game.');
    } finally { setBusy(false); }
  };

  const performAction = async (action: GameAction) => {
    const session = sessionRef.current;
    if (!session || actionLock.current) return;
    actionLock.current = true;
    setBusy(true);
    try {
      if (socketRef.current && socketConnected) {
        const acknowledgement = await socketRef.current.sendAction(action);
        versionRef.current = Math.max(versionRef.current, acknowledgement.version);
      } else {
        const result = await sendRoomAction(session.code, session.token, action, versionRef.current);
        versionRef.current = result.version;
        setGame(result.publicState);
        if (result.privateState) setPrivateState(result.privateState);
        else if (result.privateStates?.[session.playerId]) setPrivateState(result.privateStates[session.playerId]);
      }
      setSelectedId(null);
      setActionCard(null);
      setTurnDialogOpen(false);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Action could not be completed.';
      notify(message);
      if (message.toLowerCase().includes('version') || message.toLowerCase().includes('refresh')) {
        try {
          const current = await getPlayerState(session.code, session.token);
          versionRef.current = current.room.version;
          setGame(current.publicState);
          setPrivateState(current.privateState);
        } catch { setDatabaseStatus('offline'); }
      }
    } finally {
      actionLock.current = false;
      setBusy(false);
    }
  };

  const me = game?.players.find(player => player.id === roomSession?.playerId);
  const opponents = game?.players.filter(player => player.id !== roomSession?.playerId) ?? [];
  const myHand = privateState?.hand ?? [];
  const isMyTurn = Boolean(game && roomSession && game.currentPlayerId === roomSession.playerId);
  const isPendingResponse = Boolean(game?.pendingAction?.currentResponder === roomSession?.playerId);
  const canPlay = Boolean(roomSession && databaseStatus === 'connected' && isMyTurn && game?.status === 'playing' && game.drewThisTurn && game.cardsPlayedThisTurn < 3 && !game.pendingAction && !busy);
  const canDraw = Boolean(roomSession && databaseStatus === 'connected' && isMyTurn && game?.status === 'playing' && !game.drewThisTurn && !game.pendingAction && !busy && game.deckCount > 0);
  const activePlayerName = game?.players.find(player => player.id === game.currentPlayerId)?.displayName ?? 'Waiting';
  const propertyGroups = useMemo(() => me
    ? Object.entries(me.properties).filter(([, cards]) => cards.length > 0) as Array<[PropertyGroup, GameCard[]]>
    : [], [me]);
  const openRoomDialog = () => { setRoomError(''); setRoomDialogOpen(true); };

  const openCard = (card: GameCard) => {
    setSelectedId(card.id);
    if (card.action === 'just-say-no') {
      if (isPendingResponse) void performAction({ type: 'respond', choice: 'say_no', cardId: card.id });
      else notify('Just Say No can only be used to cancel an action against you.');
      return;
    }
    if (card.type === 'money' || card.type === 'property' || card.type === 'wild') {
      if (card.type === 'money') void performAction({ type: 'play_to_bank', cardId: card.id });
      else if (card.type === 'property' && card.group) void performAction({ type: 'play_property', cardId: card.id, group: card.group });
      else {
        setActionCard(card);
        setActionGroup(card.groups?.[0] ?? '');
      }
      return;
    }
    if (card.action === 'pass-go') {
      void performAction({ type: 'play_action', cardId: card.id });
      return;
    }
    setActionCard(card);
    setActionTarget('');
    setOwnPropertyId('');
    setTargetPropertyId('');
    setDoubleRentCardId('');
    setActionGroup('');
  };

  const targetPlayer = game?.players.find(player => player.id === actionTarget);
  const actionName = actionCard?.action ?? actionCard?.type ?? '';
  const groupOptions = actionCard?.type === 'wild'
    ? actionCard.groups ?? []
    : actionName === 'rent'
      ? (actionCard?.groups ?? []).filter(group => (me?.properties[group] ?? []).length > 0)
      : actionName === 'deal-breaker'
        ? Object.keys(PROPERTY_GROUP_META).filter(group => (targetPlayer?.properties[group as PropertyGroup] ?? []).length >= PROPERTY_GROUP_META[group as PropertyGroup].complete) as PropertyGroup[]
        : ['house', 'hotel'].includes(actionName)
          ? Object.keys(PROPERTY_GROUP_META).filter(group => (me?.properties[group as PropertyGroup] ?? []).length >= PROPERTY_GROUP_META[group as PropertyGroup].complete && !['rail', 'utility'].includes(group)) as PropertyGroup[]
          : [];
  const needsTarget = ['rent', 'debt-collector', 'sly-deal', 'deal-breaker', 'forced-deal', 'birthday'].includes(actionName);
  const needsGroup = actionCard?.type === 'wild' || ['rent', 'deal-breaker', 'house', 'hotel'].includes(actionName);
  const targetCandidates = game?.players.filter(player => player.id !== roomSession?.playerId) ?? [];
  const eligibleProperties = (player: typeof me, completeAllowed: boolean) => {
    if (!player) return [];
    return Object.values(player.properties).flat().filter(card => {
      const group = card.group;
      if (!group || completeAllowed) return true;
      return (player.properties[group] ?? []).length < PROPERTY_GROUP_META[group].complete;
    });
  };

  const submitActionCard = () => {
    if (!actionCard) return;
    if (actionCard.type === 'wild') {
      if (actionGroup) void performAction({ type: 'play_property', cardId: actionCard.id, group: actionGroup });
      return;
    }
    const action: GameAction = { type: 'play_action', cardId: actionCard.id };
    if (needsTarget && actionTarget) action.targetPlayerId = actionTarget;
    if (actionGroup) action.targetGroup = actionGroup;
    if (targetPropertyId) action.targetCardId = targetPropertyId;
    if (ownPropertyId) action.ownCardId = ownPropertyId;
    if (doubleRentCardId) action.doubleRentCardId = doubleRentCardId;
    void performAction(action);
  };

  const pendingSayNo = myHand.find(card => card.action === 'just-say-no');
  const neededDiscards = Math.max(0, myHand.length - 7);
  const toggleDiscard = (id: string) => setDiscardIds(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]);

  return (
    <main className="game-shell" id="game">
      <header className="topbar">
        <a className="brand" href="#" aria-label="Monopoly Deal home">
          <span className="brand-mark" aria-hidden="true">M</span>
          <span className="brand-copy"><strong>MONOPOLY</strong><small>DEAL</small></span>
        </a>
        <div className="room-meta">
          <span className={`room-dot ${databaseStatus === 'offline' ? 'status-muted' : ''}`} aria-hidden="true" />
          <span>{roomSession ? `ROOM ${room?.room.code ?? roomSession.code}` : 'THE GREEN ROOM'}</span>
          <span className="meta-divider" />
          <span className="preview-tag">{databaseStatus === 'connected' ? (roomSession ? 'NEON CONNECTED' : 'READY TO PLAY') : databaseStatus === 'checking' ? 'CONNECTING…' : 'NEON SETUP NEEDED'}</span>
        </div>
        <button className="room-action" type="button" onClick={openRoomDialog}>{roomSession ? 'ROOM INFO' : 'CREATE / JOIN'}</button>
        <button className={`icon-button ${muted ? 'is-muted' : ''}`} type="button" onClick={() => setMuted(value => !value)} aria-label="Toggle sound" aria-pressed={muted} title="Toggle sound">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4h4l5 4V6l-5 4H4Z" /><path d="M16 9a5 5 0 0 1 0 6M18.5 6.5a9 9 0 0 1 0 11" /></svg>
        </button>
      </header>

      <section className="opponents" aria-label="Room players">
        {game ? opponents.map((player, index) => {
          const online = presence.includes(player.id);
          return (
            <article className={`opponent-card ${player.id === game.currentPlayerId ? 'opponent-active' : ''}`} key={player.id}>
              <div className={`avatar ${['avatar-plum', 'avatar-blue', 'avatar-gold'][index % 3]}`}>{player.displayName.slice(0, 1).toUpperCase()}</div>
              <div className="opponent-info"><strong>{player.displayName}</strong><span><i className={`status-dot ${online ? '' : 'status-muted'}`} /> {player.id === game.currentPlayerId ? 'THEIR TURN' : online ? 'IN GAME' : 'RECONNECTING'}</span></div>
              <div className="opponent-stat"><b>{player.handCount}</b><span>CARDS</span></div>
              <div className="opponent-stat"><b>${player.bank.reduce((sum, card) => sum + card.value, 0)}M</b><span>BANK</span></div>
              <div className="opponent-sets">
                {Object.entries(player.properties).filter(([group, cards]) => cards.length >= PROPERTY_GROUP_META[group as PropertyGroup].complete).map(([group]) =>
                  <span className={`set-pip ${group}`} key={group} title={`${PROPERTY_GROUP_META[group as PropertyGroup].name} complete`} />,
                )}
                <small>{player.completeSets} sets</small>
              </div>
            </article>
          );
        }) : (
          <article className="opponent-card empty-opponent">
            <div className="avatar avatar-blue">+</div>
            <div className="opponent-info"><strong>{roomSession ? 'Waiting for players' : 'No room joined'}</strong><span><i className="status-dot status-muted" /> {roomSession ? `${room?.players.length ?? 1}/5 SEATS` : 'CREATE A ROOM'}</span></div>
            {!roomSession && <button className="quick-action" type="button" onClick={openRoomDialog}>Create or join</button>}
          </article>
        )}
      </section>

      <section className="opponent-table" aria-label="Opponent play area">
        <div className="opponent-table-label"><span>OPPONENT TABLE</span><span className="privacy-lock">⌑ &nbsp;HANDS PRIVATE</span></div>
        <div className="opponent-board">
          {opponents.length ? opponents.map(player => {
            const cards = Object.entries(player.properties).flatMap(([group, groupCards]) =>
              groupCards.map(card => ({ card, group: group as PropertyGroup })),
            );
            return <div className="opponent-property-stack" key={player.id}>
              {cards.map(({ card, group }) => <span className={`property-mini mini-${group}`} key={card.id} title={card.title} />)}
              <span className="opponent-property-caption">{player.displayName.toUpperCase()}’S PROPERTIES · {player.completeSets} SETS</span>
            </div>;
          }) : <div className="opponent-note"><span className="tiny-spark">✦</span> &nbsp; Create or join a room to play together</div>}
          {room?.history.length ? <div className="opponent-note"><span className="tiny-spark">✦</span> &nbsp; {room.history.at(-1)?.actorName ?? 'A player'} updated the table</div> : null}
        </div>
      </section>

      <section className="player-table" aria-label="Your play area">
        <div className="player-table-header">
          <div className="your-name"><div className="avatar avatar-you">{roomSession?.displayName.slice(0, 1).toUpperCase() ?? 'Y'}</div><span><strong>Your table</strong><small>{roomSession?.displayName ?? 'Join a room to play'}</small></span></div>
          <div className="table-hint"><span className="hint-star">✦</span> Build 3 complete property sets to win</div>
          <div className="property-counter"><span>{me?.completeSets ?? 0}</span><small>/ 3 SETS</small></div>
        </div>

        <div className="play-surface">
          <section className="bank-zone" aria-label="Your bank">
            <div className="zone-heading"><span>BANK</span><span className="zone-count">{me?.bank.length ?? 0}</span></div>
            <div className="bank-total">${me?.bank.reduce((sum, card) => sum + card.value, 0) ?? 0}M</div>
            <div className="bank-stack" aria-live="polite">
              {me?.bank.map((card, index) => <div className={`bank-card ${index === me.bank.length - 1 ? 'card-arrive' : ''}`} title={card.title} key={card.id}><span>${card.value}</span><small>MILLION</small></div>)}
            </div>
            <span className="zone-footnote">Money stays safe here</span>
          </section>

          <section className="properties-zone" aria-label="Your properties">
            <div className="zone-heading"><span>PROPERTY COLLECTIONS</span><span className="zone-count">{me ? Object.values(me.properties).flat().length : 0}</span></div>
            <div className="property-groups">
              {propertyGroups.map(([group, cards]) => {
                const meta = PROPERTY_GROUP_META[group];
                const complete = cards.length >= meta.complete;
                return (
                  <div className={`property-group ${complete ? 'complete' : ''}`} style={{ '--group-color': meta.color } as CSSProperties} aria-label={`${meta.name} set, ${cards.length} of ${meta.complete}`} key={group}>
                    <div className="group-cards">{cards.map(card => <div className={`property-card-mini ${groupClass(group)}`} title={card.title} key={card.id}><span>{card.title}</span></div>)}</div>
                    {complete && <span className="complete-badge">COMPLETE SET</span>}
                    <span className="group-name">{meta.name} · {cards.length}/{meta.complete}</span>
                  </div>
                );
              })}
            </div>
            {me && propertyGroups.length === 0 && <div className="empty-properties">Your properties will land here</div>}
          </section>

          <section className="piles-zone" aria-label="Draw and discard piles">
            <button className="pile-button draw-pile" type="button" onClick={() => void performAction({ type: 'draw' })} aria-label="Draw cards" disabled={!canDraw}>
              <span className="pile-stack"><i /><i /><i /><b className="card-back-mark">M</b></span>
              <span className="pile-label">DRAW PILE</span>
              <span className="pile-count">{game?.deckCount ?? '—'}</span>
            </button>
            <div className="discard-pile" aria-label="Discard pile">
              <div className="discard-card">{game?.discardPile.length ? <GameCard card={game.discardPile[game.discardPile.length - 1]} /> : <span className="discard-empty">DISCARD<br />PILE</span>}</div>
              <span className="pile-label">DISCARD</span>
            </div>
          </section>

          <aside className="turn-panel" aria-label="Turn controls">
            <div className="turn-status"><span className="turn-pulse" /><span>{isMyTurn ? 'YOUR TURN' : game ? `${activePlayerName.toUpperCase()}’S TURN` : 'ROOM NOT STARTED'}</span></div>
            <div className="turn-played"><span>Cards played</span><b>{game?.cardsPlayedThisTurn ?? 0} <small>/ 3</small></b></div>
            {isPendingResponse && <div className="pending-response">
              <strong>Respond to {game?.players.find(player => player.id === game.pendingAction?.actorId)?.displayName}</strong>
              <button type="button" onClick={() => void performAction({ type: 'respond', choice: 'accept' })} disabled={busy}>Accept</button>
              {pendingSayNo && <button type="button" onClick={() => void performAction({ type: 'respond', choice: 'say_no', cardId: pendingSayNo.id })} disabled={busy}>Just Say No</button>}
            </div>}
            <button className="end-turn-button" type="button" disabled={!roomSession || databaseStatus !== 'connected' || !isMyTurn || !game?.drewThisTurn || Boolean(game.pendingAction) || busy} onClick={() => {
              setDiscardIds([]);
              setTurnDialogOpen(true);
            }}>END TURN <span aria-hidden="true">→</span></button>
            <span className="turn-caption">{socketConnected ? (game?.drewThisTurn ? 'Play up to 3 cards this turn' : 'Draw before playing') : databaseStatus === 'connected' ? 'Realtime reconnecting · API fallback ready' : 'Connect a Neon database to play'}</span>
          </aside>
        </div>

        <section className="hand-area" aria-label="Your hand">
          <div className="hand-topline"><span>YOUR HAND <b>{myHand.length}</b></span><span className="hand-instruction">{game ? (canPlay ? 'Select a card to play' : 'Waiting for your turn') : 'Your hand appears when a game starts'}</span></div>
          <div className="hand-rail"><div className="hand">
            {myHand.map((card, index) => {
              const offset = index - (myHand.length - 1) / 2;
              const angle = Math.max(-13, Math.min(13, offset * 2.7));
              const selected = card.id === selectedId;
              const hasAction = card.type === 'money' || card.type === 'property' || card.type === 'wild' || isActionCard(card);
              return (
                <div className={`hand-card-wrap ${selected ? 'selected' : ''}`} style={{ zIndex: selected ? 40 : index + 1 }} key={card.id}>
                  <GameCard card={card} selected={selected} style={{ transform: `rotate(${angle}deg)` }} onSelect={() => setSelectedId(current => current === card.id ? null : card.id)} />
                  <div className="card-actions">
                    {card.action === 'just-say-no' && <button className="quick-action" type="button" disabled={!isPendingResponse || busy} onClick={() => isPendingResponse && void performAction({ type: 'respond', choice: 'say_no', cardId: card.id })}>Cancel action</button>}
                    {hasAction && !['house', 'hotel'].includes(card.type) && <button className="quick-action" type="button" disabled={!canPlay} onClick={() => canPlay && void performAction({ type: 'play_to_bank', cardId: card.id })}>Play to bank</button>}
                    {hasAction && card.action !== 'just-say-no' && <button className="quick-action" type="button" disabled={!canPlay} onClick={() => canPlay && openCard(card)}>
                      {card.type === 'property' ? 'Add property' : card.type === 'wild' ? 'Choose property' : 'Play action'}
                    </button>}
                    <button className="quick-action inspect" type="button" onClick={() => notify(`${card.title} · $${card.value}M · ${getRentText(card)}`)}>Inspect</button>
                  </div>
                </div>
              );
            })}
          </div></div>
          <div className="mobile-hand-hint" aria-hidden="true">← swipe your hand →</div>
        </section>
      </section>

      {toast && <div className="toast visible" role="status" aria-live="polite">{toast}</div>}
      {actionCard && <div className="dialog-backdrop" onMouseDown={event => event.target === event.currentTarget && setActionCard(null)}>
        <section className="end-dialog room-dialog action-dialog" role="dialog" aria-modal="true" aria-labelledby="action-dialog-title">
          <button className="dialog-close" type="button" onClick={() => setActionCard(null)} aria-label="Close dialog">×</button>
          <span className="dialog-kicker">PLAY CARD</span>
          <h2 id="action-dialog-title">{actionCard.title}</h2>
          <p>{actionCard.action?.replaceAll('-', ' ') ?? 'Choose how to play this card.'}</p>
          {actionCard.type === 'wild' || groupOptions.length > 0 ? <>
            <label className="action-label" htmlFor="action-group">{actionCard.type === 'wild' ? 'Choose a property color' : 'Property color'}</label>
            <select id="action-group" value={actionGroup} onChange={event => setActionGroup(event.target.value as PropertyGroup)}>
              <option value="">Select a color…</option>
              {groupOptions.map(group => <option value={group} key={group}>{PROPERTY_GROUP_META[group].name}</option>)}
            </select>
          </> : null}
          {needsTarget && <><label className="action-label" htmlFor="action-target">Choose a player</label>
            <select id="action-target" value={actionTarget} onChange={event => {
              setActionTarget(event.target.value);
              setTargetPropertyId('');
              if (actionName === 'deal-breaker') setActionGroup('');
            }}>
              <option value="">Select a player…</option>
              {targetCandidates.map(player => <option value={player.id} key={player.id}>{player.displayName}</option>)}
            </select>
          </>}
          {['sly-deal', 'forced-deal'].includes(actionName) && targetPlayer && <><label className="action-label" htmlFor="target-property">Opponent property</label>
            <select id="target-property" value={targetPropertyId} onChange={event => setTargetPropertyId(event.target.value)}>
              <option value="">Select a property…</option>
              {eligibleProperties(targetPlayer, actionName === 'deal-breaker').map(card => <option value={card.id} key={card.id}>{card.title}</option>)}
            </select>
          </>}
          {actionName === 'forced-deal' && me && <><label className="action-label" htmlFor="own-property">Your property to exchange</label>
            <select id="own-property" value={ownPropertyId} onChange={event => setOwnPropertyId(event.target.value)}>
              <option value="">Select a property…</option>
              {eligibleProperties(me, false).map(card => <option value={card.id} key={card.id}>{card.title}</option>)}
            </select>
          </>}
          {actionName === 'double-rent' && myHand.some(card => card.type === 'rent') && <><label className="action-label" htmlFor="double-rent-card">Rent card to double</label>
            <select id="double-rent-card" value={doubleRentCardId} onChange={event => setDoubleRentCardId(event.target.value)}>
              <option value="">Select a rent card…</option>
              {myHand.filter(card => card.type === 'rent').map(card => <option value={card.id} key={card.id}>{card.title}</option>)}
            </select>
          </>}
          {needsGroup && groupOptions.length === 0 && <p className="room-error">No valid property color is available for this card.</p>}
          {actionName === 'double-rent' && !myHand.some(card => card.type === 'rent') && <p className="room-error">You need a rent card to play this card.</p>}
          <button className="end-turn-button" type="button" disabled={busy || (needsTarget && !actionTarget) || (needsGroup && (!groupOptions.length || !actionGroup)) || (['sly-deal', 'forced-deal'].includes(actionName) && !targetPropertyId) || (actionName === 'forced-deal' && !ownPropertyId) || (actionName === 'double-rent' && !doubleRentCardId)} onClick={submitActionCard}>PLAY CARD <span aria-hidden="true">→</span></button>
        </section>
      </div>}
      {turnDialogOpen && <div className="dialog-backdrop" onMouseDown={event => event.target === event.currentTarget && setTurnDialogOpen(false)}>
        <section className="end-dialog room-dialog action-dialog" role="dialog" aria-modal="true" aria-labelledby="turn-dialog-title">
          <span className="dialog-kicker">END TURN</span>
          <h2 id="turn-dialog-title">Finish your turn.</h2>
          <p>{neededDiscards ? `Choose ${neededDiscards} card${neededDiscards === 1 ? '' : 's'} to discard. You must end with no more than 7 cards.` : 'End your turn and pass play to the next seat.'}</p>
          {neededDiscards > 0 && <div className="discard-options">
            {myHand.map(card => <label key={card.id}><input type="checkbox" checked={discardIds.includes(card.id)} onChange={() => toggleDiscard(card.id)} /><span>{card.title}</span></label>)}
          </div>}
          <button className="end-turn-button" type="button" disabled={busy || discardIds.length !== neededDiscards} onClick={() => {
            void performAction({ type: 'end_turn', discardCardIds: discardIds });
          }}>CONFIRM END TURN <span aria-hidden="true">→</span></button>
        </section>
      </div>}
      {game?.status === 'finished' && <div className="dialog-backdrop">
        <section className="end-dialog" role="dialog" aria-modal="true" aria-labelledby="winner-title">
          <span className="dialog-kicker">GAME COMPLETE</span>
          <h2 id="winner-title">{game.players.find(player => player.id === game.winnerId)?.displayName ?? 'A player'} wins.</h2>
          <p>Three complete property sets have been collected.</p>
          <button className="end-turn-button" type="button" onClick={() => {
            socketRef.current?.disconnect();
            socketRef.current = null;
            setGame(null);
            setPrivateState(null);
            setRoomDialogOpen(true);
          }}>BACK TO ROOM <span aria-hidden="true">→</span></button>
        </section>
      </div>}
      <RoomDialog
        open={roomDialogOpen}
        busy={busy}
        error={roomError || (databaseStatus === 'offline' ? 'Database unavailable. Configure DATABASE_URL and run the migration.' : '')}
        session={roomSession}
        room={room}
        onClose={() => setRoomDialogOpen(false)}
        onLeave={() => {
          socketRef.current?.disconnect();
          socketRef.current = null;
          sessionStorage.removeItem(sessionStorageKey);
          sessionRef.current = null;
          setRoomSession(null);
          setRoom(null);
          setGame(null);
          setPrivateState(null);
          setRoomDialogOpen(false);
          setSocketConnected(false);
          notify('Left the room on this tab.');
        }}
        onCreate={handleCreateRoom}
        onJoin={handleJoinRoom}
        onStart={handleStartRoom}
      />
    </main>
  );
}
