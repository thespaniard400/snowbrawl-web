import { FighterSim } from './fighter';

export type SnowMenuWordId = 'SnowBrawl' | 'Story' | 'Versus' | 'Start';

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
 * Walk a kid onto STORY, VERSUS, or START (Practice) and jump (Space / A) — or click the word directly.
 */
export class SnowMenuSim {
  readonly words: SnowMenuWord[] = [
    {
      id: 'SnowBrawl',
      label: 'SNOWBRAWL',
      texFile: 'T_SnowText_SnowBrawl.webp',
      x: 0,
      z: 6.4,
      height: 2.5,
      aspect: 4.0,
      inkHalfW: 4.1,
      inkHalfH: 0.75,
      selectable: false,
    },
    {
      id: 'Story',
      label: 'STORY',
      texFile: 'T_SnowText_Story.webp',
      x: 0,
      z: 2.2,
      height: 1.9,
      aspect: 2.0,
      inkHalfW: 1.6,
      inkHalfH: 0.65,
      selectable: true,
    },
    {
      id: 'Versus',
      label: 'VERSUS',
      texFile: 'T_SnowText_Versus.webp',
      x: 0,
      z: -0.7,
      height: 1.9,
      aspect: 4.0,
      inkHalfW: 2.1,
      inkHalfH: 0.65,
      selectable: true,
    },
    {
      id: 'Start',
      label: 'PRACTICE',
      texFile: 'T_SnowText_Start.webp',
      x: 0,
      z: -3.6,
      height: 1.8,
      aspect: 2.0,
      inkHalfW: 1.4,
      inkHalfH: 0.62,
      selectable: true,
    },
  ];

  hoveredId: SnowMenuWordId | null = null;
  private wasGrounded = new Map<string, boolean>();
  private selectCooldown = 0;

  reset(): void {
    this.hoveredId = null;
    this.wasGrounded.clear();
    this.selectCooldown = 0.35;
  }

  private hitWord(w: SnowMenuWord, x: number, z: number): boolean {
    if (!w.selectable) return false;
    return Math.abs(x - w.x) <= w.inkHalfW && Math.abs(z - w.z) <= w.inkHalfH;
  }

  /** Updates hover glow and returns the word ID picked if a human jumped while standing on it. */
  step(dt: number, fighters: readonly FighterSim[]): SnowMenuWordId | null {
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

      const prevG = this.wasGrounded.get(f.id) ?? true;
      // Trigger on takeoff (just left ground via jump) while standing over a selectable word
      if (this.selectCooldown <= 0 && overWord && prevG && !f.grounded && f.vy > 1.5) {
        picked = overWord.id;
      }
      this.wasGrounded.set(f.id, f.grounded);
    }

    this.hoveredId = nextHover;
    return picked;
  }
}
