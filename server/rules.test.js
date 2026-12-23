import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyGameAction,
  createInitialGame,
  GameRuleError,
  getPlayerPrivateState,
  getPublicGameState,
} from './rules.js';

const players = [
  { id: 'p1', displayName: 'Ada' },
  { id: 'p2', displayName: 'Lin' },
];
const card = (id, type, fields = {}) => ({ id, type, title: `${id} card`, value: 1, ...fields });

const fixture = ({
  gamePlayers = players,
  hands = [],
  banks = [],
  properties = [],
  deck = [],
  discardPile = [],
} = {}) => {
  const state = createInitialGame(gamePlayers);
  state.players.forEach((player, index) => {
    player.hand = hands[index] ?? [];
    player.bank = banks[index] ?? [];
    player.properties = properties[index] ?? [];
  });
  state.deck = deck;
  state.discardPile = discardPile;
  return state;
};

const act = (state, playerId, action) => applyGameAction(state, playerId, action);
const draw = (state, playerId = 'p1') => act(state, playerId, { type: 'draw' }).state;
const money = (id, value = 1) => card(id, 'money', { value });
const property = (id, group, fields = {}) => card(id, 'property', { group, ...fields });
const actionCard = (id, action, fields = {}) =>
  card(id, ['rent'].includes(action) ? 'rent' : 'action', { action, ...fields });

test('deals the complete 106-card playable mix and exposes the public card catalog safely', () => {
  const state = createInitialGame(players);
  const allCards = [...state.deck, ...state.players.flatMap((player) => player.hand)];
  assert.equal(allCards.length, 106);
  assert.deepEqual(
    Object.fromEntries(['money', 'property', 'wild', 'rent', 'action'].map((type) => [
      type,
      allCards.filter((item) => item.type === type).length,
    ])),
    { money: 20, property: 28, wild: 11, rent: 13, action: 34 },
  );
  assert.equal(allCards.filter((item) => item.value === 10).length, 1);
  assert.equal(allCards.filter((item) => item.action === 'house').length, 3);
  assert.equal(allCards.filter((item) => item.action === 'hotel').length, 2);
  assert.equal(allCards.filter((item) => item.action === 'birthday').length, 3);
  assert.equal(allCards.filter((item) => item.action === 'double-rent').length, 2);
  assert.deepEqual(
    [...new Set(allCards.filter((item) => item.action).map(({ action }) => action))].sort(),
    [
      'birthday', 'deal-breaker', 'debt-collector', 'double-rent', 'forced-deal',
      'hotel', 'house', 'just-say-no', 'pass-go', 'rent', 'sly-deal',
    ],
  );
  const expectedSetSizes = {
    blue: 2, green: 3, orange: 3, pink: 3, red: 3,
    yellow: 3, lightBlue: 3, brown: 2, rail: 4, utility: 2,
  };
  for (const [group, size] of Object.entries(expectedSetSizes)) {
    assert.equal(allCards.filter((item) => item.type === 'property' && item.group === group).length, size);
  }

  const privateState = getPlayerPrivateState(state, 'p1');
  assert.deepEqual(Object.keys(privateState), ['hand']);
  assert.equal(privateState.hand.length, 5);
  const publicState = getPublicGameState(state);
  assert.equal(publicState.deckCount, 96);
  assert.equal(publicState.drewThisTurn, false);
  assert.deepEqual(Object.keys(publicState.players[0].properties), [
    'blue', 'green', 'orange', 'pink', 'red', 'yellow', 'lightBlue', 'brown', 'rail', 'utility',
  ]);
  const serialized = JSON.stringify(publicState);
  for (const hidden of [...state.deck, ...state.players.flatMap((player) => player.hand)]) {
    assert.equal(serialized.includes(hidden.id), false);
  }
  assert.equal('deck' in publicState, false);
  assert.equal('winnerId' in publicState, false);
});

test('publishes the base rent schedule and set size for every property color', () => {
  const expected = {
    blue: { size: 2, rent: [3, 8] },
    green: { size: 3, rent: [2, 4, 7] },
    orange: { size: 3, rent: [1, 3, 5] },
    pink: { size: 3, rent: [1, 2, 4] },
    red: { size: 3, rent: [2, 3, 6] },
    yellow: { size: 3, rent: [2, 4, 6] },
    lightBlue: { size: 3, rent: [1, 2, 3] },
    brown: { size: 2, rent: [1, 2] },
    rail: { size: 4, rent: [1, 2, 3, 4] },
    utility: { size: 2, rent: [1, 2] },
  };
  const properties = Object.entries(expected).flatMap(([group, details]) =>
    Array.from({ length: details.size }, (_, index) => property(`${group}${index}`, group)),
  );
  const publicPlayer = getPublicGameState(fixture({ properties: [properties] })).players[0];
  for (const [group, details] of Object.entries(expected)) {
    const first = publicPlayer.properties[group][0];
    assert.deepEqual(first.rentSchedule, details.rent);
    assert.equal(first.setSize, details.size);
  }
});

