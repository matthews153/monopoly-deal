import { randomInt, randomUUID } from 'node:crypto';

const GROUPS = {
  blue: { complete: 2, rent: [0, 3, 8], value: 4 },
  green: { complete: 3, rent: [0, 2, 4, 7], value: 4 },
  orange: { complete: 3, rent: [0, 1, 3, 5], value: 2 },
  pink: { complete: 3, rent: [0, 1, 2, 4], value: 2 },
  red: { complete: 3, rent: [0, 2, 3, 6], value: 3 },
  yellow: { complete: 3, rent: [0, 2, 4, 6], value: 3 },
  lightBlue: { complete: 3, rent: [0, 1, 2, 3], value: 1 },
  brown: { complete: 2, rent: [0, 1, 2], value: 1 },
  rail: { complete: 4, rent: [0, 1, 2, 3, 4], value: 2 },
  utility: { complete: 2, rent: [0, 1, 2], value: 2 },
};

const GROUP_NAMES = Object.keys(GROUPS);
const BUILDABLE_GROUPS = GROUP_NAMES.filter((group) => !['rail', 'utility'].includes(group));
const MAX_PLAYS_PER_TURN = 3;
const MAX_HAND_SIZE = 7;
const WINNING_SETS = 3;
const KNOWN_ACTIONS = new Set([
  'rent',
  'debt-collector',
  'sly-deal',
  'deal-breaker',
  'forced-deal',
  'pass-go',
  'just-say-no',
  'birthday',
  'double-rent',
  'house',
  'hotel',
]);
const PAYMENT_ACTIONS = new Set(['rent', 'debt-collector', 'birthday']);

const cardCopies = (count, definition) =>
  Array.from({ length: count }, () => ({ ...definition }));

const cards = [
  ...cardCopies(6, { type: 'money', title: 'One Million', value: 1 }),
  ...cardCopies(5, { type: 'money', title: 'Two Million', value: 2 }),
  ...cardCopies(3, { type: 'money', title: 'Three Million', value: 3 }),
  ...cardCopies(3, { type: 'money', title: 'Four Million', value: 4 }),
  ...cardCopies(2, { type: 'money', title: 'Five Million', value: 5 }),
  ...cardCopies(1, { type: 'money', title: 'Ten Million', value: 10 }),
  ...Object.entries(GROUPS).flatMap(([group, definition]) => cardCopies(
    definition.complete,
    {
      type: 'property',
      group,
      title: `${group === 'blue' ? 'Dark Blue' : group === 'lightBlue' ? 'Light Blue' : group[0].toUpperCase() + group.slice(1)} Property`,
      value: definition.value,
    },
  )),
  ...cardCopies(1, { type: 'wild', title: 'Brown / Light Blue Wild', value: 1, groups: ['brown', 'lightBlue'] }),
  ...cardCopies(2, { type: 'wild', title: 'Pink / Orange Wild', value: 2, groups: ['pink', 'orange'] }),
  ...cardCopies(2, { type: 'wild', title: 'Red / Yellow Wild', value: 3, groups: ['red', 'yellow'] }),
  ...cardCopies(1, { type: 'wild', title: 'Green / Blue Wild', value: 4, groups: ['green', 'blue'] }),
  ...cardCopies(1, { type: 'wild', title: 'Rail / Green Wild', value: 4, groups: ['rail', 'green'] }),
  ...cardCopies(1, { type: 'wild', title: 'Rail / Light Blue Wild', value: 4, groups: ['rail', 'lightBlue'] }),
  ...cardCopies(1, { type: 'wild', title: 'Rail / Utility Wild', value: 2, groups: ['rail', 'utility'] }),
  ...cardCopies(2, { type: 'wild', title: 'All-Color Wild', value: 0, groups: GROUP_NAMES }),
  ...cardCopies(2, { type: 'rent', action: 'rent', rentScope: 'all', title: 'Brown / Light Blue Rent', value: 1, groups: ['brown', 'lightBlue'] }),
  ...cardCopies(2, { type: 'rent', action: 'rent', rentScope: 'all', title: 'Pink / Orange Rent', value: 1, groups: ['pink', 'orange'] }),
  ...cardCopies(2, { type: 'rent', action: 'rent', rentScope: 'all', title: 'Red / Yellow Rent', value: 1, groups: ['red', 'yellow'] }),
  ...cardCopies(2, { type: 'rent', action: 'rent', rentScope: 'all', title: 'Green / Blue Rent', value: 1, groups: ['green', 'blue'] }),
  ...cardCopies(2, { type: 'rent', action: 'rent', rentScope: 'all', title: 'Rail / Utility Rent', value: 1, groups: ['rail', 'utility'] }),
  ...cardCopies(3, { type: 'rent', action: 'rent', rentScope: 'single', title: 'Any-Color Rent', value: 3, groups: GROUP_NAMES }),
  ...cardCopies(2, { type: 'action', action: 'deal-breaker', title: 'Deal Breaker', value: 5 }),
  ...cardCopies(3, { type: 'action', action: 'just-say-no', title: 'Just Say No', value: 4 }),
  ...cardCopies(3, { type: 'action', action: 'sly-deal', title: 'Sly Deal', value: 3 }),
  ...cardCopies(3, { type: 'action', action: 'forced-deal', title: 'Forced Deal', value: 3 }),
  ...cardCopies(3, { type: 'action', action: 'debt-collector', title: 'Debt Collector', value: 3 }),
  ...cardCopies(3, { type: 'action', action: 'birthday', title: 'Birthday', value: 2 }),
  ...cardCopies(10, { type: 'action', action: 'pass-go', title: 'Pass Go', value: 1 }),
  ...cardCopies(3, { type: 'action', action: 'house', title: 'House', value: 3 }),
  ...cardCopies(2, { type: 'action', action: 'hotel', title: 'Hotel', value: 4 }),
  ...cardCopies(2, { type: 'action', action: 'double-rent', title: 'Double Rent', value: 1 }),
];

