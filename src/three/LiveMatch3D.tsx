import { useMemo, useRef, type MutableRefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { MatchResult, Team } from '../types';
import {
  MatchEngine,
  type Entity,
  type InputState,
  type Vec,
} from '../engine/matchEngine';
import { mapScreenInputToPitch, type CameraControlBasis } from '../input/cameraRelativeInput';
import type { MatchCamera, MatchGraphics } from '../utils/matchSettings';
import { PlayerScene } from './PlayerScene';
import { Pitch3D } from './Pitch3D';
import { getMatchCameraPose } from './matchCamera';
import { buildPitchGuide, dampAngle } from './matchGuides';
import {
  isCompactMatchViewport,
  MATCH_MAX_DPR,
} from './playerPresentation';

interface EngineInternals {
  entities: Entity[];
  ball: Vec;
  carrier: Entity | null;
  activeUserId: string | null;
}

export interface LiveMatch3DProps {
  engine: MatchEngine;
  inputRef: MutableRefObject<InputState>;
  paused: boolean;
  cameraMode: MatchCamera;
  graphics: MatchGraphics;
  home: Team;
  away: Team;
  onFinished: (result: MatchResult) => void;
}

function readEngine(engine: MatchEngine): EngineInternals {
  return engine as unknown as EngineInternals;
}

function pitchPosition(position: Vec): [number, number, number] {
  return [
    (position.y / 68 - 0.5) * 6,
    0.025,
    (position.x / 105 - 0.5) * 10,
  ];
}

function stableSkin(playerId: string): string {
  const hash = [...playerId].reduce((sum, char) => sum + char.charCodeAt(0), 0);
  return ['#5a382b', '#7b4d38', '#a66f50', '#cf9871', '#e1b18a'][hash % 5];
}

type PlayerPartKey = 'leftLeg' | 'rightLeg' | 'shorts' | 'torso' | 'head';

const PLAYER_PARTS: { key: PlayerPartKey; offset: [number, number, number] }[] = [
  { key: 'leftLeg', offset: [-0.028, 0.075, 0] },
  { key: 'rightLeg', offset: [0.028, 0.075, 0] },
  { key: 'shorts', offset: [0, 0.153, 0] },
  { key: 'torso', offset: [0, 0.245, 0] },
  { key: 'head', offset: [0, 0.355, 0] },
];

function playerPalette(entity: Entity, home: Team, away: Team) {
  const team = entity.side === 'home' ? home : away;
  return {
    jersey: entity.isGk ? '#e7a719' : team.color,
    shorts: entity.isGk ? '#141a22' : team.color2,
    skin: stableSkin(entity.player.id),
  };
}

function LivePlayers({
  engine,
  entities,
  home,
  away,
  shadows,
}: {
  engine: MatchEngine;
  entities: Entity[];
  home: Team;
  away: Team;
  shadows: boolean;
}) {
  const leftLegRef = useRef<THREE.InstancedMesh>(null);
  const rightLegRef = useRef<THREE.InstancedMesh>(null);
  const shortsRef = useRef<THREE.InstancedMesh>(null);
  const torsoRef = useRef<THREE.InstancedMesh>(null);
  const headRef = useRef<THREE.InstancedMesh>(null);
  const activeRingRef = useRef<THREE.Mesh>(null);
  const angles = useRef<number[]>([]);
  const colorsReady = useRef(false);
  const root = useMemo(() => new THREE.Object3D(), []);
  const part = useMemo(() => new THREE.Object3D(), []);
  const matrix = useMemo(() => new THREE.Matrix4(), []);
  const color = useMemo(() => new THREE.Color(), []);

  useFrame((_, delta) => {
    const meshes: Record<PlayerPartKey, THREE.InstancedMesh | null> = {
      leftLeg: leftLegRef.current,
      rightLeg: rightLegRef.current,
      shorts: shortsRef.current,
      torso: torsoRef.current,
      head: headRef.current,
    };
    const meshList = Object.values(meshes);
    if (meshList.some((mesh) => !mesh)) return;

    if (!colorsReady.current) {
      entities.forEach((entity, index) => {
        const palette = playerPalette(entity, home, away);
        color.set(palette.jersey);
        meshes.leftLeg?.setColorAt(index, color);
        meshes.rightLeg?.setColorAt(index, color);
        meshes.torso?.setColorAt(index, color);
        color.set(palette.shorts);
        meshes.shorts?.setColorAt(index, color);
        color.set(palette.skin);
        meshes.head?.setColorAt(index, color);
      });
      for (const mesh of meshList) {
        if (mesh?.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
      colorsReady.current = true;
    }

    const internals = readEngine(engine);
    let activeIndex = -1;

    entities.forEach((entity, index) => {
      const target = pitchPosition(entity.pos);
      const speed = Math.hypot(entity.vel.x, entity.vel.y);
      const direction = speed > 0.05 ? entity.vel : entity.facing;
      const targetAngle = Math.atan2(direction.x, direction.y);
      const previousAngle = angles.current[index] ?? targetAngle;
      const angle = dampAngle(previousAngle, targetAngle, 18, delta);
      angles.current[index] = angle;
      if (internals.activeUserId === entity.id) activeIndex = index;

      const bob = speed > 0.35 ? Math.abs(Math.sin(performance.now() * 0.011 + index)) * 0.012 : 0;
      root.position.set(target[0], target[1] + bob, target[2]);
      root.rotation.set(0, angle, 0);
      root.scale.setScalar(1);
      root.updateMatrix();

      for (const partDefinition of PLAYER_PARTS) {
        part.position.set(...partDefinition.offset);
        part.rotation.set(0, 0, 0);
        part.scale.setScalar(1);
        part.updateMatrix();
        matrix.multiplyMatrices(root.matrix, part.matrix);
        meshes[partDefinition.key]?.setMatrixAt(index, matrix);
      }
    });

    for (const mesh of meshList) {
      if (mesh) mesh.instanceMatrix.needsUpdate = true;
    }

    const ring = activeRingRef.current;
    if (ring) {
      const active = activeIndex >= 0 ? entities[activeIndex] : null;
      ring.visible = Boolean(active);
      if (active) {
        const target = pitchPosition(active.pos);
        ring.position.set(target[0], 0.037, target[2]);
      }
    }
  });

  const count = entities.length;
  return (
    <group>
      <instancedMesh ref={leftLegRef} args={[undefined, undefined, count]} frustumCulled={false} castShadow={shadows}>
        <capsuleGeometry args={[0.024, 0.1, 3, 6]} />
        <meshBasicMaterial color="#ffffff" />
      </instancedMesh>
      <instancedMesh ref={rightLegRef} args={[undefined, undefined, count]} frustumCulled={false} castShadow={shadows}>
        <capsuleGeometry args={[0.024, 0.1, 3, 6]} />
        <meshBasicMaterial color="#ffffff" />
      </instancedMesh>
      <instancedMesh ref={shortsRef} args={[undefined, undefined, count]} frustumCulled={false} castShadow={shadows}>
        <boxGeometry args={[0.105, 0.07, 0.062]} />
        <meshBasicMaterial color="#ffffff" />
      </instancedMesh>
      <instancedMesh ref={torsoRef} args={[undefined, undefined, count]} frustumCulled={false} castShadow={shadows}>
        <capsuleGeometry args={[0.056, 0.065, 4, 8]} />
        <meshBasicMaterial color="#ffffff" />
      </instancedMesh>
      <instancedMesh ref={headRef} args={[undefined, undefined, count]} frustumCulled={false} castShadow={shadows}>
        <sphereGeometry args={[0.046, 10, 8]} />
        <meshBasicMaterial color="#ffffff" />
      </instancedMesh>
      <mesh ref={activeRingRef} rotation={[-Math.PI / 2, 0, 0]} renderOrder={6} visible={false}>
        <ringGeometry args={[0.095, 0.135, 24]} />
        <meshBasicMaterial color="#d8ff50" transparent opacity={0.92} depthWrite={false} side={THREE.DoubleSide} />
      </mesh>
    </group>
  );
}

function LiveBall({ engine }: { engine: MatchEngine }) {
  const ballRef = useRef<THREE.Mesh>(null);

  useFrame((_, delta) => {
    const ball = ballRef.current;
    if (!ball) return;
    const internals = readEngine(engine);
    const target = pitchPosition(internals.ball);
    ball.position.set(target[0], 0.045, target[2]);
    ball.rotation.x += delta * 4.4;
    ball.rotation.z += delta * 3.1;
  });

  return (
    <mesh ref={ballRef} castShadow>
      <sphereGeometry args={[0.032, 14, 14]} />
      <meshBasicMaterial color="#f8fbff" />
    </mesh>
  );
}

function LiveUserGuides({ engine }: { engine: MatchEngine }) {
  const passLineRef = useRef<THREE.Mesh>(null);
  const passHeadRef = useRef<THREE.Mesh>(null);
  const receiverRef = useRef<THREE.Group>(null);
  const facingLineRef = useRef<THREE.Mesh>(null);
  const facingHeadRef = useRef<THREE.Mesh>(null);
  const upAxis = useRef(new THREE.Vector3(0, 1, 0));
  const direction = useRef(new THREE.Vector3());

  useFrame(({ clock }) => {
    const passLine = passLineRef.current;
    const passHead = passHeadRef.current;
    const receiver = receiverRef.current;
    const facingLine = facingLineRef.current;
    const facingHead = facingHeadRef.current;
    if (!passLine || !passHead || !receiver || !facingLine || !facingHead) return;

    const aim = engine.getUserAim();
    const showGuides = Boolean(aim?.hasBall);
    facingLine.visible = showGuides;
    facingHead.visible = showGuides;
    passLine.visible = Boolean(showGuides && aim?.passTarget);
    passHead.visible = Boolean(showGuides && aim?.passTarget);
    receiver.visible = Boolean(showGuides && aim?.passTarget);
    if (!aim || !showGuides) return;

    const facingTarget = {
      x: aim.pos.x + aim.facing.x * 8.5,
      y: aim.pos.y + aim.facing.y * 8.5,
    };
    const facingGuide = buildPitchGuide(aim.pos, facingTarget, 0.085);
    facingLine.position.set(facingGuide.midpoint.x, facingGuide.midpoint.y, facingGuide.midpoint.z);
    facingLine.rotation.set(0, facingGuide.rotationY, 0);
    facingLine.scale.set(1, 1, Math.max(0.01, facingGuide.length));
    facingHead.position.set(facingGuide.end.x, facingGuide.end.y + 0.005, facingGuide.end.z);
    direction.current
      .set(
        facingGuide.end.x - facingGuide.start.x,
        facingGuide.end.y - facingGuide.start.y,
        facingGuide.end.z - facingGuide.start.z,
      )
      .normalize();
    facingHead.quaternion.setFromUnitVectors(upAxis.current, direction.current);

    if (!aim.passTarget) return;
    const passGuide = buildPitchGuide(aim.pos, aim.passTarget, 0.073);
    passLine.position.set(passGuide.midpoint.x, passGuide.midpoint.y, passGuide.midpoint.z);
    passLine.rotation.set(0, passGuide.rotationY, 0);
    passLine.scale.set(1, 1, Math.max(0.01, passGuide.length));
    passHead.position.set(passGuide.end.x, passGuide.end.y + 0.006, passGuide.end.z);
    direction.current
      .set(
        passGuide.end.x - passGuide.start.x,
        passGuide.end.y - passGuide.start.y,
        passGuide.end.z - passGuide.start.z,
      )
      .normalize();
    passHead.quaternion.setFromUnitVectors(upAxis.current, direction.current);
    receiver.position.set(passGuide.end.x, passGuide.end.y, passGuide.end.z);
    const pulse = 1 + Math.sin(clock.elapsedTime * 6) * 0.12;
    receiver.scale.setScalar(pulse);
  });

  return (
    <group>
      <mesh ref={passLineRef} visible={false} renderOrder={8}>
        <boxGeometry args={[0.035, 0.012, 1]} />
        <meshBasicMaterial color="#5dff9c" transparent opacity={0.78} depthWrite={false} />
      </mesh>
      <mesh ref={passHeadRef} visible={false} renderOrder={9}>
        <coneGeometry args={[0.09, 0.22, 12]} />
        <meshBasicMaterial color="#d7ff3f" transparent opacity={0.95} depthWrite={false} />
      </mesh>
      <group ref={receiverRef} visible={false}>
        <mesh rotation={[Math.PI / 2, 0, 0]} renderOrder={9}>
          <torusGeometry args={[0.17, 0.025, 10, 28]} />
          <meshBasicMaterial color="#d7ff3f" transparent opacity={0.92} depthWrite={false} />
        </mesh>
        <mesh position={[0, 0.015, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={9}>
          <ringGeometry args={[0.035, 0.09, 20]} />
          <meshBasicMaterial color="#5dff9c" transparent opacity={0.74} depthWrite={false} side={THREE.DoubleSide} />
        </mesh>
      </group>
      <mesh ref={facingLineRef} visible={false} renderOrder={7}>
        <boxGeometry args={[0.026, 0.01, 1]} />
        <meshBasicMaterial color="#ffffff" transparent opacity={0.58} depthWrite={false} />
      </mesh>
      <mesh ref={facingHeadRef} visible={false} renderOrder={8}>
        <coneGeometry args={[0.065, 0.17, 10]} />
        <meshBasicMaterial color="#ffffff" transparent opacity={0.82} depthWrite={false} />
      </mesh>
    </group>
  );
}

function AdaptiveMatchQuality() {
  const setDpr = useThree((state) => state.setDpr);
  const levels = useRef([0.45, 0.6, 0.75, 0.9, 1]);
  const level = useRef(4);
  const elapsed = useRef(0);
  const frames = useRef(0);

  useFrame((_, delta) => {
    elapsed.current += Math.max(0, delta);
    frames.current += 1;
    if (elapsed.current < 1.5 || frames.current === 0) return;

    const averageFrame = elapsed.current / frames.current;
    const fps = frames.current / elapsed.current;
    if (averageFrame > 0.18) level.current = Math.max(0, level.current - 2);
    else if (averageFrame > 0.045) level.current = Math.max(0, level.current - 1);
    else if (averageFrame < 0.022) level.current = Math.min(levels.current.length - 1, level.current + 1);

    const dpr = levels.current[level.current];
    setDpr(dpr);
    (window as typeof window & {
      __goalLeaguePerformance?: { fps: number; dpr: number; averageFrame: number };
    }).__goalLeaguePerformance = { fps, dpr, averageFrame };
    elapsed.current = 0;
    frames.current = 0;
  });

  return null;
}

const ENGINE_FIXED_STEP = 1 / 60;
const ENGINE_MAX_FRAME_TIME = 0.75;
const ENGINE_MAX_STEPS_PER_FRAME = 45;

function EngineDriver({
  engine,
  inputRef,
  paused,
  onFinished,
  controlBasisRef,
}: Pick<LiveMatch3DProps, 'engine' | 'inputRef' | 'paused' | 'onFinished'> & {
  controlBasisRef: MutableRefObject<CameraControlBasis>;
}) {
  const completed = useRef(false);
  const accumulator = useRef(0);

  useFrame((_, delta) => {
    if (paused) {
      accumulator.current = 0;
    } else if (!completed.current) {
      const rawInput = inputRef.current;
      const mapped = mapScreenInputToPitch(rawInput, controlBasisRef.current);
      engine.setInput({
        ...rawInput,
        moveX: mapped.x,
        moveY: mapped.y,
        up: mapped.y < -0.2,
        down: mapped.y > 0.2,
        left: mapped.x < -0.2,
        right: mapped.x > 0.2,
      });

      accumulator.current += Math.min(ENGINE_MAX_FRAME_TIME, Math.max(0, delta));
      let steps = 0;
      while (accumulator.current >= ENGINE_FIXED_STEP && steps < ENGINE_MAX_STEPS_PER_FRAME) {
        engine.update(ENGINE_FIXED_STEP);
        accumulator.current -= ENGINE_FIXED_STEP;
        steps += 1;
      }
      if (steps >= ENGINE_MAX_STEPS_PER_FRAME) accumulator.current = 0;
    }

    if (!completed.current && engine.getHud().finished) {
      completed.current = true;
      onFinished(engine.getResult());
    }
  }, -20);

  return null;
}

function MatchCameraRig({
  engine,
  cameraMode,
  controlBasisRef,
}: {
  engine: MatchEngine;
  cameraMode: MatchCamera;
  controlBasisRef: MutableRefObject<CameraControlBasis>;
}) {
  const { camera, size } = useThree();
  const lookAt = useRef(new THREE.Vector3());
  const targetPosition = useRef(new THREE.Vector3());
  const cameraRight = useRef(new THREE.Vector3());
  const cameraUp = useRef(new THREE.Vector3());

  useFrame(() => {
    const internals = readEngine(engine);
    const focusEntity = internals.entities.find((entity) => entity.id === internals.activeUserId);
    const focus = focusEntity?.pos ?? internals.ball;
    const world = pitchPosition(focus);
    const pose = getMatchCameraPose(cameraMode, size.width / Math.max(1, size.height), {
      x: world[0],
      y: world[1],
      z: world[2],
    });

    targetPosition.current.set(pose.position.x, pose.position.y, pose.position.z);
    lookAt.current.set(pose.lookAt.x, pose.lookAt.y, pose.lookAt.z);
    camera.position.lerp(targetPosition.current, pose.lerp);
    camera.lookAt(lookAt.current);

    cameraRight.current.set(1, 0, 0).applyQuaternion(camera.quaternion);
    cameraUp.current.set(0, 1, 0).applyQuaternion(camera.quaternion);
    cameraRight.current.y = 0;
    cameraUp.current.y = 0;
    if (cameraRight.current.lengthSq() > 0.0001) cameraRight.current.normalize();
    if (cameraUp.current.lengthSq() > 0.0001) cameraUp.current.normalize();

    controlBasisRef.current = {
      screenRight: {
        x: cameraRight.current.z * 10.5,
        y: cameraRight.current.x * (68 / 6),
      },
      screenUp: {
        x: cameraUp.current.z * 10.5,
        y: cameraUp.current.x * (68 / 6),
      },
    };
  }, -30);

  return null;
}

function Stadium({ graphics, compact }: { graphics: MatchGraphics; compact: boolean }) {
  const requestedRows = graphics === 'battery' ? 2 : graphics === 'ultra' ? 6 : 4;
  const crowdRows = compact ? Math.min(2, requestedRows) : requestedRows;
  const rows = useMemo(() => Array.from({ length: crowdRows }, (_, index) => index), [crowdRows]);

  return (
    <group>
      {rows.map((row) => (
        <group key={row} position={[0, 0.22 + row * 0.22, 0]}>
          <mesh position={[-3.55 - row * 0.08, 0, 0]}>
            <boxGeometry args={[0.42, 0.2, 11.2 + row * 0.2]} />
            <meshBasicMaterial color={row % 2 ? '#142030' : '#1b2b3d'} />
          </mesh>
          <mesh position={[3.55 + row * 0.08, 0, 0]}>
            <boxGeometry args={[0.42, 0.2, 11.2 + row * 0.2]} />
            <meshBasicMaterial color={row % 2 ? '#142030' : '#1b2b3d'} />
          </mesh>
        </group>
      ))}
      <mesh position={[0, -0.08, 0]} receiveShadow>
        <boxGeometry args={[8.6, 0.14, 12.4]} />
        <meshBasicMaterial color="#071019" />
      </mesh>
      {!compact && [-1, 1].flatMap((side) => [-1, 1].map((end) => (
        <group key={`${side}-${end}`} position={[side * 4.1, 2.5, end * 4.7]}>
          <mesh>
            <cylinderGeometry args={[0.055, 0.075, 5, 10]} />
            <meshBasicMaterial color="#485a70" />
          </mesh>
        </group>
      ))) }
    </group>
  );
}

function LiveScene(props: LiveMatch3DProps) {
  const entities = useMemo(() => readEngine(props.engine).entities, [props.engine]);
  const { size } = useThree();
  const compact = isCompactMatchViewport(size.width, size.height);
  const renderShadows = !compact && props.graphics === 'ultra';
  const controlBasisRef = useRef<CameraControlBasis>({
    screenRight: { x: 1, y: 0 },
    screenUp: { x: 0, y: -1 },
  });

  return (
    <>
      <fog attach="fog" args={['#071019', compact ? 16 : 12, compact ? 30 : 24]} />
      <EngineDriver
        engine={props.engine}
        inputRef={props.inputRef}
        paused={props.paused}
        onFinished={props.onFinished}
        controlBasisRef={controlBasisRef}
      />
      <AdaptiveMatchQuality />
      <MatchCameraRig engine={props.engine} cameraMode={props.cameraMode} controlBasisRef={controlBasisRef} />
      <Stadium graphics={props.graphics} compact={compact} />
      <Pitch3D width={6} length={10} showBall={false} unlit />
      <LiveUserGuides engine={props.engine} />
      <LivePlayers
        engine={props.engine}
        entities={entities}
        home={props.home}
        away={props.away}
        shadows={renderShadows}
      />
      <LiveBall engine={props.engine} />
    </>
  );
}

export function LiveMatch3D(props: LiveMatch3DProps) {
  const cameraPosition: [number, number, number] = props.cameraMode === 'tactical'
    ? [0, 9.6, 0.05]
    : props.cameraMode === 'dynamic'
      ? [4.1, 3.1, -4.7]
      : [5.5, 4.2, 1.8];

  return (
    <PlayerScene
      cameraMode="broadcast"
      cameraPosition={cameraPosition}
      fov={props.cameraMode === 'tactical' ? 45 : 48}
      shadows={props.graphics === 'ultra'}
      className="live-match-canvas"
      maxDpr={MATCH_MAX_DPR}
      antialias={false}
    >
      <LiveScene {...props} />
    </PlayerScene>
  );
}
