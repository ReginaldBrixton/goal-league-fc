import assert from 'node:assert/strict';
import test from 'node:test';
import { MatchEngine, type Entity, type InputState, type Vec } from '../src/engine/matchEngine';
import { createStrategicMatchEngine, getMatchDebugSnapshot } from '../src/engine/strategicMatchEngine';
import type { Player, Team } from '../src/types';

interface EngineInternals {
  entities: Entity[];
  carrier: Entity | null;
  lastTouch: Entity | null;
  ball: Vec;
  ballVel: Vec;
  activeUserId: string | null;
  rng: () => number;
  stealBall: (by: Entity, slide: boolean) => void;
  doPass: (entity: Entity, side: 'home' | 'away') => void;
  maxSpeed: (player: Player) => number;
}

const home: Team = {
  id: 'home',
  name: 'Home FC',
  short: 'HOM',
  color: '#1473e6',
  color2: '#ffffff',
  budget: 0,
  isUser: true,
};

const away: Team = {
  id: 'away',
  name: 'Away FC',
  short: 'AWY',
  color: '#e63b2e',
  color2: '#ffffff',
  budget: 0,
  isUser: false,
};

function squad(teamId: string): Player[] {
  const positions: Player['position'][] = ['GK', 'DEF', 'DEF', 'DEF', 'DEF', 'MID', 'MID', 'MID', 'FWD', 'FWD', 'FWD'];
  return positions.map((position, index) => ({
    id: `${teamId}-p${index + 1}`,
    name: `${teamId} player ${index + 1}`,
    position,
    age: 24,
    rating: 72,
    potential: 78,
    pace: position === 'GK' ? 48 : 74,
    passing: position === 'GK' ? 55 : 68,
    shooting: position === 'FWD' ? 76 : 58,
    defending: position === 'DEF' ? 78 : 62,
    value: 1_000_000,
    wage: 10_000,
    teamId,
    goals: 0,
    apps: 0,
  }));
}

function createEngine(seed: number): MatchEngine {
  return createStrategicMatchEngine(
    home,
    away,
    squad(home.id),
    squad(away.id),
    { formation: '4-3-3', userSide: 'home', realSecondsPerMatchHalf: 45, aiLevel: 'professional' },
    {},
    seed,
  );
}

function emptyInput(): InputState {
  return {
    up: false,
    down: false,
    left: false,
    right: false,
    pass: false,
    longPass: false,
    shoot: false,
    switchPlayer: false,
    slide: false,
    moveX: 0,
    moveY: 0,
  };
}

function internals(engine: MatchEngine): EngineInternals {
  return engine as unknown as EngineInternals;
}

function magnitude(vector: Vec): number {
  return Math.hypot(vector.x, vector.y);
}

function unit(vector: Vec): Vec {
  const length = magnitude(vector) || 1;
  return { x: vector.x / length, y: vector.y / length };
}

test('a successful sliding tackle cannot carry slide velocity into possession', () => {
  const engine = createEngine(7);
  const state = internals(engine);
  const dispossessed = state.entities.find((entity) => entity.side === 'home' && !entity.isGk)!;
  const tackler = state.entities.find((entity) => entity.side === 'away' && !entity.isGk)!;

  state.carrier = dispossessed;
  tackler.sliding = 0.34;
  tackler.vel = { x: -16, y: 0 };
  state.rng = () => 0;
  state.stealBall(tackler, true);

  assert.equal(state.carrier?.id, tackler.id);
  assert.ok(
    magnitude(tackler.vel) <= state.maxSpeed(tackler.player) * 1.05,
    `tackle winner retained ${magnitude(tackler.vel).toFixed(2)}m/s instead of settling near normal running speed`,
  );
  assert.ok(tackler.sliding <= 0.12, `tackle animation remained active for ${tackler.sliding.toFixed(2)}s after possession changed`);
});