export class GameRuleError extends Error {
  constructor(message, code = 'INVALID_ACTION') {
    super(message);
    this.name = 'GameRuleError';
    this.code = code;
  }
}

const ruleError = (message, code) => {
  throw new GameRuleError(message, code);
};

const shuffle = (deck) => {
  for (let i = deck.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
};

const shuffledDeck = () => shuffle(cards.map((card) => ({
  ...card,
  id: randomUUID(),
  ...(card.groups ? { groups: [...card.groups] } : {}),
})));

const playerFor = (state, playerId) => state.players.find((player) => player.id === playerId);
const propertyGroup = (card) => card.group;
const groupProperties = (player, group) =>
  player.properties.filter((card) => propertyGroup(card) === group);
const countSets = (player) => GROUP_NAMES.filter((group) =>
  groupProperties(player, group).length >= GROUPS[group].complete,
).length;
const isCompleteSet = (player, group) =>
  Boolean(GROUPS[group]) && groupProperties(player, group).length >= GROUPS[group].complete;

const makePublicCard = (card) => ({
  id: card.id,
  type: card.type,
  title: card.title,
  value: card.value,
  ...(card.action ? { action: card.action } : {}),
  ...(card.group ? { group: card.group } : {}),
  ...(card.groups ? { groups: [...card.groups] } : {}),
  ...(card.rentScope ? { rentScope: card.rentScope } : {}),
  ...(card.group && GROUPS[card.group] ? {
    rentSchedule: [...GROUPS[card.group].rent].slice(1),
    setSize: GROUPS[card.group].complete,
  } : {}),
  ...(card.groups ? {
    rentSchedules: Object.fromEntries(card.groups.filter((group) => GROUPS[group]).map((group) => [
      group,
      [...GROUPS[group].rent].slice(1),
    ])),
  } : {}),
  ...(card.house ? { house: makePublicCard(card.house) } : {}),
  ...(card.hotel ? { hotel: makePublicCard(card.hotel) } : {}),
});

const requireObject = (value, message) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) ruleError(message);
};

const rejectUnknownKeys = (action, allowed) => {
  for (const key of Object.keys(action)) {
    if (!allowed.includes(key)) ruleError(`Unknown action field: ${key}.`);
  }
};

const validateActionFields = (action, allowed, required = []) => {
  rejectUnknownKeys(action, allowed);
  for (const key of required) {
    if (action[key] === undefined || action[key] === null) {
      ruleError(`${key} is required for this action.`);
    }
  }
};

const requiredString = (value, label) => {
  if (typeof value !== 'string' || value.length === 0) ruleError(`${label} is required.`);
  return value;
};

const assertNotFinished = (state) => {
  if (state.winnerId) ruleError('The game is already finished.', 'GAME_FINISHED');
};

const assertTurn = (state, playerId) => {
  if (state.pendingAction) {
    if (state.pendingAction.currentResponder !== playerId) {
      ruleError('Only the current action responder can act.', 'NOT_YOUR_TURN');
    }
    return;
  }
  if (state.players[state.currentPlayerIndex]?.id !== playerId) {
    ruleError('It is not your turn.', 'NOT_YOUR_TURN');
  }
};