test('draws, banks action cards, and rejects property and wild-property bank plays', () => {
  const cash = money('cash');
  const house = actionCard('house', 'house');
  const propertyCard = property('property', 'blue');
  const wild = card('wild', 'wild', { groups: ['blue', 'green'] });
  let state = draw(fixture({
    hands: [[cash, house, propertyCard, wild]],
    deck: [money('draw1'), money('draw2')],
  }));
  assert.throws(() => act(state, 'p1', { type: 'play_to_bank', cardId: 'property' }), GameRuleError);
  assert.throws(() => act(state, 'p1', { type: 'play_to_bank', cardId: 'wild' }), GameRuleError);

  state = act(state, 'p1', { type: 'play_to_bank', cardId: 'house' }).state;
  state = act(state, 'p1', { type: 'play_to_bank', cardId: 'cash' }).state;
  assert.deepEqual(state.players[0].bank.map(({ id }) => id), ['house', 'cash']);
  assert.equal(getPublicGameState(state).players[0].bank[0].action, 'house');
  assert.equal(state.players[0].hand.some(({ id }) => id === 'property'), true);
});

test('enforces three plays and the seven-card end-of-turn hand limit', () => {
  const hand = Array.from({ length: 10 }, (_, index) => money(`cash${index}`));
  let state = draw(fixture({ hands: [hand], deck: [money('draw1'), money('draw2')] }));

  for (let index = 0; index < 3; index++) {
    state = act(state, 'p1', { type: 'play_to_bank', cardId: `cash${index}` }).state;
  }
  assert.throws(
    () => act(state, 'p1', { type: 'play_to_bank', cardId: 'cash3' }),
    (error) => error instanceof GameRuleError && error.code === 'PLAY_LIMIT',
  );
  assert.throws(() => act(state, 'p1', { type: 'end_turn' }), /Discard exactly 2 cards/);

  state = act(state, 'p1', { type: 'end_turn', discardCardIds: ['cash3', 'cash4'] }).state;
  assert.equal(state.currentPlayerIndex, 1);
  assert.equal(state.turnNumber, 2);
  assert.equal(state.players[0].hand.length, 7);
  assert.throws(() => act(state, 'p1', { type: 'draw' }), /not your turn/);
  state = draw(state, 'p2');
  assert.equal(state.drewThisTurn, true);
});

test('validates wild colors and detects a third completed set as a win', () => {
  const blue = [property('b1', 'blue'), property('b2', 'blue')];
  const green = Array.from({ length: 3 }, (_, index) => property(`g${index}`, 'green'));
  const orange = [property('o1', 'orange'), property('o2', 'orange')];
  const lastOrange = property('o3', 'orange');
  const wild = card('wild', 'wild', { groups: ['blue', 'green'] });
  let state = fixture({
    hands: [[lastOrange, wild]],
    properties: [[...blue, ...green, ...orange]],
    deck: [money('d1'), money('d2')],
  });
  state = draw(state);
  assert.throws(
    () => act(state, 'p1', { type: 'play_property', cardId: 'wild', group: 'rail' }),
    GameRuleError,
  );
  const completed = act(state, 'p1', { type: 'play_property', cardId: 'o3', group: 'orange' });
  assert.equal(completed.state.winnerId, 'p1');
  const publicState = getPublicGameState(completed.state);
  assert.equal(publicState.status, 'finished');
  assert.equal(publicState.players[0].completeSets, 3);
  assert.deepEqual(publicState.players[0].properties.orange[0].rentSchedule, [1, 3, 5]);
  assert.equal(publicState.players[0].properties.orange[0].setSize, 3);
});

