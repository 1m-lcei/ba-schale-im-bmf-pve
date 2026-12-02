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
function applyAwards(current: Achievements, ids: AchievementId[], result?: Settlement, confirmStreak = true) {
  const previousStreak = current.winStreak;
  if (result) current.winStreak = result === 'win' ? Math.min(previousStreak + 1, Number.MAX_SAFE_INTEGER) : 0;
  const earned = ids.filter((id) => !current[id]);
  if (confirmStreak && result === 'win' && current.winStreak >= 2 && !current[6]) earned.push(6);
  for (const id of earned) current[id] = true;
  return { current, earned, changed: earned.length > 0 || previousStreak !== current.winStreak };
}

export class AchievementStore {
  #current?: Achievements;
  #sessionOnly: boolean;
  #pending: Promise<unknown> = Promise.resolve();
  #unsaved: { ids: AchievementId[]; result?: Settlement }[] = [];
  onUpdate?: (earned: AchievementId[], committed: boolean) => void;

  constructor(initial?: Achievements) {
    this.#current = initial && { ...initial };
    this.#sessionOnly = initial !== undefined;
  }

  get snapshot(): Achievements {
    return { ...(this.#current ?? emptyAchievements()) };
  }

  get hasUnsavedChanges(): boolean {
    return this.#unsaved.length > 0;
  }

  async read(): Promise<Achievements> {
    await this.record([]);
    return this.snapshot;
  }

  record(ids: AchievementId[], result?: Settlement): Promise<AchievementId[]> {
    // Replay operations from this tab in the order they were recorded.
    const pending = this.#pending.then(() => this.#update(ids, result));
    this.#pending = pending;
    return pending.then(({ earned, recovered, committed }) => {
      this.onUpdate?.([...recovered, ...earned], committed);
      return earned;
    });
  }

  async #update(ids: AchievementId[], result?: Settlement) {
    let update: ReturnType<typeof applyAwards> | undefined;
    const recovered: AchievementId[] = [];
    if (!this.#sessionOnly) {
      let previous: Achievements | undefined;
      let db: IDBDatabase | undefined;
      try {
        db = await openDatabase();
        const writing = this.hasUnsavedChanges || ids.length || result;
        const transaction = db.transaction('achievements', writing ? 'readwrite' : 'readonly');
        update = await new Promise<ReturnType<typeof applyAwards>>((resolve, reject) => {
          const records = transaction.objectStore('achievements');
          const read = records.get(0);
          transaction.onabort = () => reject(transaction.error);
          read.onsuccess = () => {
            previous = decodeAchievements(read.result);
            const current = { ...previous };
            let changed = false;
            for (const pending of this.#unsaved) {
              const replay = applyAwards(current, pending.ids, pending.result);
              changed ||= replay.changed;
              recovered.push(...replay.earned.filter((id) => !this.#current?.[id]));
            }
            const update = applyAwards(current, ids, result);
            update.changed ||= changed;
            if (update.changed) records.put(encodeAchievements(update.current), 0);
            transaction.oncomplete = () => resolve(update);
          };
        });
        this.#unsaved.length = 0;
      } catch {
        recovered.length = 0;
        if (previous && !this.hasUnsavedChanges) this.#current = previous;
      } finally {
        db?.close();
      }
    }
    const committed = update?.changed ?? false;
    if (!update) {
      // The saved streak can change in another tab before the first pending win is committed.
      const confirmStreak = this.#sessionOnly || this.#unsaved.some((operation) => operation.result);
      update = applyAwards(this.snapshot, ids, result, confirmStreak);
      if (!this.#sessionOnly && (update.earned.length || result)) this.#unsaved.push({ ids: [...ids], result });
    }
    this.#current = update.current;
    return { earned: update.earned, recovered, committed };
  }
}

export const achievementStore = new AchievementStore();