const drawCards = (state, player, count) => {
  const drawn = [];
  while (drawn.length < count) {
    if (state.deck.length === 0 && state.discardPile.length > 0) {
      state.deck = shuffle(state.discardPile.splice(0));
    }
    if (state.deck.length === 0) break;
    const card = state.deck.pop();
    player.hand.push(card);
    drawn.push(card);
  }
  return drawn.length;
};

const findCardInHand = (player, cardId) => {
  const index = player.hand.findIndex((card) => card.id === cardId);
  if (index < 0) ruleError('That card is not in your hand.', 'CARD_NOT_IN_HAND');
  return player.hand[index];
};

const removeHandCard = (player, cardId) => {
  const index = player.hand.findIndex((card) => card.id === cardId);
  if (index < 0) ruleError('That card is not in your hand.', 'CARD_NOT_IN_HAND');
  return player.hand.splice(index, 1)[0];
};

const requirePlayAvailable = (state, count = 1) => {
  if (!state.drewThisTurn) ruleError('Draw before playing cards.', 'DRAW_REQUIRED');
  if (state.cardsPlayedThisTurn + count > MAX_PLAYS_PER_TURN) {
    ruleError('You have used all three plays this turn.', 'PLAY_LIMIT');
  }
};

const requireTarget = (state, actor, targetPlayerId) => {
  requiredString(targetPlayerId, 'targetPlayerId');
  const target = playerFor(state, targetPlayerId);
  if (!target || target.id === actor.id) ruleError('Choose another player in this game.');
  return target;
};

const setWinnerIfNeeded = (state, player) => {
  if (countSets(player) >= WINNING_SETS) state.winnerId = player.id;
};

const rentFor = (player, group) => {
  const properties = groupProperties(player, group);
  if (properties.length === 0) return 0;
  const rent = GROUPS[group].rent[Math.min(properties.length, GROUPS[group].rent.length - 1)];
  const house = properties.some((property) => property.house) ? 3 : 0;
  const hotel = properties.some((property) => property.hotel) ? 4 : 0;
  return rent + house + hotel;
};

const paymentValue = (card) =>
  card.value + (card.house?.value ?? 0) + (card.hotel?.value ?? 0);

const removePropertyById = (player, propertyId) => {
  const index = player.properties.findIndex((card) => card.id === propertyId);
  if (index < 0) return null;
  return player.properties.splice(index, 1)[0];
};

const collectPayment = (actor, target, amount, paymentCardIds) => {
  if (!Array.isArray(paymentCardIds) || paymentCardIds.some((id) => typeof id !== 'string')) {
    ruleError('Select the payment cards from your bank and properties.', 'PAYMENT_REQUIRED');
  }
  if (new Set(paymentCardIds).size !== paymentCardIds.length) {
    ruleError('A payment card can only be selected once.');
  }
  const available = [...target.bank, ...target.properties];
  const selected = paymentCardIds.map((id) => {
    const card = available.find((candidate) => candidate.id === id);
    if (!card) ruleError('Payment cards must come from your bank or properties.');
    return card;
  });
  const selectedValue = selected.reduce((total, card) => total + paymentValue(card), 0);
  const availableValue = available.reduce((total, card) => total + paymentValue(card), 0);
  const hasAllCards = paymentCardIds.length === available.length &&
    available.every((card) => paymentCardIds.includes(card.id));
  if (availableValue < amount) {
    if (!hasAllCards) ruleError('Select all cards on your table when you cannot cover the full amount.');
  } else if (selectedValue < amount) {
    ruleError('Selected cards do not cover the amount due.', 'PAYMENT_INSUFFICIENT');
  }

  let paid = 0;
  for (const id of paymentCardIds) {
    const bankIndex = target.bank.findIndex((card) => card.id === id);
    if (bankIndex >= 0) {
      const [card] = target.bank.splice(bankIndex, 1);
      actor.bank.push(card);
      paid += paymentValue(card);
      continue;
    }
    const property = removePropertyById(target, id);
    if (property) {
      actor.properties.push(property);
      paid += paymentValue(property);
    }
  }
  return paid;
};

const pendingFor = (state, action, actor, targets, actionCards) => {
  state.pendingAction = {
    action: { ...action },
    actorId: actor.id,
    targetIds: targets.map((target) => target.id),
    currentTargetIndex: 0,
    currentResponder: targets[0].id,
    cancelled: false,
    counteredBy: [],
    cancelledTargets: [],
    cards: structuredClone(actionCards),
  };
};