test('the displayed user pass target is the same teammate the pass is sent toward', () => {
  const engine = createEngine(11);
  const state = internals(engine);
  const carrier = state.entities.find((entity) => entity.id === 'home-home-p6')!;
  const central = state.entities.find((entity) => entity.id === 'home-home-p9')!;
  const wide = state.entities.find((entity) => entity.id === 'home-home-p10')!;
  const blockers = state.entities.filter((entity) => entity.side === 'away' && !entity.isGk).slice(0, 2);

  for (const entity of state.entities) entity.pos = { x: entity.side === 'home' ? 8 : 96, y: 6 };
  carrier.pos = { x: 50, y: 34 };
  carrier.facing = { x: 1, y: 0 };
  central.pos = { x: 65, y: 34 };
  wide.pos = { x: 58, y: 50 };
  blockers[0].pos = { x: 55, y: 34 };
  blockers[1].pos = { x: 60, y: 34 };
  state.carrier = carrier;
  state.activeUserId = carrier.id;
  state.rng = () => 0.5;

  const aim = engine.getUserAim();
  assert.ok(aim?.passTarget, 'a visible pass target must be available');
  const expected = unit({ x: aim.passTarget.x - carrier.pos.x, y: aim.passTarget.y - carrier.pos.y });

  state.doPass(carrier, 'home');
  const actual = unit(state.ballVel);
  const alignment = expected.x * actual.x + expected.y * actual.y;
  assert.ok(alignment > 0.98, `pass arrow and actual pass diverged with alignment ${alignment.toFixed(3)}`);
});

test('analogue direction changes rotate the controlled player progressively instead of snapping', () => {
  const engine = createEngine(19);
  const state = internals(engine);
  const active = state.entities.find((entity) => entity.id === state.activeUserId)!;
  state.carrier = active;
  active.facing = { x: 1, y: 0 };
  active.vel = { x: 3, y: 0 };

  const input = emptyInput();
  input.moveX = 0;
  input.moveY = 1;
  engine.setInput(input);
  engine.update(1 / 60);

  assert.ok(active.facing.x > 0.45, `facing snapped too far in one frame: (${active.facing.x.toFixed(3)}, ${active.facing.y.toFixed(3)})`);
  assert.ok(active.facing.y > 0, 'facing must still begin turning toward the requested direction');
});

test('an opponent winning the ball in midfield settles and releases it instead of gliding straight to goal', () => {
  const engine = createEngine(23);
  const state = internals(engine);
  const dispossessed = state.entities.find((entity) => entity.side === 'home' && !entity.isGk)!;
  const tackler = state.entities.find((entity) => entity.id === 'away-away-p2')!;
  const outlet = state.entities.find((entity) => entity.id === 'away-away-p6')!;

  for (const entity of state.entities) {
    entity.pos = entity.side === 'home' ? { x: 92, y: 60 } : { x: 20, y: 8 };
    entity.vel = { x: 0, y: 0 };
  }
  dispossessed.pos = { x: 52, y: 34 };
  tackler.pos = { x: 51, y: 34 };
  tackler.vel = { x: -16, y: 0 };
  tackler.sliding = 0.34;
  outlet.pos = { x: 43, y: 25 };
  state.carrier = dispossessed;
  state.activeUserId = dispossessed.id;
  state.rng = () => 0;
  state.stealBall(tackler, true);
  state.rng = () => 0.99;
  const tacklePosition = { ...tackler.pos };
  let outletPass: ReturnType<typeof getMatchDebugSnapshot>['lastPass'] = null;
  let turnoverTravel = Number.POSITIVE_INFINITY;

  engine.setInput(emptyInput());
  for (let frame = 0; frame < 96; frame += 1) {
    engine.update(1 / 60);
    const pass = getMatchDebugSnapshot(engine).lastPass;
    if (!outletPass && pass?.fromId === tackler.id && pass.toId !== tackler.id) {
      outletPass = pass;
      turnoverTravel = Math.hypot(tackler.pos.x - tacklePosition.x, tackler.pos.y - tacklePosition.y);
    }
  }

  assert.ok(outletPass, 'the tackle winner never released the ball to a different teammate');
  assert.ok(turnoverTravel < 3.5, `the tackle winner glided ${turnoverTravel.toFixed(2)}m before making the outlet pass`);
});

