import type { SimEvent } from './fighter';
import type { SnowEditOp } from './snowField';

export const PUBLIC_ROOM = 'public';
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const MAX_ROOM_PLAYERS = 6;
export const MAX_TEAM_HUMANS = 3;

export type OnlinePhase = 'lobby' | 'playing' | 'round_over' | 'match_over';
export type OnlineMatchMode = 'story' | 'versus';

export function normalizeRoomCode(raw: string | null | undefined): string | null {
  const s = (raw ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!s) return null;
  if (s === PUBLIC_ROOM) return PUBLIC_ROOM;
  if (s.length >= 4 && s.length <= 16) return s;
  return null;
}

export function cleanPlayerName(raw: string | null | undefined): string {
  const s = (raw ?? '').replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 14);
  return s || 'Kid';
}

export interface NetPlayerInfo {
  id: string;
  name: string;
  team: 0 | 1;
  fighterId: string;
  ready: boolean;
  vote: OnlineMatchMode | null;
  ack: number;
}

export interface NetFighterSnap {
  id: string;
  t: number; // team 0=Red, 1=Blue
  h: 0 | 1; // isHuman
  x: number;
  y: number;
  z: number;
  yw: number; // yaw
  ay: number; // aimYaw
  vx: number;
  vy: number;
  vz: number;
  gd: 0 | 1; // grounded
  ht: number; // hitsTaken
  am: number; // snowballs
  pk: number; // packProgress 0..1
  rl: number; // rollRadius
  rs: number; // rollSpinRad
  rw: number; // rollWobbleTime
  bd: 0 | 1; // building
  st: number; // stunLeft
  ko: 0 | 1; // knockedOut
  fy: number; // fallYaw
  hf: number; // hitFlashLeft
  cb: number | null; // capturedByBoulderId
  cs: number; // captureSlot
  cl: 0 | 1; // celebrating
  wu: 0 | 1; // isWindingUp
  cg: number; // throwCharge 0..1
  tc: number; // throwCount
  pc: number; // packStartCounter
  lw: 0 | 1; // lastThrowWasWoundUp
  ar?: number; // encoded index into FIGHTER_ARCHETYPES (0=kid, 1=snowman, 2=frosty, ...)
  tv?: number; // textureVariant swap index
  hm?: number; // hitsToKnockout
  ye?: 0 | 1; // yeti eating
  yet?: number; // yetiEatTimer
  eb?: 0 | 1; // eatenByYeti
  eo?: 0 | 1; // eatenOut
  es?: number; // eatenShrink
}

export interface NetBallSnap {
  id: number;
  o: string;
  t: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
}

export interface NetBoulderSnap {
  id: number;
  o: string;
  t: number;
  x: number;
  y: number;
  z: number;
  dx: number;
  dz: number;
  r: number;
  sr: number;
}

export interface NetWorldSnap {
  seq: number;
  phaseSeq: number;
  matchSeq: number;
  room: string;
  isPublic: boolean;
  hostId: string | null;
  phase: OnlinePhase;
  matchMode: OnlineMatchMode;
  round: number;
  wins: [number, number];
  timeLeft: number;
  lastWinner: -1 | 0 | 1;
  tod: number;
  countdown: number | null;
  roomElapsed: number;
  players: NetPlayerInfo[];
  fighters: NetFighterSnap[];
  balls: NetBallSnap[];
  boulders: NetBoulderSnap[];
  snowOps?: SnowEditOp[];
  events?: SimEvent[];
}

export type ClientMsg =
  | {
      t: 'i';
      seq: number;
      mx: number;
      mz: number;
      ay: number;
      ha: boolean;
      ti: number;
      jp: boolean;
      th: boolean;
      rh: boolean;
      ph: boolean;
      bh: boolean;
    }
  | { t: 'team'; team: 0 | 1 }
  | { t: 'ready'; ready: boolean }
  | { t: 'vote'; mode: OnlineMatchMode | null }
  | { t: 'start'; mode?: OnlineMatchMode }
  | { t: 'lobby' }
  | { t: 'return_to_menu' }
  | { t: 'rematch' }
  | { t: 'name'; name: string }
  | { t: 'ping'; c: number };

export interface NetRoomStateMsg {
  t: 'room_state';
  phaseSeq: number;
  matchSeq: number;
  phase: OnlinePhase;
  matchMode: OnlineMatchMode;
  hostId: string | null;
  countdown: number | null;
  round: number;
  tod: number;
}

export type ServerMsg =
  | {
      t: 'welcome';
      playerId: string;
      room: string;
      isPublic: boolean;
      hostId: string | null;
      snowOps: SnowEditOp[];
      snap: NetWorldSnap;
    }
  | NetRoomStateMsg
  | { t: 'snap'; snap: NetWorldSnap }
  | { t: 'snow_full'; ops: SnowEditOp[] }
  | { t: 'pong'; c: number; s: number }
  | { t: 'error'; code: string; message: string };
