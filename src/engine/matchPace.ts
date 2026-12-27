export const USER_ACCELERATION = 14.5;
export const PASS_SPEED_MULTIPLIER = 1.12;
export const SHOT_SPEED_MULTIPLIER = 1.08;
export const MATCH_ANIMATION_RATE = 0.96;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function playerTopSpeed(pace: number): number {
  return 5.4 + clamp(pace, 20, 99) / 99 * 3.5;
}