test('a quick tapped short pass is consumed even when the key is released before the next frame', () => {
  const engine = createEngine(29);
  const state = internals(engine);
  const active = state.entities.find((entity) => entity.id === state.activeUserId)!;
  state.carrier = active;
  active.cooldown = 0;

  const input = emptyInput();
  input.pass = false;
  input.passPressCount = 1;
  engine.setInput(input);
  engine.update(1 / 60);

  assert.equal(state.carrier, null);
  assert.ok(magnitude(state.ballVel) > 6, `short pass produced only ${magnitude(state.ballVel).toFixed(2)}m/s`);
});

test('a quick tapped long pass is consumed independently and launches a faster ball', () => {
  const engine = createEngine(31);
  const state = internals(engine);
  const active = state.entities.find((entity) => entity.id === state.activeUserId)!;
  state.carrier = active;
  active.cooldown = 0;

  const input = emptyInput();
  input.longPass = false;
  input.longPassPressCount = 1;
  engine.setInput(input);
  engine.update(1 / 60);

  assert.equal(state.carrier, null);
  assert.ok(magnitude(state.ballVel) > 12, `long pass produced only ${magnitude(state.ballVel).toFixed(2)}m/s`);
});

test('loose balls automatically select the nearest user player', () => {
  const engine = createEngine(37);
  const state = internals(engine);
  const users = state.entities.filter((entity) => entity.side === 'home' && !entity.isGk);
  const nearest = users[0];
  const far = users[1];

  for (const entity of users) entity.pos = { x: 20, y: 10 };
  nearest.pos = { x: 51, y: 34 };
  far.pos = { x: 22, y: 12 };
  state.ball = { x: 50, y: 34 };
  state.ballVel = { x: 0, y: 0 };
  state.carrier = null;
  state.activeUserId = far.id;

  engine.setInput(emptyInput());
  engine.update(1 / 60);

  assert.equal(state.activeUserId, nearest.id);
});

test('automatic switching anticipates a moving loose ball instead of chasing its current position', () => {
  const engine = createEngine(41);
  const state = internals(engine);
  const users = state.entities.filter((entity) => entity.side === 'home' && !entity.isGk);
  const trailing = users[0];
  const interceptor = users[1];

  for (const entity of users) entity.pos = { x: 20, y: 10 };
  trailing.pos = { x: 50.5, y: 34 };
  interceptor.pos = { x: 55, y: 34 };
  state.ball = { x: 50, y: 34 };
  state.ballVel = { x: 20, y: 0 };
  state.carrier = null;
  state.activeUserId = trailing.id;

  engine.setInput(emptyInput());
  engine.update(1 / 60);

  assert.equal(state.activeUserId, interceptor.id);
});

test('a quick tapped shoot is consumed even when the key is released before the next frame', () => {
  const engine = createEngine(43);
  const state = internals(engine);
  const active = state.entities.find((entity) => entity.id === state.activeUserId)!;
  state.carrier = active;
  active.cooldown = 0;
  active.facing = { x: 1, y: 0 };

  const input = emptyInput();
  input.shoot = false;
  input.shootPressCount = 1;
  engine.setInput(input);
  engine.update(1 / 60);

  assert.equal(state.carrier, null);
  assert.ok(magnitude(state.ballVel) > 18, `shot produced only ${magnitude(state.ballVel).toFixed(2)}m/s`);
  assert.equal(engine.getHud().shotsHome, 1);
});

