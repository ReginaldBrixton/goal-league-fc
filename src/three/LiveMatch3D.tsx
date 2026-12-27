import { useMemo, useRef, useState, type MutableRefObject } from 'react';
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
import { getPlayerAppearance } from '../data/playerAppearances';
import { MATCH_ANIMATION_RATE } from '../engine/matchPace';
import { PlayerScene } from './PlayerScene';
import { PlayerModel } from './PlayerModel';
import { Pitch3D } from './Pitch3D';
import { applyAnimation, type AnimTag, type BoneRefs } from './animations';
import { getMatchCameraPose } from './matchCamera';
import { buildPitchGuide, dampAngle } from './matchGuides';
import {
  isCompactMatchViewport,
  LIVE_PLAYER_SCALE,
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

const MATCH_PITCH_WIDTH = 7.2;
const MATCH_PITCH_LENGTH = 11.5;

function pitchPosition(position: Vec): [number, number, number] {
  return [
    (position.y / 68 - 0.5) * MATCH_PITCH_WIDTH,
    0.025,
    (position.x / 105 - 0.5) * MATCH_PITCH_LENGTH,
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
      const targetAngle = Math.atan2(direction.y, direction.x);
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

function liveEntityAnimation(entity: Entity, internals: EngineInternals): AnimTag {
  if (entity.sliding > 0 || entity.action === 'tackle') return 'tackle';
  if (entity.isGk && entity.action === 'pass') return 'gk_throw';
  if (entity.action === 'shoot') return 'shoot';
  if (entity.action === 'pass') return 'pass';

  const speed = Math.hypot(entity.vel.x, entity.vel.y);
  if (internals.carrier?.id === entity.id) return speed > 0.25 ? 'dribble' : 'idle';
  if (entity.isGk && !internals.carrier && Math.hypot(entity.pos.x - internals.ball.x, entity.pos.y - internals.ball.y) < 2.2) {
    return 'gk_catch';
  }
  if (speed > 7.1) return 'sprint';
  if (speed > 2.35) return 'run';
  if (speed > 0.45) return 'walk';
  return 'idle';
}


type ArticulatedBoneKey = 'torso' | 'head' | 'leftArm' | 'leftElbow' | 'rightArm' | 'rightElbow' | 'leftLeg' | 'leftKnee' | 'rightLeg' | 'rightKnee';
type ArticulatedPartKey =
  | 'torso' | 'shorts' | 'head' | 'hair'
  | 'leftUpperArm' | 'leftLowerArm' | 'leftHand'
  | 'rightUpperArm' | 'rightLowerArm' | 'rightHand'
  | 'leftUpperLeg' | 'leftLowerLeg' | 'leftBoot'
  | 'rightUpperLeg' | 'rightLowerLeg' | 'rightBoot'
  | 'eyes' | 'mouth';

interface PoseRig {
  root: THREE.Group;
  torso: THREE.Group;
  head: THREE.Group;
  leftArm: THREE.Group;
  leftElbow: THREE.Group;
  rightArm: THREE.Group;
  rightElbow: THREE.Group;
  leftLeg: THREE.Group;
  leftKnee: THREE.Group;
  rightLeg: THREE.Group;
  rightKnee: THREE.Group;
}

const ARTICULATED_PARTS: {
  key: Exclude<ArticulatedPartKey, 'eyes' | 'mouth'>;
  bone: ArticulatedBoneKey;
  position: [number, number, number];
}[] = [
  { key: 'torso', bone: 'torso', position: [0, 0, 0] },
  { key: 'shorts', bone: 'torso', position: [0, -0.36, 0] },
  { key: 'head', bone: 'head', position: [0, 0, 0] },
  { key: 'hair', bone: 'head', position: [0, 0.098, -0.004] },
  { key: 'leftUpperArm', bone: 'leftArm', position: [0, -0.125, 0] },
  { key: 'leftLowerArm', bone: 'leftElbow', position: [0, -0.105, 0] },
  { key: 'leftHand', bone: 'leftElbow', position: [0, -0.22, 0.008] },
  { key: 'rightUpperArm', bone: 'rightArm', position: [0, -0.125, 0] },
  { key: 'rightLowerArm', bone: 'rightElbow', position: [0, -0.105, 0] },
  { key: 'rightHand', bone: 'rightElbow', position: [0, -0.22, 0.008] },
  { key: 'leftUpperLeg', bone: 'leftLeg', position: [0, -0.14, 0] },
  { key: 'leftLowerLeg', bone: 'leftKnee', position: [0, -0.145, 0] },
  { key: 'leftBoot', bone: 'leftKnee', position: [0, -0.31, 0.065] },
  { key: 'rightUpperLeg', bone: 'rightLeg', position: [0, -0.14, 0] },
  { key: 'rightLowerLeg', bone: 'rightKnee', position: [0, -0.145, 0] },
  { key: 'rightBoot', bone: 'rightKnee', position: [0, -0.31, 0.065] },
];

function makeBoneRef(group: THREE.Group) {
  return { current: group };
}

function createPoseRig(playerId: string): { rig: PoseRig; bones: BoneRefs } {
  const appearance = getPlayerAppearance(playerId);
  const root = new THREE.Group();
  root.scale.set(appearance.shoulderScale, appearance.heightScale, appearance.shoulderScale);
  const torso = new THREE.Group();
  torso.position.set(0, 0.82, 0);
  const head = new THREE.Group();
  head.position.set(0, 0.48, 0);
  const leftArm = new THREE.Group();
  leftArm.position.set(0.245, 0.18, 0);
  const leftElbow = new THREE.Group();
  leftElbow.position.set(0, -0.27, 0);
  const rightArm = new THREE.Group();
  rightArm.position.set(-0.245, 0.18, 0);
  const rightElbow = new THREE.Group();
  rightElbow.position.set(0, -0.27, 0);
  const leftLeg = new THREE.Group();
  leftLeg.position.set(0.105, -0.45, 0);
  leftLeg.scale.y = appearance.legScale;
  const leftKnee = new THREE.Group();
  leftKnee.position.set(0, -0.31, 0);
  const rightLeg = new THREE.Group();
  rightLeg.position.set(-0.105, -0.45, 0);
  rightLeg.scale.y = appearance.legScale;
  const rightKnee = new THREE.Group();
  rightKnee.position.set(0, -0.31, 0);

  root.add(torso);
  torso.add(head, leftArm, rightArm, leftLeg, rightLeg);
  leftArm.add(leftElbow);
  rightArm.add(rightElbow);
  leftLeg.add(leftKnee);
  rightLeg.add(rightKnee);

  const rig = { root, torso, head, leftArm, leftElbow, rightArm, rightElbow, leftLeg, leftKnee, rightLeg, rightKnee };
  return {
    rig,
    bones: {
      root: makeBoneRef(root),
      torso: makeBoneRef(torso),
      head: makeBoneRef(head),
      leftArm: makeBoneRef(leftArm),
      leftElbow: makeBoneRef(leftElbow),
      rightArm: makeBoneRef(rightArm),
      rightElbow: makeBoneRef(rightElbow),
      leftLeg: makeBoneRef(leftLeg),
      leftKnee: makeBoneRef(leftKnee),
      rightLeg: makeBoneRef(rightLeg),
      rightKnee: makeBoneRef(rightKnee),
    },
  };
}

function playerTechnique(playerId: string) {
  const hash = [...playerId].reduce((sum, char) => sum + char.charCodeAt(0), 0);
  const index = hash % 50;
  return {
    dominantFoot: hash % 4 === 0 ? 'left' as const : 'right' as const,
    tempo: 0.92 + (index % 10) * 0.016,
    phase: (index / 50) * Math.PI * 2,
  };
}

function isActionAnimation(animation: AnimTag): boolean {
  return animation === 'pass' || animation === 'shoot' || animation === 'kick' || animation === 'tackle' || animation.startsWith('gk_');
}

function ArticulatedLivePlayers({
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
  const meshRefs = useRef<Partial<Record<ArticulatedPartKey, THREE.InstancedMesh>>>({});
  const activeRingRef = useRef<THREE.Mesh>(null);
  const colorsReady = useRef(false);
  const angles = useRef<number[]>([]);
  const animationState = useRef(entities.map(() => ({ animation: 'idle' as AnimTag, startedAt: 0 })));
  const rigs = useMemo(() => entities.map((entity) => createPoseRig(entity.player.id)), [entities]);
  const entityObject = useMemo(() => new THREE.Object3D(), []);
  const partObject = useMemo(() => new THREE.Object3D(), []);
  const worldMatrix = useMemo(() => new THREE.Matrix4(), []);
  const finalMatrix = useMemo(() => new THREE.Matrix4(), []);
  const color = useMemo(() => new THREE.Color(), []);
  const count = entities.length;

  useFrame((_, delta) => {
    const meshes = meshRefs.current;
    const requiredMeshes = ARTICULATED_PARTS.every((part) => meshes[part.key]) && meshes.eyes && meshes.mouth;
    if (!requiredMeshes) return;

    if (!colorsReady.current) {
      entities.forEach((entity, index) => {
        const team = entity.side === 'home' ? home : away;
        const appearance = getPlayerAppearance(entity.player.id);
        const jersey = entity.isGk ? '#e7a719' : team.color;
        const shorts = entity.isGk ? '#141a22' : team.color2;
        const socks = entity.isGk ? '#e7a719' : team.color;
        const assignments: [Exclude<ArticulatedPartKey, 'eyes' | 'mouth'>, string][] = [
          ['torso', jersey],
          ['shorts', shorts],
          ['head', appearance.skinColor],
          ['hair', appearance.hairColor],
          ['leftUpperArm', jersey],
          ['rightUpperArm', jersey],
          ['leftLowerArm', appearance.skinColor],
          ['rightLowerArm', appearance.skinColor],
          ['leftHand', appearance.skinColor],
          ['rightHand', appearance.skinColor],
          ['leftUpperLeg', shorts],
          ['rightUpperLeg', shorts],
          ['leftLowerLeg', socks],
          ['rightLowerLeg', socks],
          ['leftBoot', appearance.bootColor],
          ['rightBoot', appearance.bootColor],
        ];
        for (const [key, value] of assignments) {
          color.set(value);
          meshes[key]?.setColorAt(index, color);
        }
      });
      for (const part of ARTICULATED_PARTS) {
        const mesh = meshes[part.key];
        if (mesh?.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
      colorsReady.current = true;
    }

    const internals = readEngine(engine);
    const now = performance.now() / 1000;
    let activeIndex = -1;

    entities.forEach((entity, index) => {
      const target = pitchPosition(entity.pos);
      const speed = Math.hypot(entity.vel.x, entity.vel.y);
      const direction = speed > 0.05 ? entity.vel : entity.facing;
      const targetAngle = Math.atan2(direction.y, direction.x);
      angles.current[index] = dampAngle(angles.current[index] ?? targetAngle, targetAngle, 18, delta);
      if (internals.activeUserId === entity.id) activeIndex = index;

      const state = animationState.current[index];
      const nextAnimation = liveEntityAnimation(entity, internals);
      if (state.animation !== nextAnimation) {
        state.animation = nextAnimation;
        state.startedAt = now;
      }
      const technique = playerTechnique(entity.player.id);
      const animationTime = isActionAnimation(nextAnimation)
        ? (now - state.startedAt) * MATCH_ANIMATION_RATE
        : now * MATCH_ANIMATION_RATE * technique.tempo + technique.phase;
      applyAnimation(rigs[index].bones, nextAnimation, animationTime, technique.dominantFoot);
      rigs[index].rig.root.updateMatrixWorld(true);

      entityObject.position.set(target[0], target[1], target[2]);
      entityObject.rotation.set(0, angles.current[index], 0);
      entityObject.scale.setScalar(LIVE_PLAYER_SCALE);
      entityObject.updateMatrix();

      const appearance = getPlayerAppearance(entity.player.id);
      for (const part of ARTICULATED_PARTS) {
        partObject.position.set(...part.position);
        partObject.rotation.set(0, 0, 0);
        if (part.key === 'head') {
          const faceScale = appearance.faceShape === 'round'
            ? [1.02, 0.98, 1.02]
            : appearance.faceShape === 'oval'
              ? [0.92, 1.08, 0.94]
              : appearance.faceShape === 'wide'
                ? [1.09, 0.96, 1.03]
                : [0.95, 1.03, 0.91];
          partObject.scale.set(faceScale[0] * appearance.headScale, faceScale[1] * appearance.headScale, faceScale[2] * appearance.headScale);
        } else if (part.key === 'hair') {
          if (appearance.hairStyle === 'bald') partObject.scale.set(0, 0, 0);
          else if (appearance.hairStyle === 'fade') partObject.scale.set(0.98, 0.36, 0.94);
          else if (appearance.hairStyle === 'curls') partObject.scale.set(1.04, 0.66, 1);
          else if (appearance.hairStyle === 'mohawk') partObject.scale.set(0.72, 0.72, 0.64);
          else partObject.scale.set(0.96, 0.54, 0.93);
        } else {
          partObject.scale.set(1, 1, 1);
        }
        partObject.updateMatrix();
        worldMatrix.multiplyMatrices(entityObject.matrix, rigs[index].rig[part.bone].matrixWorld);
        finalMatrix.multiplyMatrices(worldMatrix, partObject.matrix);
        meshes[part.key]?.setMatrixAt(index, finalMatrix);
      }

      const eyeMesh = meshes.eyes;
      if (eyeMesh) {
        [-0.048, 0.048].forEach((x, eyeIndex) => {
          partObject.position.set(x, 0.018, 0.13);
          partObject.rotation.set(0, 0, 0);
          partObject.scale.set(1, 1.15, 0.45);
          partObject.updateMatrix();
          worldMatrix.multiplyMatrices(entityObject.matrix, rigs[index].rig.head.matrixWorld);
          finalMatrix.multiplyMatrices(worldMatrix, partObject.matrix);
          eyeMesh.setMatrixAt(index * 2 + eyeIndex, finalMatrix);
        });
      }
      partObject.position.set(0, -0.072, 0.126);
      partObject.rotation.set(0, 0, 0);
      partObject.scale.set(1.35, 0.34, 0.35);
      partObject.updateMatrix();
      worldMatrix.multiplyMatrices(entityObject.matrix, rigs[index].rig.head.matrixWorld);
      finalMatrix.multiplyMatrices(worldMatrix, partObject.matrix);
      meshes.mouth?.setMatrixAt(index, finalMatrix);
    });

    for (const part of ARTICULATED_PARTS) {
      if (meshes[part.key]) meshes[part.key]!.instanceMatrix.needsUpdate = true;
    }
    if (meshes.eyes) meshes.eyes.instanceMatrix.needsUpdate = true;
    if (meshes.mouth) meshes.mouth.instanceMatrix.needsUpdate = true;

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

  const setMesh = (key: ArticulatedPartKey) => (mesh: THREE.InstancedMesh | null) => {
    if (mesh) meshRefs.current[key] = mesh;
  };

  return (
    <group>
      <instancedMesh ref={setMesh('torso')} args={[undefined, undefined, count]} frustumCulled={false} castShadow={shadows}>
        <boxGeometry args={[0.42, 0.52, 0.22]} />
        <meshLambertMaterial color="#ffffff" />
      </instancedMesh>
      <instancedMesh ref={setMesh('shorts')} args={[undefined, undefined, count]} frustumCulled={false} castShadow={shadows}>
        <boxGeometry args={[0.36, 0.18, 0.23]} />
        <meshLambertMaterial color="#ffffff" />
      </instancedMesh>
      <instancedMesh ref={setMesh('head')} args={[undefined, undefined, count]} frustumCulled={false} castShadow={shadows}>
        <sphereGeometry args={[0.145, 10, 8]} />
        <meshLambertMaterial color="#ffffff" />
      </instancedMesh>
      <instancedMesh ref={setMesh('hair')} args={[undefined, undefined, count]} frustumCulled={false} castShadow={shadows}>
        <sphereGeometry args={[0.152, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.72]} />
        <meshLambertMaterial color="#ffffff" />
      </instancedMesh>
      {(['left', 'right'] as const).map((side) => (
        <group key={side}>
          <instancedMesh ref={setMesh(side === 'left' ? 'leftUpperArm' : 'rightUpperArm')} args={[undefined, undefined, count]} frustumCulled={false} castShadow={shadows}>
            <capsuleGeometry args={[0.055, 0.19, 5, 7]} />
            <meshLambertMaterial color="#ffffff" />
          </instancedMesh>
          <instancedMesh ref={setMesh(side === 'left' ? 'leftLowerArm' : 'rightLowerArm')} args={[undefined, undefined, count]} frustumCulled={false} castShadow={shadows}>
            <capsuleGeometry args={[0.044, 0.16, 5, 7]} />
            <meshLambertMaterial color="#ffffff" />
          </instancedMesh>
          <instancedMesh ref={setMesh(side === 'left' ? 'leftHand' : 'rightHand')} args={[undefined, undefined, count]} frustumCulled={false} castShadow={shadows}>
            <sphereGeometry args={[0.052, 7, 5]} />
            <meshLambertMaterial color="#ffffff" />
          </instancedMesh>
          <instancedMesh ref={setMesh(side === 'left' ? 'leftUpperLeg' : 'rightUpperLeg')} args={[undefined, undefined, count]} frustumCulled={false} castShadow={shadows}>
            <capsuleGeometry args={[0.066, 0.23, 5, 7]} />
            <meshLambertMaterial color="#ffffff" />
          </instancedMesh>
          <instancedMesh ref={setMesh(side === 'left' ? 'leftLowerLeg' : 'rightLowerLeg')} args={[undefined, undefined, count]} frustumCulled={false} castShadow={shadows}>
            <capsuleGeometry args={[0.052, 0.22, 5, 7]} />
            <meshLambertMaterial color="#ffffff" />
          </instancedMesh>
          <instancedMesh ref={setMesh(side === 'left' ? 'leftBoot' : 'rightBoot')} args={[undefined, undefined, count]} frustumCulled={false} castShadow={shadows}>
            <boxGeometry args={[0.115, 0.07, 0.24]} />
            <meshLambertMaterial color="#ffffff" />
          </instancedMesh>
        </group>
      ))}
      <instancedMesh ref={setMesh('eyes')} args={[undefined, undefined, count * 2]} frustumCulled={false}>
        <sphereGeometry args={[0.011, 6, 5]} />
        <meshBasicMaterial color="#101820" />
      </instancedMesh>
      <instancedMesh ref={setMesh('mouth')} args={[undefined, undefined, count]} frustumCulled={false}>
        <sphereGeometry args={[0.021, 7, 5]} />
        <meshBasicMaterial color="#572527" />
      </instancedMesh>
      <mesh ref={activeRingRef} rotation={[-Math.PI / 2, 0, 0]} renderOrder={6} visible={false}>
        <ringGeometry args={[0.095, 0.135, 24]} />
        <meshBasicMaterial color="#d8ff50" transparent opacity={0.92} depthWrite={false} side={THREE.DoubleSide} />
      </mesh>
    </group>
  );
}

function AnimatedLivePlayer({
  engine,
  entity,
  home,
  away,
  index,
  shadows,
}: {
  engine: MatchEngine;
  entity: Entity;
  home: Team;
  away: Team;
  index: number;
  shadows: boolean;
}) {
  const groupRef = useRef<THREE.Group>(null);
  const angleRef = useRef(Math.atan2(entity.facing.y, entity.facing.x));
  const animationRef = useRef<AnimTag>('idle');
  const highlightRef = useRef(false);
  const [animation, setAnimation] = useState<AnimTag>('idle');
  const [highlight, setHighlight] = useState(false);
  const team = entity.side === 'home' ? home : away;
  const number = Number(entity.player.id.replace(/\D/g, '').slice(-3)) || index + 1;

  useFrame((_, delta) => {
    const group = groupRef.current;
    if (!group) return;
    const internals = readEngine(engine);
    const target = pitchPosition(entity.pos);
    group.position.set(target[0], target[1], target[2]);

    const speed = Math.hypot(entity.vel.x, entity.vel.y);
    const direction = speed > 0.05 ? entity.vel : entity.facing;
    angleRef.current = dampAngle(angleRef.current, Math.atan2(direction.y, direction.x), 18, delta);
    group.rotation.y = angleRef.current;

    const nextAnimation = liveEntityAnimation(entity, internals);
    if (nextAnimation !== animationRef.current) {
      animationRef.current = nextAnimation;
      setAnimation(nextAnimation);
    }

    const nextHighlight = internals.activeUserId === entity.id;
    if (nextHighlight !== highlightRef.current) {
      highlightRef.current = nextHighlight;
      setHighlight(nextHighlight);
    }
  });

  return (
    <group ref={groupRef}>
      <PlayerModel
        teamId={team.id}
        playerId={entity.player.id}
        primaryColor={entity.isGk ? '#e7a719' : team.color}
        secondaryColor={entity.isGk ? '#141a22' : team.color2}
        number={number}
        isGK={entity.isGk}
        animation={animation}
        highlight={highlight}
        variant="match"
        scale={LIVE_PLAYER_SCALE}
        shadows={shadows}
      />
    </group>
  );
}

function AnimatedLivePlayers({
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
  return (
    <group>
      {entities.map((entity, index) => (
        <AnimatedLivePlayer
          key={entity.id}
          engine={engine}
          entity={entity}
          home={home}
          away={away}
          index={index}
          shadows={shadows}
        />
      ))}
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
        x: cameraRight.current.z * MATCH_PITCH_LENGTH,
        y: cameraRight.current.x * (68 / MATCH_PITCH_WIDTH),
      },
      screenUp: {
        x: cameraUp.current.z * MATCH_PITCH_LENGTH,
        y: cameraUp.current.x * (68 / MATCH_PITCH_WIDTH),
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
          <mesh position={[-4.15 - row * 0.08, 0, 0]}>
            <boxGeometry args={[0.42, 0.2, 12.7 + row * 0.2]} />
            <meshBasicMaterial color={row % 2 ? '#142030' : '#1b2b3d'} />
          </mesh>
          <mesh position={[4.15 + row * 0.08, 0, 0]}>
            <boxGeometry args={[0.42, 0.2, 12.7 + row * 0.2]} />
            <meshBasicMaterial color={row % 2 ? '#142030' : '#1b2b3d'} />
          </mesh>
        </group>
      ))}
      <mesh position={[0, -0.08, 0]} receiveShadow>
        <boxGeometry args={[9.8, 0.14, 13.6]} />
        <meshBasicMaterial color="#071019" />
      </mesh>
      {!compact && [-1, 1].flatMap((side) => [-1, 1].map((end) => (
        <group key={`${side}-${end}`} position={[side * 4.8, 2.5, end * 5.4]}>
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
      <fog attach="fog" args={['#071019', compact ? 18 : 13.5, compact ? 34 : 27]} />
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
      <Pitch3D width={MATCH_PITCH_WIDTH} length={MATCH_PITCH_LENGTH} showBall={false} unlit />
      <LiveUserGuides engine={props.engine} />
      {props.graphics === 'battery' ? (
        <LivePlayers
          engine={props.engine}
          entities={entities}
          home={props.home}
          away={props.away}
          shadows={renderShadows}
        />
      ) : props.graphics === 'ultra' ? (
        <AnimatedLivePlayers
          engine={props.engine}
          entities={entities}
          home={props.home}
          away={props.away}
          shadows={renderShadows}
        />
      ) : (
        <ArticulatedLivePlayers
          engine={props.engine}
          entities={entities}
          home={props.home}
          away={props.away}
          shadows={renderShadows}
        />
      )}
      <LiveBall engine={props.engine} />
    </>
  );
}

export function LiveMatch3D(props: LiveMatch3DProps) {
  const cameraPosition: [number, number, number] = props.cameraMode === 'tactical'
    ? [0, 11, 0.05]
    : props.cameraMode === 'dynamic'
      ? [4.4, 3.25, -4.9]
      : [5, 3.8, 1.65];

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