const resolveTargetEffect = (state, pending, target, paymentCardIds) => {
  const actor = playerFor(state, pending.actorId);
  const { action } = pending;
  if (['rent', 'debt-collector', 'birthday'].includes(action.type)) {
    const paid = collectPayment(actor, target, action.amount, paymentCardIds);
    return { action: action.type, amount: action.amount, paid };
  }
  if (action.type === 'sly-deal') {
    const property = target.properties.find((card) => card.id === action.targetCardId);
    if (!property || isCompleteSet(target, propertyGroup(property))) {
      ruleError('That property can no longer be taken.');
    }
    actor.properties.push(removePropertyById(target, property.id));
    return { action: action.type };
  }
  if (action.type === 'deal-breaker') {
    if (!isCompleteSet(target, action.group)) ruleError('The selected set is no longer complete.');
    const stolen = target.properties.filter((card) => propertyGroup(card) === action.group);
    target.properties = target.properties.filter((card) => propertyGroup(card) !== action.group);
    actor.properties.push(...stolen);
    return { action: action.type, group: action.group };
  }
  if (action.type === 'forced-deal') {
    const ownProperty = actor.properties.find((card) => card.id === action.ownCardId);
    const targetProperty = target.properties.find((card) => card.id === action.targetCardId);
    if (!ownProperty || !targetProperty ||
        isCompleteSet(actor, propertyGroup(ownProperty)) ||
        isCompleteSet(target, propertyGroup(targetProperty))) {
      ruleError('Choose properties that are not part of completed sets.');
    }
    const ownIndex = actor.properties.findIndex((card) => card.id === ownProperty.id);
    const targetIndex = target.properties.findIndex((card) => card.id === targetProperty.id);
    actor.properties[ownIndex] = targetProperty;
    target.properties[targetIndex] = ownProperty;
    return { action: action.type };
  }
  ruleError('That pending action is not supported.');
};

const finishPending = (state) => {
  const pending = state.pendingAction;
  state.discardPile.push(...pending.cards);
  state.pendingAction = null;
  for (const player of state.players) setWinnerIfNeeded(state, player);
};

const acceptPending = (state, paymentCardIds) => {
  const pending = state.pendingAction;
  const targetId = pending.targetIds[pending.currentTargetIndex];
  const target = playerFor(state, targetId);
  const data = { playerId: pending.actorId, targetPlayerId: targetId };

  if (pending.cancelled) {
    if (paymentCardIds?.length) ruleError('A cancelled payment cannot include payment cards.');
    pending.cancelledTargets.push(targetId);
  } else {
    if (PAYMENT_ACTIONS.has(pending.action.type)) {
      if (!Array.isArray(paymentCardIds)) {
        ruleError('Choose payment cards before accepting this payment.', 'PAYMENT_REQUIRED');
      }
    } else if (paymentCardIds !== undefined) {
      ruleError('This action does not accept payment cards.');
    }
    Object.assign(data, resolveTargetEffect(state, pending, target, paymentCardIds));
  }

  pending.currentTargetIndex += 1;
  if (pending.currentTargetIndex < pending.targetIds.length) {
    pending.currentResponder = pending.targetIds[pending.currentTargetIndex];
    pending.cancelled = false;
    pending.counteredBy = [];
    data.remainingTargets = pending.targetIds.length - pending.currentTargetIndex;
    return { type: 'action_target_resolved', data };
  }

  const cancelledTargets = [...pending.cancelledTargets];
  const allTargetsCancelled = cancelledTargets.length === pending.targetIds.length;
  finishPending(state);
  return {
    type: allTargetsCancelled ? 'action_cancelled' : 'action_resolved',
    data: { ...data, ...(cancelledTargets.length ? { cancelledTargets } : {}) },
  };
};