test('moves a tabled wild property between its printed groups without consuming a play', () => {
  const wild = card('wild', 'wild', { value: 0, group: 'green', groups: ['blue', 'green'] });
  const state = fixture({
    properties: [[property('blue1', 'blue'), property('green1', 'green'), wild]],
  });
  const result = act(state, 'p1', { type: 'move_property', cardId: 'wild', group: 'blue' });
  assert.equal(result.state.cardsPlayedThisTurn, 0);
  assert.equal(result.state.players[0].properties.find(({ id }) => id === 'wild').group, 'blue');
  assert.equal(getPublicGameState(result.state).players[0].completeSets, 1);
  assert.throws(() => act(result.state, 'p1', { type: 'move_property', cardId: 'wild', group: 'pink' }), GameRuleError);
});

test('allows Just Say No counter-response before resolving a targeted action', () => {
  const debt = actionCard('debt', 'debt-collector');
  const p1No = actionCard('p1-no', 'just-say-no');
  const p2No = actionCard('p2-no', 'just-say-no');
  let state = draw(fixture({
    hands: [[debt, p1No], [p2No]],
    banks: [[], [money('target-cash', 5)]],
    deck: [money('d1'), money('d2')],
  }));
  state = act(state, 'p1', { type: 'play_action', cardId: 'debt', targetPlayerId: 'p2' }).state;

  state = act(state, 'p2', { type: 'respond', choice: 'say_no', cardId: 'p2-no' }).state;
  assert.equal(state.pendingAction.currentResponder, 'p1');
  assert.equal(state.pendingAction.cancelled, true);
  state = act(state, 'p1', { type: 'respond', choice: 'say_no', cardId: 'p1-no' }).state;
  assert.equal(state.pendingAction.currentResponder, 'p2');
  assert.equal(state.pendingAction.cancelled, false);
  const result = act(state, 'p2', {
    type: 'respond',
    choice: 'accept',
    paymentCardIds: ['target-cash'],
  });
  assert.equal(result.state.pendingAction, null);
  assert.deepEqual(result.state.players[0].bank.map(({ id }) => id), ['target-cash']);
  assert.deepEqual(result.state.players[1].bank, []);
  assert.equal(result.state.discardPile.filter(({ action }) => action === 'just-say-no').length, 2);
});

test('requires explicit payment selections and transfers selected properties with buildings', () => {
  const debt = actionCard('debt', 'debt-collector');
  const pledged = property('pledged', 'lightBlue', {
    value: 2,
    house: actionCard('pledged-house', 'house', { value: 3 }),
  });
  let state = draw(fixture({
    hands: [[debt]],
    banks: [[], [money('cash', 2)]],
    properties: [[], [pledged]],
    deck: [money('d1'), money('d2')],
  }));
  state = act(state, 'p1', { type: 'play_action', cardId: 'debt', targetPlayerId: 'p2' }).state;
  const pending = getPublicGameState(state).pendingAction;
  assert.equal(pending.paymentDue, 5);
  assert.equal(pending.paymentOptions.find(({ id }) => id === 'pledged').paymentValue, 5);
  assert.throws(
    () => act(state, 'p2', { type: 'respond', choice: 'accept' }),
    (error) => error instanceof GameRuleError && error.code === 'PAYMENT_REQUIRED',
  );
  assert.throws(
    () => act(state, 'p2', {
      type: 'respond',
      choice: 'accept',
      paymentCardIds: ['cash'],
    }),
    (error) => error instanceof GameRuleError && error.code === 'PAYMENT_INSUFFICIENT',
  );

  const result = act(state, 'p2', {
    type: 'respond',
    choice: 'accept',
    paymentCardIds: ['cash', 'pledged'],
  });
  assert.equal(result.event.data.paid, 7);
  assert.deepEqual(result.state.players[0].bank.map(({ id }) => id), ['cash']);
  assert.equal(result.state.players[0].properties[0].id, 'pledged');
  assert.equal(result.state.players[0].properties[0].house.id, 'pledged-house');
  assert.deepEqual(result.state.players[1].bank, []);
  assert.deepEqual(result.state.players[1].properties, []);
});

test('requires players who cannot cover a debt to pay all available table cards', () => {
  const debt = actionCard('debt', 'debt-collector');
  let state = draw(fixture({
    hands: [[debt]],
    banks: [[], [money('cash', 2)]],
    properties: [[], [property('property', 'brown', { value: 1 })]],
    deck: [money('d1'), money('d2')],
  }));
  state = act(state, 'p1', { type: 'play_action', cardId: 'debt', targetPlayerId: 'p2' }).state;
  assert.throws(
    () => act(state, 'p2', { type: 'respond', choice: 'accept', paymentCardIds: ['cash'] }),
    /Select all cards/,
  );
  const result = act(state, 'p2', {
    type: 'respond',
    choice: 'accept',
    paymentCardIds: ['cash', 'property'],
  });
  assert.equal(result.event.data.paid, 3);
  assert.equal(result.state.players[0].properties[0].id, 'property');
});

