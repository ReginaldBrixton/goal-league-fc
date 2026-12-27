import type { MatchCamera } from '../utils/matchSettings';

export interface CameraPoint {
  x: number;
  y: number;
  z: number;
}

export interface MatchCameraPose {
  position: CameraPoint;
  lookAt: CameraPoint;
  lerp: number;
}

export function getMatchCameraPose(
  mode: MatchCamera,
  aspect: number,
  focus: CameraPoint,
): MatchCameraPose {
  const portrait = aspect > 0 && aspect < 0.78;

  if (mode === 'tactical') {
    return {
      position: { x: 0, y: portrait ? 12.8 : 11, z: 0.05 },
      lookAt: { x: 0, y: 0, z: 0 },
      lerp: 0.065,
    };
  }

  if (mode === 'dynamic') {
    if (portrait) {
      return {
        position: {
          x: focus.x * 0.24 + 6.6,
          y: 6.1,
          z: focus.z - 2.4,
        },
        lookAt: {
          x: focus.x * 0.5,
          y: 0.08,
          z: focus.z + 0.65,
        },
        lerp: 0.055,
      };
    }

    return {
      position: {
        x: focus.x * 0.55 + 4.4,
        y: 3.25,
        z: focus.z - 4.9,
      },
      lookAt: { x: focus.x, y: 0.2, z: focus.z + 0.7 },
      lerp: 0.045,
    };
  }

  if (portrait) {
    return {
      position: {
        x: focus.x * 0.14 + 7.1,
        y: 6.8,
        z: focus.z + 2.6,
      },
      lookAt: {
        x: focus.x * 0.28,
        y: 0.04,
        z: focus.z + 0.25,
      },
      lerp: 0.06,
    };
  }

  return {
    position: {
      x: focus.x * 0.24 + 5,
      y: 3.8,
      z: focus.z * 0.35 + 1.65,
    },
    lookAt: { x: focus.x * 0.72, y: 0.08, z: focus.z },
    lerp: 0.045,
  };
}
