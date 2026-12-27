import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MATCH_ANIMATION_RATE,
  PASS_SPEED_MULTIPLIER,
  SHOT_SPEED_MULTIPLIER,
  USER_ACCELERATION,
  playerTopSpeed,
} from '../src/engine/matchPace';

test('the revised movement curve is deliberate without becoming sluggish', () => {
  assert.ok(playerTopSpeed(20) >= 5.8);
  assert.ok(playerTopSpeed(74) >= 7.8);
  assert.ok(playerTopSpeed(99) <= 9.1);
  assert.ok(playerTopSpeed(99) > playerTopSpeed(74));
  assert.ok(playerTopSpeed(74) > playerTopSpeed(20));
});

test('ball actions remain crisp while player animation stays readable', () => {
  assert.ok(PASS_SPEED_MULTIPLIER >= 1.08 && PASS_SPEED_MULTIPLIER <= 1.2);
  assert.ok(SHOT_SPEED_MULTIPLIER >= 1.04 && SHOT_SPEED_MULTIPLIER <= 1.15);
  assert.ok(MATCH_ANIMATION_RATE >= 0.9 && MATCH_ANIMATION_RATE <= 1.05);
  assert.ok(USER_ACCELERATION >= 13.5 && USER_ACCELERATION <= 16);
});