test('manual switching selects another nearby user player and resists immediate automatic reversion', () => {
  const engine = createEngine(47);
  const state = internals(engine);
  const users = state.entities.filter((entity) => entity.side === 'home' && !entity.isGk);
  const nearest = users[0];
  const second = users[1];

  for (const [index, entity] of users.entries()) entity.pos = { x: 15 + index * 2, y: 8 };
  nearest.pos = { x: 50, y: 34 };
  second.pos = { x: 52, y: 34 };
  state.ball = { x: 49, y: 34 };
  state.ballVel = { x: 0, y: 0 };
  state.carrier = null;
  state.activeUserId = nearest.id;

  const input = emptyInput();
  input.switchPlayer = false;
  input.switchPlayerPressCount = 1;
  engine.setInput(input);
  engine.update(1 / 60);

  assert.equal(state.activeUserId, second.id);
  engine.setInput(emptyInput());
  engine.update(1 / 60);
  assert.equal(state.activeUserId, second.id);
});

test('manual switching still changes players while the user team has possession', () => {
  const engine = createEngine(59);
  const state = internals(engine);
  const users = state.entities.filter((entity) => entity.side === 'home' && !entity.isGk);
  const carrier = users[0];
  const secondNearest = users[1];

  for (const [index, entity] of users.entries()) entity.pos = { x: 15 + index * 3, y: 8 };
  carrier.pos = { x: 50, y: 34 };
  secondNearest.pos = { x: 52, y: 34 };
  state.ball = { x: 50, y: 34 };
  state.ballVel = { x: 0, y: 0 };
  state.carrier = carrier;
  state.activeUserId = carrier.id;

  const input = emptyInput();
  input.switchPlayerPressCount = 1;
  engine.setInput(input);
  engine.update(1 / 60);

  assert.equal(state.activeUserId, secondNearest.id);
});

test('a close user tackle can win possession from the opponent carrier', () => {
  const engine = createEngine(53);
  const state = internals(engine);
  const active = state.entities.find((entity) => entity.side === 'home' && !entity.isGk)!;
  const opponent = state.entities.find((entity) => entity.side === 'away' && !entity.isGk)!;

  for (const [index, entity] of state.entities.filter((entity) => entity.side === 'home' && !entity.isGk).entries()) {
    if (entity !== active) entity.pos = { x: 10, y: 8 + index };
  }
  active.pos = { x: 50, y: 34 };
  opponent.pos = { x: 51, y: 34 };
  state.ball = { x: 51.5, y: 34 };
  state.ballVel = { x: 0, y: 0 };
  state.carrier = opponent;
  state.activeUserId = active.id;
  active.slideCooldown = 0;
  state.rng = () => 0;

  const input = emptyInput();
  input.slide = false;
  input.slidePressCount = 1;
  engine.setInput(input);
  engine.update(1 / 60);

  assert.equal(state.carrier?.id, active.id);
});

test('slow-motion time scale reduces simulated player movement', () => {
  const normal = createEngine(41);
  const slow = createEngine(41);
  slow.setTimeScale(0.2);
  const normalState = internals(normal);
  const slowState = internals(slow);
  const normalActive = normalState.entities.find((entity) => entity.id === normalState.activeUserId)!;
  const slowActive = slowState.entities.find((entity) => entity.id === slowState.activeUserId)!;
  const normalStart = { ...normalActive.pos };
  const slowStart = { ...slowActive.pos };
  const input = emptyInput();
  input.moveX = 1;
  input.moveY = 0;

  normal.setInput({ ...input });
  slow.setInput({ ...input });
  for (let frame = 0; frame < 30; frame += 1) {
    normal.update(1 / 60);
    slow.update(1 / 60);
  }

  const normalTravel = Math.hypot(normalActive.pos.x - normalStart.x, normalActive.pos.y - normalStart.y);
  const slowTravel = Math.hypot(slowActive.pos.x - slowStart.x, slowActive.pos.y - slowStart.y);
  assert.ok(slowTravel < normalTravel * 0.55, `slow motion travel ${slowTravel.toFixed(2)}m was too close to normal ${normalTravel.toFixed(2)}m`);
});
