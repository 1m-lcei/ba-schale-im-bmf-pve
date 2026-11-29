import type { Page } from 'playwright';
import { achievementStorageKey, type Achievements } from '../src/achievement-storage';

export async function readAchievements(page: Page): Promise<Achievements> {
  return page.evaluate(async () => {
    const moduleUrl = '/src/achievement-storage.ts';
    const { achievementStore } = await import(/* @vite-ignore */ moduleUrl);
    return achievementStore.read();
  });
}

export async function storedAchievementRecord(page: Page, replacement?: string | null): Promise<string | undefined> {
  return page.evaluate(
    ({ key, replacement }) =>
      new Promise<string | undefined>((resolve, reject) => {
        const open = indexedDB.open(key, 1);
        open.onupgradeneeded = () => open.result.createObjectStore('achievements');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('achievements', replacement === undefined ? 'readonly' : 'readwrite');
          const store = tx.objectStore('achievements');
          const read = store.get(0);
          if (replacement === null) store.delete(0);
          else if (replacement !== undefined) store.put(replacement, 0);
          tx.oncomplete = () => resolve(read.result);
          tx.onabort = () => reject(tx.error);
          db.close();
        };
      }),
    { key: achievementStorageKey, replacement },
  );
}