test('applies House and Hotel only to the owner’s complete eligible sets', () => {
  const house = actionCard('house', 'house');
  const hotel = actionCard('hotel', 'hotel');
  const rent = actionCard('rent', 'rent', { groups: ['blue'], rentScope: 'single' });
  let state = draw(fixture({
    hands: [[house, hotel, rent]],
    banks: [[], [money('target1', 10), money('target2', 10)]],
    properties: [[property('blue1', 'blue'), property('blue2', 'blue')]],
    deck: [money('d1'), money('d2')],
  }));
  assert.throws(
    () => act(state, 'p1', { type: 'play_action', cardId: 'house', targetGroup: 'rail' }),
    /complete color set/,
  );
  assert.throws(
    () => act(state, 'p1', { type: 'play_action', cardId: 'hotel', targetGroup: 'blue' }),
    /Hotel needs a House/,
  );
  state = act(state, 'p1', { type: 'play_action', cardId: 'house', targetGroup: 'blue' }).state;
  state = act(state, 'p1', { type: 'play_action', cardId: 'hotel', targetGroup: 'blue' }).state;
  const blue = getPublicGameState(state).players[0].properties.blue;
  assert.equal(blue[0].house.action, 'house');
  assert.equal(blue[0].hotel.action, 'hotel');
  assert.deepEqual(blue[0].rentSchedule, [3, 8]);
  state = act(state, 'p1', {
    type: 'play_action',
    cardId: 'rent',
    targetPlayerId: 'p2',
    targetGroup: 'blue',
  }).state;
  assert.equal(state.pendingAction.action.amount, 15);
  const resolved = act(state, 'p2', {
    type: 'respond',
    choice: 'accept',
    paymentCardIds: ['target1', 'target2'],
  });
  assert.equal(resolved.event.data.amount, 15);
  assert.equal(resolved.event.data.paid, 20);
});

test('charges double rent from all opponents using the selected set rent', () => {
  const rent = actionCard('rent', 'rent', {
    groups: ['green', 'blue'],
    rentScope: 'all',
  });
  const doubleRent = actionCard('double', 'double-rent');
  let state = draw(fixture({
    hands: [[rent, doubleRent]],
    banks: [[], [money('cash1', 10), money('cash2', 10), money('cash3', 10)]],
    properties: [[property('blue1', 'blue'), property('blue2', 'blue')]],
    deck: [money('d1'), money('d2')],
  }));
  state = act(state, 'p1', {
    type: 'play_action',
    cardId: 'rent',
    targetGroup: 'blue',
    doubleRentCardId: 'double',
  }).state;
  assert.deepEqual(state.pendingAction.targetIds, ['p2']);

  const result = act(state, 'p2', {
    type: 'respond',
    choice: 'accept',
    paymentCardIds: ['cash1', 'cash2'],
  });
  assert.equal(result.event.data.amount, 16);
  assert.equal(result.event.data.paid, 20);
  assert.equal(result.state.players[1].bank.length, 1);
  assert.equal(result.state.players[0].bank.length, 2);
  assert.deepEqual(result.state.discardPile.map(({ id }) => id), ['rent', 'double']);
});

test('Birthday charges opponents in sequence and supports a per-player response', () => {
  const threePlayers = [...players, { id: 'p3', displayName: 'Sam' }];
  const birthday = actionCard('birthday', 'birthday');
  const no = actionCard('no', 'just-say-no');
  let state = draw(fixture({
    gamePlayers: threePlayers,
    hands: [[birthday], [], [no]],
    banks: [[], [money('p2cash', 2)], [money('p3cash', 2)]],
    deck: [money('d1'), money('d2')],
  }));
  state = act(state, 'p1', { type: 'play_action', cardId: 'birthday' }).state;
  assert.deepEqual(state.pendingAction.targetIds, ['p2', 'p3']);
  state = act(state, 'p2', {
    type: 'respond',
    choice: 'accept',
    paymentCardIds: ['p2cash'],
  }).state;
  assert.equal(state.pendingAction.currentResponder, 'p3');
  state = act(state, 'p3', { type: 'respond', choice: 'say_no', cardId: 'no' }).state;
  assert.equal(state.pendingAction.currentResponder, 'p1');
  const result = act(state, 'p1', { type: 'respond', choice: 'accept' });
  assert.equal(result.state.pendingAction, null);
  assert.deepEqual(result.state.players[0].bank.map(({ id }) => id), ['p2cash']);
  assert.deepEqual(result.state.players[2].bank.map(({ id }) => id), ['p3cash']);
});

