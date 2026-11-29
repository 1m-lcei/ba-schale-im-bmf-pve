import type { AchievementId } from './achievements';

export type Achievements = Record<AchievementId, boolean> & {
  winStreak: number;
};

export const achievementStorageKey = 'ba-soukessan-duel-achievements-v1';
const emptyAchievements = (): Achievements => ({
  1: false,
  2: false,
  3: false,
  4: false,
  5: false,
  6: false,
  winStreak: 0,
});

// shortcut: this checksum deters casual edits; use server validation if achievements ever carry rewards.
function achievementChecksum(payload: string): string {
  let hash = 0x811c9dc5;
  for (const character of `${achievementStorageKey}:${payload}`)
    hash = Math.imul(hash ^ character.charCodeAt(0), 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function encodeAchievements(achievements: Achievements): string {
  const payload = btoa(JSON.stringify(achievements));
  return `${payload}.${achievementChecksum(payload)}`;
}

export function decodeAchievements(raw: unknown): Achievements {
  try {
    const parts = typeof raw === 'string' ? raw.split('.') : [];
    if (parts?.length !== 2 || parts[1] !== achievementChecksum(parts[0])) return emptyAchievements();
    const value: unknown = JSON.parse(atob(parts[0]));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return emptyAchievements();
    const saved = value as Record<string, unknown>;
    if (typeof saved.winStreak !== 'number' || !Number.isSafeInteger(saved.winStreak) || saved.winStreak < 0)
      return emptyAchievements();
    const achievements = emptyAchievements();
    for (const id of [1, 2, 3, 4, 5, 6] as const) {
      if (typeof saved[id] !== 'boolean') return emptyAchievements();
      achievements[id] = saved[id];
    }
    achievements.winStreak = saved.winStreak;
    return achievements;
  } catch {
    return emptyAchievements();
  }
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(achievementStorageKey, 1);
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Achievement database upgrade blocked'));
    };
    request.onupgradeneeded = () => {
      request.result.createObjectStore('achievements');
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
  });
}

type Settlement = 'win' | 'loss' | 'draw';
function applyAwards(current: Achievements, ids: AchievementId[], result?: Settlement) {
  const previousStreak = current.winStreak;
  if (result) current.winStreak = result === 'win' ? Math.min(previousStreak + 1, Number.MAX_SAFE_INTEGER) : 0;
  const earned = ids.filter((id) => !current[id]);
  if (result === 'win' && current.winStreak >= 2 && !current[6]) earned.push(6);
  for (const id of earned) current[id] = true;
  return { current, earned, changed: earned.length > 0 || previousStreak !== current.winStreak };
}

export class AchievementStore {
  #current?: Achievements;
  #sessionOnly: boolean;
  #pending: Promise<unknown> = Promise.resolve();

  constructor(initial?: Achievements) {
    this.#current = initial && { ...initial };
    this.#sessionOnly = initial !== undefined;
  }

  get snapshot(): Achievements {
    return { ...(this.#current ?? emptyAchievements()) };
  }

  async read(): Promise<Achievements> {
    await this.record([]);
    return this.snapshot;
  }

  record(ids: AchievementId[], result?: Settlement): Promise<AchievementId[]> {
    // Keep in-flight operations ordered if a failed transaction moves this tab into memory.
    const pending = this.#pending.then(() => this.#update(ids, result));
    this.#pending = pending;
    return pending;
  }

  async #update(ids: AchievementId[], result?: Settlement): Promise<AchievementId[]> {
    if (!this.#sessionOnly) {
      let previous: Achievements | undefined;
      let db: IDBDatabase | undefined;
      try {
        db = await openDatabase();
        const transaction = db.transaction('achievements', ids.length || result ? 'readwrite' : 'readonly');
        const update = await new Promise<ReturnType<typeof applyAwards>>((resolve, reject) => {
          const records = transaction.objectStore('achievements');
          const read = records.get(0);
          transaction.onabort = () => reject(transaction.error);
          read.onsuccess = () => {
            previous = decodeAchievements(read.result);
            const update = applyAwards({ ...previous }, ids, result);
            if (update.changed) records.put(encodeAchievements(update.current), 0);
            transaction.oncomplete = () => resolve(update);
          };
        });
        this.#current = update.current;
        return update.earned;
      } catch {
        this.#current = previous ?? this.#current;
        this.#sessionOnly = true;
      } finally {
        db?.close();
      }
    }
    const update = applyAwards(this.snapshot, ids, result);
    this.#current = update.current;
    return update.earned;
  }
}

export const achievementStore = new AchievementStore();