const normalizeAction = (action) => {
  if (action.type === 'play_to_bank') {
    rejectUnknownKeys(action, ['type', 'cardId']);
    return { type: 'play_to_bank', cardId: action.cardId };
  }
  if (action.type === 'play_property') {
    rejectUnknownKeys(action, ['type', 'cardId', 'group']);
    return { type: 'play_property', cardId: action.cardId, group: action.group };
  }
  if (action.type === 'play_action') {
    rejectUnknownKeys(action, [
      'type',
      'cardId',
      'targetPlayerId',
      'targetCardId',
      'ownCardId',
      'targetGroup',
      'doubleRentCardId',
    ]);
    return {
      type: 'play_action',
      cardId: action.cardId,
      ...(action.targetPlayerId !== undefined ? { targetPlayerId: action.targetPlayerId } : {}),
      ...(action.targetCardId !== undefined ? { targetCardId: action.targetCardId } : {}),
      ...(action.ownCardId !== undefined ? { ownCardId: action.ownCardId } : {}),
      ...(action.targetGroup !== undefined ? { targetGroup: action.targetGroup } : {}),
      ...(action.doubleRentCardId !== undefined ? { doubleRentCardId: action.doubleRentCardId } : {}),
    };
  }
  if (action.type === 'respond') {
    rejectUnknownKeys(action, ['type', 'choice', 'cardId', 'paymentCardIds']);
    if (!['accept', 'say_no'].includes(action.choice)) {
      ruleError('Choose accept or say_no when responding.');
    }
    if (action.choice === 'accept' && action.cardId !== undefined) {
      ruleError('Accept does not take a cardId.');
    }
    if (action.choice === 'say_no') {
      requiredString(action.cardId, 'cardId');
      if (action.paymentCardIds !== undefined) ruleError('say_no does not take paymentCardIds.');
    }
    if (action.paymentCardIds !== undefined &&
        (!Array.isArray(action.paymentCardIds) || action.paymentCardIds.some((id) => typeof id !== 'string'))) {
      ruleError('paymentCardIds must be an array of card ids.');
    }
    return {
      type: 'respond',
      choice: action.choice,
      ...(action.cardId ? { cardId: action.cardId } : {}),
      ...(action.paymentCardIds !== undefined ? { paymentCardIds: action.paymentCardIds } : {}),
    };
  }
  if (action.type === 'end_turn') {
    rejectUnknownKeys(action, ['type', 'discardCardIds']);
    if (action.discardCardIds !== undefined &&
        (!Array.isArray(action.discardCardIds) || action.discardCardIds.some((id) => typeof id !== 'string'))) {
      ruleError('discardCardIds must be an array of card ids.');
    }
    return {
      type: 'end_turn',
      ...(action.discardCardIds !== undefined ? { discardCardIds: action.discardCardIds } : {}),
    };
  }
  if (action.type === 'draw') {
    rejectUnknownKeys(action, ['type']);
    return action;
  }
  if (action.type === 'move_property') {
    rejectUnknownKeys(action, ['type', 'cardId', 'group']);
    return { type: 'move_property', cardId: action.cardId, group: action.group };
  }
  ruleError('Unknown action type.');
};

export function createInitialGame(players) {
  if (!Array.isArray(players) || players.length < 2 || players.length > 5) {
    ruleError('A game needs between two and five players.', 'INVALID_PLAYERS');
  }
  const ids = new Set();
  const statePlayers = players.map((player) => {
    requireObject(player, 'Each player must be an object.');
    if (typeof player.id !== 'string' || !player.id || ids.has(player.id)) {
      ruleError('Player ids must be unique non-empty strings.', 'INVALID_PLAYERS');
    }
    if (typeof player.displayName !== 'string' || !player.displayName.trim()) {
      ruleError('Each player needs a display name.', 'INVALID_PLAYERS');
    }
    ids.add(player.id);
    return {
      id: player.id,
      displayName: player.displayName.trim(),
      hand: [],
      bank: [],
      properties: [],
    };
  });
  const deck = shuffledDeck();
  for (let i = 0; i < 5; i++) {
    for (const player of statePlayers) player.hand.push(deck.pop());
  }
  return {
    version: 1,
    players: statePlayers,
    deck,
    discardPile: [],
    currentPlayerIndex: 0,
    turnNumber: 1,
    cardsPlayedThisTurn: 0,
    drewThisTurn: false,
    pendingAction: null,
    winnerId: null,
  };
}