test('rejects stealing from complete sets, permits valid Sly and Forced Deals', () => {
  const sly = actionCard('sly', 'sly-deal');
  const forced = actionCard('forced', 'forced-deal');
  let state = draw(fixture({
    hands: [[sly, forced]],
    properties: [[property('own-red', 'red')], [
      property('blue1', 'blue'), property('blue2', 'blue'), property('target-yellow', 'yellow'),
      property('target-green', 'green'),
    ]],
    deck: [money('d1'), money('d2')],
  }));
  assert.throws(
    () => act(state, 'p1', {
      type: 'play_action',
      cardId: 'sly',
      targetPlayerId: 'p2',
      targetCardId: 'blue1',
    }),
    /outside a complete set/,
  );
  state = act(state, 'p1', {
    type: 'play_action',
    cardId: 'sly',
    targetPlayerId: 'p2',
    targetCardId: 'target-yellow',
  }).state;
  state = act(state, 'p2', { type: 'respond', choice: 'accept' }).state;
  assert.equal(state.players[0].properties.some(({ id }) => id === 'target-yellow'), true);

  state = act(state, 'p1', {
    type: 'play_action',
    cardId: 'forced',
    targetPlayerId: 'p2',
    ownCardId: 'own-red',
    targetCardId: 'target-green',
  }).state;
  state = act(state, 'p2', { type: 'respond', choice: 'accept' }).state;
  assert.equal(state.players[0].properties.some(({ id }) => id === 'target-green'), true);
  assert.equal(state.players[1].properties.some(({ id }) => id === 'own-red'), true);
});

test('Deal Breaker takes a complete set with its attached building and can win', () => {
  const breaker = actionCard('breaker', 'deal-breaker');
  const blue1 = property('blue1', 'blue', { house: actionCard('attached-house', 'house') });
  const blue2 = property('blue2', 'blue');
  let state = fixture({
    hands: [[breaker]],
    properties: [[
      property('brown1', 'brown'), property('brown2', 'brown'),
      property('green1', 'green'), property('green2', 'green'), property('green3', 'green'),
    ], [blue1, blue2]],
    deck: [money('d1'), money('d2')],
  });
  state = draw(state);
  state = act(state, 'p1', {
    type: 'play_action',
    cardId: 'breaker',
    targetPlayerId: 'p2',
    targetGroup: 'blue',
  }).state;
  const result = act(state, 'p2', { type: 'respond', choice: 'accept' });
  assert.equal(result.state.winnerId, 'p1');
  assert.equal(result.state.players[0].properties.filter(({ group }) => group === 'blue').length, 2);
  assert.equal(result.state.players[0].properties.find(({ id }) => id === 'blue1').house.id, 'attached-house');
});

test('Pass Go draws two and an empty draw pile recycles the discard pile', () => {
  const passGo = actionCard('pass', 'pass-go');
  let state = draw(fixture({
    hands: [[passGo]],
    deck: [money('d1'), money('d2'), money('d3'), money('d4')],
  }));
  const afterPassGo = act(state, 'p1', { type: 'play_action', cardId: 'pass' });
  assert.equal(afterPassGo.event.data.drawn, 2);
  assert.equal(afterPassGo.state.players[0].hand.length, 4);

  const recycled = Array.from({ length: 6 }, (_, index) => money(`recycled${index}`, index + 1));
  state = fixture({ discardPile: recycled });
  const drawn = act(state, 'p1', { type: 'draw' });
  assert.equal(drawn.event.data.count, 5);
  assert.equal(drawn.state.deck.length, 1);
  assert.equal(drawn.state.discardPile.length, 0);
  assert.deepEqual(
    [...drawn.state.players[0].hand, ...drawn.state.deck].map(({ id }) => id).sort(),
    recycled.map(({ id }) => id).sort(),
  );
});

test('requires a draw step and rejects malformed actions with a recognizable rule error', () => {
  const state = fixture();
  assert.throws(
    () => act(state, 'p1', { type: 'end_turn' }),
    (error) => error instanceof GameRuleError && error.code === 'DRAW_REQUIRED',
  );
  assert.throws(() => act(state, 'p1', { type: 'unknown' }), GameRuleError);
  assert.throws(() => act(state, 'p1', null), GameRuleError);
});
