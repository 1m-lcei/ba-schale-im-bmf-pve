export type Preset = {
  id: string;
  strategy: 'L08' | 'G10';
  kinds: readonly { width: number; height: number; count: number }[];
  area: number;
  itemCount: number;
};
export const STRATEGY_NAMES = { L08: '二手節約戦略', G10: '適応市松模様戦略' } as const;
export const PRESETS: readonly Preset[] = [
  {
    id: 'PS09',
    strategy: 'L08',
    kinds: [
      {
        width: 3,
        height: 2,
        count: 1,
      },
      {
        width: 3,
        height: 1,
        count: 5,
      },
      {
        width: 2,
        height: 1,
        count: 2,
      },
    ],
    area: 25,
    itemCount: 8,
  },
  {
    id: 'PS11',
    strategy: 'L08',
    kinds: [
      {
        width: 3,
        height: 2,
        count: 2,
      },
      {
        width: 3,
        height: 1,
        count: 5,
      },
      {
        width: 2,
        height: 1,
        count: 2,
      },
    ],
    area: 31,
    itemCount: 9,
  },
  {
    id: 'PS17',
    strategy: 'L08',
    kinds: [
      {
        width: 2,
        height: 1,
        count: 6,
      },
      {
        width: 3,
        height: 1,
        count: 4,
      },
      {
        width: 4,
        height: 1,
        count: 2,
      },
    ],
    area: 32,
    itemCount: 12,
  },
  {
    id: 'PS18',
    strategy: 'L08',
    kinds: [
      {
        width: 2,
        height: 1,
        count: 7,
      },
      {
        width: 3,
        height: 1,
        count: 3,
      },
      {
        width: 4,
        height: 1,
        count: 2,
      },
    ],
    area: 31,
    itemCount: 12,
  },
  {
    id: 'PS20',
    strategy: 'G10',
    kinds: [
      {
        width: 2,
        height: 1,
        count: 3,
      },
      {
        width: 2,
        height: 2,
        count: 4,
      },
      {
        width: 4,
        height: 2,
        count: 1,
      },
    ],
    area: 30,
    itemCount: 8,
  },
];
export const DEFAULT_PRESET = getPreset('PS20');
export function getPreset(id: string): Preset {
  const preset = PRESETS.find((preset) => preset.id === id);
  if (!preset) throw new Error(`Unknown preset: ${id}`);
  return preset;
}