export function applyGameAction(state, playerId, input) {
  requireObject(state, 'Game state is invalid.');
  requireObject(input, 'Action must be an object.');
  if (typeof playerId !== 'string' || !playerFor(state, playerId)) {
    ruleError('Player is not part of this game.', 'UNKNOWN_PLAYER');
  }
  assertNotFinished(state);
  const action = normalizeAction(input);
  assertTurn(state, playerId);
  const next = structuredClone(state);
  const player = playerFor(next, playerId);
  let event;

  if (action.type === 'draw') {
    if (next.pendingAction) ruleError('Resolve the pending action first.');
    if (next.drewThisTurn) ruleError('You have already drawn this turn.');
    const count = drawCards(next, player, player.hand.length === 0 ? 5 : 2);
    next.drewThisTurn = true;
    event = { type: 'cards_drawn', data: { playerId, count } };
  } else if (action.type === 'play_to_bank') {
    if (next.pendingAction) ruleError('Resolve the pending action first.');
    requirePlayAvailable(next);
    const card = findCardInHand(player, requiredString(action.cardId, 'cardId'));
    if (card.type === 'property' || card.type === 'wild') {
      ruleError('Property cards cannot be banked.');
    }
    player.bank.push(removeHandCard(player, card.id));
    next.cardsPlayedThisTurn += 1;
    event = { type: 'card_played', data: { playerId, cardTitle: card.title, destination: 'bank' } };
  } else if (action.type === 'play_property') {
    if (next.pendingAction) ruleError('Resolve the pending action first.');
    requirePlayAvailable(next);
    const card = findCardInHand(player, requiredString(action.cardId, 'cardId'));
    if (card.type !== 'property' && card.type !== 'wild') {
      ruleError('Only property cards can be played to a property set.');
    }
    const group = requiredString(action.group, 'group');
    if (!GROUPS[group] || !(card.groups ?? [card.group]).includes(group)) {
      ruleError('Choose a color shown on that card.');
    }
    const property = removeHandCard(player, card.id);
    property.group = group;
    player.properties.push(property);
    next.cardsPlayedThisTurn += 1;
    setWinnerIfNeeded(next, player);
    event = { type: 'card_played', data: { playerId, cardTitle: card.title, destination: 'property', group } };
  } else if (action.type === 'move_property') {
    if (next.pendingAction) ruleError('Resolve the pending action first.');
    const cardId = requiredString(action.cardId, 'cardId');
    const group = requiredString(action.group, 'group');
    const property = player.properties.find((card) => card.id === cardId);
    if (!property || property.type !== 'wild') {
      ruleError('Only a wild property already in your sets can move.');
    }
    if (!property.groups?.includes(group)) ruleError('Choose a color shown on that wild property.');
    property.group = group;
    setWinnerIfNeeded(next, player);
    event = { type: 'property_moved', data: { playerId, cardTitle: property.title, group } };
  } else if (action.type === 'play_action') {
    if (next.pendingAction) ruleError('Resolve the pending action first.');
    const card = findCardInHand(player, requiredString(action.cardId, 'cardId'));
    if (!KNOWN_ACTIONS.has(card.action) || card.action === 'just-say-no' || card.action === 'double-rent') {
      ruleError('That card cannot be played by itself as an action.');
    }
    if (card.action === 'rent') {
      if (action.doubleRentCardId) requirePlayAvailable(next, 2);
      else requirePlayAvailable(next);
    } else {
      if (action.doubleRentCardId) ruleError('Double Rent must be paired with a Rent card.');
      requirePlayAvailable(next);
    }

    let actionCards = [card];
    let pending;
    if (card.action === 'pass-go') {
      validateActionFields(action, ['type', 'cardId']);
      removeHandCard(player, card.id);
      const count = drawCards(next, player, 2);
      next.discardPile.push(card);
      next.cardsPlayedThisTurn += 1;
      event = {
        type: 'card_played',
        data: { playerId, cardTitle: card.title, destination: 'discard', drawn: count },
      };
    } else if (card.action === 'house' || card.action === 'hotel') {
      validateActionFields(action, ['type', 'cardId', 'targetGroup'], ['targetGroup']);
      const group = requiredString(action.targetGroup, 'targetGroup');
      if (!BUILDABLE_GROUPS.includes(group) || !isCompleteSet(player, group)) {
        ruleError('Buildings require your own complete color set.');
      }
      const set = groupProperties(player, group);
      if (card.action === 'house' && set.some((property) => property.house)) {
        ruleError('A set can have only one House.');
      }
      if (card.action === 'hotel' &&
          (!set.some((property) => property.house) || set.some((property) => property.hotel))) {
        ruleError('A Hotel needs a House and a set can have only one Hotel.');
      }
      removeHandCard(player, card.id);
      const attachTo = set[0];
      attachTo[card.action] = card;
      next.cardsPlayedThisTurn += 1;
      event = {
        type: 'card_played',
        data: { playerId, cardTitle: card.title, destination: 'property', group },
      };
    } else {
      if (card.action === 'rent') {
        validateActionFields(
          action,
          ['type', 'cardId', 'targetGroup', 'targetPlayerId', 'doubleRentCardId'],
          ['targetGroup'],
        );
        const group = requiredString(action.targetGroup, 'targetGroup');
        if (!(card.groups ?? GROUP_NAMES).includes(group) || !GROUPS[group]) {
          ruleError('Choose a color shown on that Rent card.');
        }
        if (groupProperties(player, group).length === 0) {
          ruleError('You need a property of that color to charge rent.');
        }
        if (action.doubleRentCardId) {
          const doubleCard = findCardInHand(player, requiredString(action.doubleRentCardId, 'doubleRentCardId'));
          if (doubleCard.action !== 'double-rent' || doubleCard.id === card.id) {
            ruleError('Choose a Double Rent card from your hand.');
          }
          actionCards.push(doubleCard);
        }
        if (action.doubleRentCardId !== undefined) requiredString(action.doubleRentCardId, 'doubleRentCardId');
        const rentScope = card.rentScope ?? (card.groups?.length > 2 ? 'single' : 'all');
        let targets;
        if (rentScope === 'single') {
          targets = [requireTarget(next, player, action.targetPlayerId)];
        } else {
          if (action.targetPlayerId !== undefined) {
            ruleError('This Rent card affects all opponents; omit targetPlayerId.');
          }
          targets = next.players.filter((target) => target.id !== player.id);
        }
        const amount = rentFor(player, group) * (actionCards.length > 1 ? 2 : 1);
        pending = { type: 'rent', group, amount, targets };
      } else if (card.action === 'debt-collector') {
        validateActionFields(action, ['type', 'cardId', 'targetPlayerId'], ['targetPlayerId']);
        pending = { type: card.action, amount: 5 };
        pending.targets = [requireTarget(next, player, action.targetPlayerId)];
      } else if (card.action === 'birthday') {
        validateActionFields(action, ['type', 'cardId']);
        pending = { type: card.action, amount: 2 };
        pending.targets = next.players.filter((target) => target.id !== player.id);
      } else if (card.action === 'sly-deal') {
        validateActionFields(
          action,
          ['type', 'cardId', 'targetPlayerId', 'targetCardId'],
          ['targetPlayerId', 'targetCardId'],
        );
        const target = requireTarget(next, player, action.targetPlayerId);
        const targetCardId = requiredString(action.targetCardId, 'targetCardId');
        const targetProperty = target.properties.find((property) => property.id === targetCardId);
        if (!targetProperty || isCompleteSet(target, propertyGroup(targetProperty))) {
          ruleError('Choose a property outside a complete set owned by that player.');
        }
        pending = { type: card.action, targetCardId, targets: [target] };
      } else if (card.action === 'deal-breaker') {
        validateActionFields(
          action,
          ['type', 'cardId', 'targetPlayerId', 'targetGroup'],
          ['targetPlayerId', 'targetGroup'],
        );
        const target = requireTarget(next, player, action.targetPlayerId);
        const group = requiredString(action.targetGroup, 'targetGroup');
        if (!isCompleteSet(target, group)) ruleError('Choose a complete set owned by that player.');
        pending = { type: card.action, group, targets: [target] };
      } else if (card.action === 'forced-deal') {
        validateActionFields(
          action,
          ['type', 'cardId', 'targetPlayerId', 'targetCardId', 'ownCardId'],
          ['targetPlayerId', 'ownCardId', 'targetCardId'],
        );
        const target = requireTarget(next, player, action.targetPlayerId);
        const ownCardId = requiredString(action.ownCardId, 'ownCardId');
        const targetCardId = requiredString(action.targetCardId, 'targetCardId');
        const ownProperty = player.properties.find((property) => property.id === ownCardId);
        const targetProperty = target.properties.find((property) => property.id === targetCardId);
        if (!ownProperty || !targetProperty ||
            isCompleteSet(player, propertyGroup(ownProperty)) ||
            isCompleteSet(target, propertyGroup(targetProperty))) {
          ruleError('Choose properties that are not part of completed sets.');
        }
        pending = { type: card.action, ownCardId, targetCardId, targets: [target] };
      } else {
        ruleError('That action card is not supported.');
      }

      for (const actionCard of actionCards) removeHandCard(player, actionCard.id);
      next.cardsPlayedThisTurn += actionCards.length;
      const targetIds = pending.targets.map((target) => target.id);
      delete pending.targets;
      pendingFor(next, pending, player, targetIds.map((id) => playerFor(next, id)), actionCards);
      event = {
        type: 'card_played',
        data: { playerId, cardTitle: card.title, destination: 'action' },
      };
    }
  } else if (action.type === 'respond') {
    if (!next.pendingAction) ruleError('There is no action to respond to.');
    if (action.choice === 'accept') {
      event = acceptPending(next, action.paymentCardIds);
    } else {
      const responseCard = findCardInHand(player, requiredString(action.cardId, 'cardId'));
      if (responseCard.action !== 'just-say-no') ruleError('Only Just Say No can counter an action.');
      removeHandCard(player, responseCard.id);
      next.discardPile.push(responseCard);
      const pending = next.pendingAction;
      pending.cancelled = !pending.cancelled;
      pending.counteredBy.push(playerId);
      const targetId = pending.targetIds[pending.currentTargetIndex];
      pending.currentResponder = playerId === pending.actorId ? targetId : pending.actorId;
      event = {
        type: 'action_countered',
        data: {
          playerId,
          targetPlayerId: targetId,
          cancelled: pending.cancelled,
          cardTitle: responseCard.title,
        },
      };
    }
  } else if (action.type === 'end_turn') {
    if (next.pendingAction) ruleError('Resolve the pending action before ending your turn.');
    if (!next.drewThisTurn) ruleError('Draw before ending your turn.', 'DRAW_REQUIRED');
    const discardCardIds = action.discardCardIds ?? [];
    if (!Array.isArray(discardCardIds) || discardCardIds.some((id) => typeof id !== 'string')) {
      ruleError('discardCardIds must be an array of card ids.');
    }
    if (new Set(discardCardIds).size !== discardCardIds.length) ruleError('A card can only be discarded once.');
    const needed = Math.max(0, player.hand.length - MAX_HAND_SIZE);
    if (discardCardIds.length !== needed) {
      ruleError(`Discard exactly ${needed} card${needed === 1 ? '' : 's'} to end your turn.`);
    }
    for (const cardId of discardCardIds) next.discardPile.push(removeHandCard(player, cardId));
    const nextIndex = (next.currentPlayerIndex + 1) % next.players.length;
    const nextPlayerId = next.players[nextIndex].id;
    next.currentPlayerIndex = nextIndex;
    next.turnNumber += 1;
    next.cardsPlayedThisTurn = 0;
    next.drewThisTurn = false;
    event = { type: 'turn_ended', data: { playerId, nextPlayerId, discarded: discardCardIds.length } };
  }

  return { state: next, event };
}

