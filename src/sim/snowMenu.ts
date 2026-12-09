import { FighterInput, FighterSim } from './fighter';

export type SnowMenuWordId = 'SnowBrawl' | 'Story' | 'Versus' | 'HowToPlay' | 'Settings' | 'Invite';

export interface SnowMenuWord {
  id: SnowMenuWordId;
  label: string;
  texFile: string;
  x: number;
  z: number;
  height: number;
  aspect: number;
  inkHalfW: number;
  inkHalfH: number;
  selectable: boolean;
}

/**
 * Pure-TS front-end Snow Start Menu (port of ASnowMenu).
 * Walk a kid onto STORY, VERSUS, HOW TO PLAY, or SETTINGS and press Throw (LMB / RT).
 */
export class SnowMenuSim {
  readonly words: SnowMenuWord[] = [
    {
      id: 'SnowBrawl',
      label: 'SNOWBRAWL',
      texFile: 'T_SnowText_SnowBrawl.webp',
      x: 0,
      z: 9.25,
      height: 5.9,
      aspect: 4.0,
      inkHalfW: 10.6,
      inkHalfH: 1.85,
      selectable: false,
    },
    {
      id: 'Story',
      label: 'STORY',
      texFile: 'T_SnowText_Story.webp',
      x: 0,
      z: 3.55,
      height: 3.75,
      aspect: 2.0,
      inkHalfW: 3.3,
      inkHalfH: 1.08,
      selectable: true,
    },
    {
      id: 'Versus',
      label: 'VERSUS',
      texFile: 'T_SnowText_Versus.webp',
      x: 0,
      z: 0.5,
      height: 3.75,
      aspect: 3.0,
      inkHalfW: 4.7,
      inkHalfH: 1.08,
      selectable: true,
    },
    {
      id: 'HowToPlay',
      label: 'HOW TO PLAY',
      texFile: 'T_SnowText_HowToPlay.webp',
      x: 0,
      z: -2.55,
      height: 3.75,
      aspect: 4.5,
      inkHalfW: 7.3,
      inkHalfH: 1.08,
      selectable: true,
    },
    {
      id: 'Settings',
      label: 'SETTINGS',
      texFile: 'T_SnowText_Settings.webp',
      x: 0,
      z: -5.6,
      height: 3.75,
      aspect: 3.5,
      inkHalfW: 5.7,
      inkHalfH: 1.08,
      selectable: true,
    },
    {
      id: 'Invite',
      label: 'INVITE / HOST',
      texFile: 'T_SnowText_InviteHost.webp',
      x: -7.1,
      z: -9.85,
      height: 2.15,
      aspect: 4.5,
      inkHalfW: 4.35,
      inkHalfH: 0.85,
      selectable: true,
    },
  ];

  hoveredId: SnowMenuWordId | null = null;
  private wasThrowHeld = new Map<string, boolean>();
  private selectCooldown = 0;

  reset(): void {
    this.hoveredId = null;
    this.wasThrowHeld.clear();
    this.selectCooldown = 0.35;
  }

  private hitWord(w: SnowMenuWord, x: number, z: number): boolean {
    if (!w.selectable) return false;
    return Math.abs(x - w.x) <= w.inkHalfW && Math.abs(z - w.z) <= w.inkHalfH;
  }

  findWordAt(x: number, z: number): SnowMenuWordId | null {
    for (const w of this.words) {
      if (this.hitWord(w, x, z)) return w.id;
    }
    return null;
  }

  /** Updates hover glow and returns the word ID picked if a human pressed Throw while standing on it. */
  step(dt: number, fighters: readonly FighterSim[], humanInputs: Record<string, FighterInput>): SnowMenuWordId | null {
    if (this.selectCooldown > 0) {
      this.selectCooldown -= dt;
    }

    let nextHover: SnowMenuWordId | null = null;
    let picked: SnowMenuWordId | null = null;

    for (const f of fighters) {
      if (!f.isHuman) continue;
      let overWord: SnowMenuWord | null = null;
      for (const w of this.words) {
        if (this.hitWord(w, f.x, f.z)) {
          overWord = w;
          break;
        }
      }
      if (overWord && !nextHover) {
        nextHover = overWord.id;
      }

      const inp = humanInputs[f.id] ?? (f.id !== 'p1' ? humanInputs['p2'] : undefined);
      const throwNow = Boolean(inp?.throwHeld && !inp?.rollHeld && !f.rolling);
      const prevThrow = this.wasThrowHeld.get(f.id) ?? false;

      // Trigger on Throw press while standing over a selectable word
      if (this.selectCooldown <= 0 && overWord && throwNow && !prevThrow) {
        picked = overWord.id;
      }
      this.wasThrowHeld.set(f.id, throwNow);
    }

    this.hoveredId = nextHover;
    return picked;
  }
}
