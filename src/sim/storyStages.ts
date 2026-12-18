import { FighterArchetype } from './fighter';

export type StoryStageId = 'kids' | 'frosty' | 'carolers' | 'santa' | 'yeti';

export interface StoryEnemySlotSpec {
  archetype: FighterArchetype;
  variant?: number;
  zOffset?: number;
}

export interface StoryStageDef {
  id: StoryStageId;
  index: number;
  stageNumber: number;
  shortLabel: string;
  title: string;
  enemyTeamName: string;
  enemyWinName: string;
  startTod: number;
  enemies: readonly StoryEnemySlotSpec[];
}

export const STORY_STAGES: readonly StoryStageDef[] = [
  {
    id: 'kids',
    index: 0,
    stageNumber: 1,
    shortLabel: '1: Kids',
    title: 'Neighborhood Brawl',
    enemyTeamName: 'Blue',
    enemyWinName: 'BLUE TEAM',
    startTod: 0,
    enemies: [{ archetype: 'kid' }, { archetype: 'kid' }, { archetype: 'kid' }],
  },
  {
    id: 'frosty',
    index: 1,
    stageNumber: 2,
    shortLabel: '2: Frosty',
    title: "Frosty's Crew",
    enemyTeamName: 'Frosty',
    enemyWinName: "FROSTY'S CREW",
    startTod: 1,
    enemies: [{ archetype: 'frosty' }, { archetype: 'snowman' }, { archetype: 'snowman' }],
  },
  {
    id: 'carolers',
    index: 2,
    stageNumber: 3,
    shortLabel: '3: Carolers',
    title: 'Troupe of Carolers',
    enemyTeamName: 'Carolers',
    enemyWinName: 'CAROLER TROUPE',
    startTod: 1,
    enemies: [
      { archetype: 'caroler_woman', variant: 0 },
      { archetype: 'caroler_man', variant: 1 },
      { archetype: 'caroler_woman', variant: 2 },
    ],
  },
  {
    id: 'santa',
    index: 3,
    stageNumber: 4,
    shortLabel: '4: Santa',
    title: 'Santa & Elves',
    enemyTeamName: 'Santa',
    enemyWinName: "SANTA'S CREW",
    startTod: 2,
    enemies: [{ archetype: 'santa' }, { archetype: 'elf_green' }, { archetype: 'elf_red' }],
  },
  {
    id: 'yeti',
    index: 4,
    stageNumber: 5,
    shortLabel: '5: Yeti',
    title: 'SkiFree Monster',
    enemyTeamName: 'Yeti',
    enemyWinName: 'THE YETI',
    startTod: 2,
    enemies: [{ archetype: 'yeti' }],
  },
];

export function resolveStoryStage(raw: string | number | null | undefined): StoryStageDef | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    const byNum = STORY_STAGES.find((s) => s.stageNumber === Math.trunc(raw));
    if (byNum) return byNum;
    return null;
  }
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  const byId = STORY_STAGES.find((s) => s.id === trimmed);
  if (byId) return byId;
  const num = Number(trimmed);
  if (Number.isInteger(num)) {
    return STORY_STAGES.find((s) => s.stageNumber === num) ?? null;
  }
  return null;
}