export function getPublicGameState(state) {
  const currentPlayerId = state.players[state.currentPlayerIndex]?.id ?? null;
  const players = state.players.map((player) => ({
    id: player.id,
    displayName: player.displayName,
    handCount: player.hand.length,
    bank: player.bank.map(makePublicCard),
    properties: Object.fromEntries(GROUP_NAMES.map((group) => [
      group,
      groupProperties(player, group).map((card) => ({ ...makePublicCard(card), group })),
    ])),
    completeSets: countSets(player),
  }));
  const pendingAction = state.pendingAction ? {
    actorId: state.pendingAction.actorId,
    targetIds: [...state.pendingAction.targetIds],
    currentResponder: state.pendingAction.currentResponder,
    type: state.pendingAction.action.type,
    ...(state.pendingAction.action.group ? { group: state.pendingAction.action.group } : {}),
    ...(state.pendingAction.action.amount ? { amount: state.pendingAction.action.amount } : {}),
    ...(state.pendingAction.cancelled ? { cancelled: true } : {}),
    ...(PAYMENT_ACTIONS.has(state.pendingAction.action.type) ? (() => {
      const target = playerFor(
        state,
        state.pendingAction.targetIds[state.pendingAction.currentTargetIndex],
      );
      return {
        paymentDue: state.pendingAction.action.amount,
        paymentOptions: [
          ...target.bank.map((card) => ({
            ...makePublicCard(card),
            location: 'bank',
            paymentValue: paymentValue(card),
          })),
          ...target.properties.map((card) => ({
            ...makePublicCard(card),
            group: card.group,
            location: 'property',
            paymentValue: paymentValue(card),
          })),
        ],
      };
    })() : {}),
  } : null;
  return {
    status: state.winnerId ? 'finished' : 'playing',
    turnNumber: state.turnNumber,
    currentPlayerId,
    cardsPlayedThisTurn: state.cardsPlayedThisTurn,
    drewThisTurn: state.drewThisTurn,
    deckCount: state.deck.length,
    discardPile: state.discardPile.map(makePublicCard),
    players,
    pendingAction,
  };
}

export function getPlayerPrivateState(state, playerId) {
  const player = playerFor(state, playerId);
  if (!player) ruleError('Player is not part of this game.', 'UNKNOWN_PLAYER');
  return { hand: structuredClone(player.hand) };
}
