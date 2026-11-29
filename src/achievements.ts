export type AchievementId = 1 | 2 | 3 | 4 | 5 | 6;
export type AchievementDefinition = {
  id: AchievementId;
  name: string;
  medal: 'bronze' | 'silver' | 'gold';
  description: string;
  unlockedDescription?: string;
};

// Local fallback for a clone without the private definition. Real labels are supplied outside Git.
export const ACHIEVEMENTS: readonly AchievementDefinition[] = [
  { id: 1, name: 'Sample 1', medal: 'bronze', description: 'Sample description 1' },
  { id: 2, name: 'Sample 2', medal: 'bronze', description: 'Sample description 2' },
  { id: 3, name: 'Sample 3', medal: 'bronze', description: 'Sample description 3' },
  { id: 4, name: 'Sample 4', medal: 'bronze', description: 'Sample description 4' },
  { id: 5, name: 'Sample 5', medal: 'bronze', description: 'Sample description 5' },
  { id: 6, name: 'Sample 6', medal: 'bronze', description: 'Sample description 6' },
];
