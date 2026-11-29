import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ACHIEVEMENTS, type AchievementDefinition } from '../src/achievements.ts';

const defaultPrivatePath = fileURLToPath(new URL('../private/achievements.json', import.meta.url));
const expectedIds = new Set(ACHIEVEMENTS.map((entry) => entry.id));

function parseDefinitions(value: unknown): readonly AchievementDefinition[] {
  if (!Array.isArray(value) || value.length !== expectedIds.size) throw Error('Invalid achievement definitions');
  const seen = new Set<number>();
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw Error('Invalid achievement definitions');
    const entry = item as Record<string, unknown>;
    if (
      typeof entry.id !== 'number' ||
      !expectedIds.has(entry.id as AchievementDefinition['id']) ||
      seen.has(entry.id) ||
      typeof entry.name !== 'string' ||
      !entry.name.trim() ||
      typeof entry.description !== 'string' ||
      !entry.description.trim() ||
      (entry.unlockedDescription !== undefined &&
        (typeof entry.unlockedDescription !== 'string' || !entry.unlockedDescription.trim())) ||
      !['bronze', 'silver', 'gold'].includes(entry.medal as string)
    )
      throw Error('Invalid achievement definitions');
    seen.add(entry.id);
  }
  return value.map((item) => {
    const entry = item as AchievementDefinition;
    return {
      id: entry.id,
      name: entry.name,
      description: entry.description,
      medal: entry.medal,
      ...(entry.unlockedDescription === undefined ? {} : { unlockedDescription: entry.unlockedDescription }),
    };
  });
}

export function loadAchievementDefinitions(
  command: 'serve' | 'build',
  privatePath = defaultPrivatePath,
): readonly AchievementDefinition[] {
  const encoded = process.env.BROWSERTOOL_ACHIEVEMENTS_BASE64;
  if (encoded !== undefined) {
    try {
      if (!encoded || Buffer.from(encoded, 'base64').toString('base64') !== encoded)
        throw Error('Invalid achievement definitions');
      return parseDefinitions(JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')));
    } catch {
      throw Error('Invalid BROWSERTOOL_ACHIEVEMENTS_BASE64');
    }
  }
  if (existsSync(privatePath)) {
    try {
      return parseDefinitions(JSON.parse(readFileSync(privatePath, 'utf8')));
    } catch {
      throw Error('Invalid private achievement definitions');
    }
  }
  if (command === 'build') throw Error('Real achievement definitions are required for production builds');
  return ACHIEVEMENTS;
}
