import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AchievementStore,
  decodeAchievements,
  encodeAchievements,
  type Achievements,
} from '../src/achievement-storage';
import { Game } from '../src/game';
import type { Board, PublicState } from '../src/model';
import { getPreset } from '../src/presets';
const presetB = getPreset('PS20');

const board: Board = [
  { kind: 0, cells: [0, 1] },
  { kind: 0, cells: [2, 3] },
  { kind: 0, cells: [4, 5] },
  { kind: 1, cells: [9, 10, 18, 19] },
  { kind: 1, cells: [11, 12, 20, 21] },
  { kind: 1, cells: [13, 14, 22, 23] },
  { kind: 1, cells: [15, 16, 24, 25] },
  { kind: 2, cells: [27, 28, 29, 30, 36, 37, 38, 39] },
];
const occupied = board.flatMap((item) => item.cells);
const empty = Array.from({ length: 45 }, (_, cell) => cell).filter((cell) => !occupied.includes(cell));
const awards: Achievements = {
  1: false,
  2: false,
  3: false,
  4: false,
  5: false,
  6: false,
  winStreak: 0,
};
const newDuel = (initial = awards) => new Game(board, presetB, new AchievementStore(initial));
const chooseOccupied = (state: PublicState) => {
  const cell = occupied.find((candidate) => !state.opened.includes(candidate));
  assert.ok(cell !== undefined);
  return cell;
};
const chooseEmptyFirst = (state: PublicState) => {
  const cell = [...empty, ...occupied].find((candidate) => !state.opened.includes(candidate));
  assert.ok(cell !== undefined);
  return cell;
};

test('same-round completion is a draw, with one opening per side per round', async () => {
  const game = newDuel();
  assert.throws(() => game.reveal());
  for (const cell of occupied) await game.open(cell, chooseOccupied);
  assert.equal(game.result, 'draw');
  assert.equal(game.round, 30);
  assert.equal(game.player.openings, 30);
  assert.equal(game.cpu.openings, 30);
  assert.deepEqual(game.achievements, { ...awards, 1: true });
  await assert.rejects(game.continueAfterLoss(6));
});

test('CPU gets only its own public state; a win resolves after its same-round opening', async () => {
  const game = newDuel();
  for (const cell of occupied) {
    await game.open(cell, (state) => {
      assert.deepEqual(state, { opened: game.cpu.opened, items: game.cpu.items });
      assert.notStrictEqual(state.opened, game.cpu.opened);
      return chooseEmptyFirst(state);
    });
  }
  assert.equal(game.result, 'win');
  assert.equal(game.round, 30);
  assert.equal(game.cpu.openings, 30);
  assert.equal(game.cpu.finished, false);
  assert.equal(game.achievements[3], true);
  assert.equal(game.achievements[5], false);
  const revealed = game.reveal();
  revealed[0].cells[0] = 44;
  assert.equal(game.reveal()[0].cells[0], 0);
});

test('one-move win requires 29 CPU item cells after the deciding CPU opening', async () => {
  for (const emptyFirst of [1, 2]) {
    const game = newDuel();
    const decide = (state: PublicState) => {
      const cell = [...empty.slice(0, emptyFirst), ...occupied].find((candidate) => !state.opened.includes(candidate));
      assert.ok(cell !== undefined);
      return cell;
    };
    for (const cell of occupied.slice(0, 29)) await game.open(cell, decide);
    assert.equal(game.result, 'playing');
    assert.equal(game.achievements[5], false);
    await game.open(occupied[29], decide);
    assert.equal(game.result, 'win');
    assert.equal(
      game.cpu.items.flatMap((item) => item.cells).filter((cell) => game.cpu.opened.includes(cell)).length,
      30 - emptyFirst,
    );
    assert.equal(game.achievements[5], emptyFirst === 1);
  }
});

test('loss freezes CPU and result while the player clears the same board', async () => {
  const game = newDuel({ ...awards, winStreak: 2 });
  for (const cell of [empty[0], ...occupied.slice(0, 29)]) await game.open(cell, chooseOccupied);
  assert.equal(game.result, 'loss');
  assert.equal(game.cpu.openings, 30);
  assert.equal(game.achievements.winStreak, 0);
  assert.equal(game.achievements[5], false);
  await game.continueAfterLoss(occupied[29]);
  assert.equal(game.player.openings, 31);
  assert.equal(game.player.finished, true);
  assert.equal(game.cpu.openings, 30);
  assert.equal(game.result, 'loss');
  assert.equal(game.achievements[5], false);
  assert.equal(game.achievements[4], true);
});

test('opening 32 does not earn the 31-opening achievement', async () => {
  const game = newDuel();
  for (const cell of [...empty.slice(0, 2), ...occupied.slice(0, 28)]) await game.open(cell, chooseOccupied);
  assert.equal(game.result, 'loss');
  await game.continueAfterLoss(occupied[28]);
  await game.continueAfterLoss(occupied[29]);
  assert.equal(game.player.openings, 32);
  assert.equal(game.achievements[4], false);
});

test('exactly 31 openings earn the achievement during a duel', async () => {
  for (const misses of [0, 1, 2]) {
    const game = newDuel();
    for (const cell of [...empty.slice(0, misses), ...occupied]) await game.open(cell, chooseEmptyFirst);
    assert.equal(game.result, 'win');
    assert.equal(game.player.openings, 30 + misses);
    assert.equal(game.achievements[4], misses === 1);
  }
});

test('two wins unlock gold; a draw resets the streak without removing the medal', async () => {
  const store = new AchievementStore(awards);
  for (let duel = 1; duel <= 3; duel++) {
    const game = new Game(board, presetB, store);
    for (const cell of occupied) await game.open(cell, chooseEmptyFirst);
    const previous = game.achievements;
    assert.equal(previous.winStreak, duel);
    assert.equal(previous[6], duel >= 2);
  }
  const draw = new Game(board, presetB, store);
  for (const cell of occupied) await draw.open(cell, chooseOccupied);
  assert.equal(draw.achievements.winStreak, 0);
  assert.equal(draw.achievements[6], true);
  assert.equal(draw.achievements[5], false);
});

test('a win started before a loss uses the streak at settlement', async () => {
  const store = new AchievementStore({ ...awards, winStreak: 1 });
  const win = new Game(board, presetB, store);
  const loss = new Game(board, presetB, store);
  for (const cell of occupied.slice(0, -1)) await win.open(cell, chooseEmptyFirst);
  for (const cell of [empty[0], ...occupied.slice(0, -1)]) await loss.open(cell, chooseOccupied);
  assert.equal(loss.result, 'loss');
  assert.equal(store.snapshot.winStreak, 0);
  await win.open(occupied[occupied.length - 1], chooseEmptyFirst);
  assert.equal(win.result, 'win');
  assert.equal(store.snapshot.winStreak, 1);
  assert.equal(store.snapshot[6], false);
});

test('invalid and concurrent CPU decisions do not commit partial rounds', async () => {
  const game = newDuel();
  await assert.rejects(game.open(0, () => 45));
  assert.equal(game.round, 0);
  assert.deepEqual(game.player.opened, []);
  let release!: (cell: number) => void;
  const pending = game.open(
    0,
    () =>
      new Promise<number>((resolve) => {
        release = resolve;
      }),
  );
  await assert.rejects(game.open(1, chooseOccupied));
  release(0);
  await pending;
  assert.equal(game.round, 1);
  assert.deepEqual(game.player.opened, [0]);
  assert.deepEqual(game.cpu.opened, [0]);
  await game.open(1, chooseOccupied);
  await game.open(2, (state) => {
    state.opened.push(44);
    state.items[0].cells[0] = 44;
    return 2;
  });
  assert.deepEqual(game.cpu.opened, [0, 1, 2]);
  assert.deepEqual(game.cpu.items[0].cells, [0, 1]);
});

test('the board is fixed and cloned at construction', async () => {
  const input = board.map((item) => ({ kind: item.kind, cells: [...item.cells] }));
  const store = new AchievementStore(awards);
  const game = new Game(input, presetB, store);
  input[0].cells.push(input[0].cells[0]);
  assert.throws(() => new Game(input, presetB, store), /Invalid item placement/);
  input[0].cells[0] = 44;
  for (const cell of occupied) await game.open(cell, chooseOccupied);
  assert.equal(game.reveal()[0].cells[0], 0);
});

test('achievement checksums reject edited or invalid data', () => {
  const valid = { ...awards, 3: true, winStreak: 2 };
  const saved = encodeAchievements(valid);
  assert.deepEqual(decodeAchievements(saved), valid);
  assert.doesNotMatch(saved, /true|false|winStreak/);
  const [payload, checksum] = saved.split('.');
  const decoded = JSON.parse(atob(payload));
  assert.deepEqual(Object.keys(decoded), ['1', '2', '3', '4', '5', '6', 'winStreak']);
  for (const invalid of [
    `${btoa(JSON.stringify({ ...decoded, 2: true }))}.${checksum}`,
    `${btoa(JSON.stringify({ ...decoded, winStreak: 999 }))}.${checksum}`,
    `${payload}.${checksum === '00000000' ? 'ffffffff' : '00000000'}`,
    `${saved}.extra`,
    saved.slice(0, -1),
    'not JSON',
    'null',
    '[]',
    '{}',
    JSON.stringify({ ...awards, 3: true, winStreak: 2 }),
    ...[
      null,
      [],
      {},
      { ...awards, 3: 'true' },
      { ...awards, 2: undefined },
      ...[-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '2'].map((winStreak) => ({ ...awards, winStreak })),
    ].map((value) => encodeAchievements(value as Achievements)),
  ]) {
    assert.deepEqual(decodeAchievements(invalid), awards);
  }
});

test('each preset validates its shapes and finishes at its occupied area', async () => {
  const { PRESETS } = await import('../src/presets');
  for (const preset of PRESETS) {
    const shapes = preset.kinds.flatMap((shape, kind) =>
      Array.from({ length: shape.count }, () => ({ ...shape, kind })),
    );
    const placed: Board = [];
    const used = new Set<number>();
    const pack = (index: number): boolean => {
      if (index === shapes.length) return true;
      const shape = shapes[index];
      for (let row = 0; row <= 5 - shape.height; row++)
        for (let col = 0; col <= 9 - shape.width; col++) {
          const cells = Array.from(
            { length: shape.width * shape.height },
            (_, i) => (row + Math.floor(i / shape.width)) * 9 + col + (i % shape.width),
          );
          if (cells.some((cell) => used.has(cell))) continue;
          for (const cell of cells) used.add(cell);
          placed.push({ kind: shape.kind as 0 | 1 | 2, cells });
          if (pack(index + 1)) return true;
          placed.pop();
          for (const cell of cells) used.delete(cell);
        }
      return false;
    };
    assert.ok(pack(0));
    const occupied = placed.flatMap((item) => item.cells);
    const choose = (state: PublicState) => {
      const cell = occupied.find((candidate) => !state.opened.includes(candidate));
      assert.ok(cell !== undefined);
      return cell;
    };
    const game = new Game(placed, preset, new AchievementStore(awards));
    for (const cell of occupied) await game.open(cell, choose);
    assert.equal(game.result, 'draw', preset.id);
    assert.equal(game.player.openings, preset.area, preset.id);
    assert.equal(game.player.items.length, preset.itemCount, preset.id);
    assert.equal(game.achievements[4], preset.area === 31, preset.id);
    const nearWin = new Game(placed, preset, new AchievementStore(awards));
    const emptyCells = Array.from({ length: 45 }, (_, cell) => cell).filter((cell) => !used.has(cell));
    for (const cell of occupied)
      await nearWin.open(cell, (state) => (state.opened.length === 0 ? emptyCells[0] : choose(state)));
    assert.equal(nearWin.result, 'win', preset.id);
    assert.equal(nearWin.achievements[5], true, preset.id);
    assert.equal(nearWin.achievements[4], preset.area === 31, preset.id);

    if (preset.area < 31) {
      const loss = new Game(placed, preset, new AchievementStore(awards));
      const moves = [...emptyCells.slice(0, 31 - preset.area), ...occupied];
      for (const cell of moves.slice(0, preset.area)) await loss.open(cell, choose);
      assert.equal(loss.result, 'loss', preset.id);
      assert.equal(loss.achievements[4], false, preset.id);
      for (const cell of moves.slice(preset.area)) await loss.continueAfterLoss(cell);
      assert.equal(loss.achievements[4], true, preset.id);
    }

    const wrong = placed.map((item) => ({ ...item, cells: [...item.cells] }));
    wrong[0].cells.pop();
    assert.throws(() => new Game(wrong, preset, new AchievementStore(awards)));
  }
});

test('ordinary moves skip achievement updates, and petting only unlocks once', async (t) => {
  const store = new AchievementStore({ ...awards, 3: true, winStreak: 1 });
  const record = t.mock.method(store, 'record');
  const game = new Game(board, presetB, store);
  await game.open(empty[0], chooseEmptyFirst);
  assert.equal(record.mock.callCount(), 0);
  assert.equal(await game.petPerotei(), true);
  assert.deepEqual(await store.read(), { ...awards, 2: true, 3: true, winStreak: 1 });
  assert.equal(await new Game(board, presetB, store).petPerotei(), false);
});

test('a failing achievement notification leaves later records usable', async () => {
  const store = new AchievementStore(awards);
  store.onUpdate = () => {
    throw new Error('Notification failed');
  };
  await assert.rejects(store.record([2]), /Notification failed/);
  store.onUpdate = undefined;
  assert.deepEqual(await store.record([3]), [3]);
  assert.deepEqual(await store.read(), { ...awards, 2: true, 3: true });
});

test('unavailable IndexedDB retains newly earned achievements in this tab', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: undefined });
  try {
    const store = new AchievementStore();
    assert.deepEqual(await store.read(), awards);
    const first = new Game(board, presetB, store);
    assert.equal(await first.petPerotei(), true);
    const second = new Game(board, presetB, store);
    assert.deepEqual(second.achievements, { ...awards, 2: true });
    assert.equal(await second.petPerotei(), false);
    assert.deepEqual(await store.record([], 'win'), []);
    assert.deepEqual(await store.record([], 'win'), [6]);
    assert.deepEqual(await store.record([], 'win'), []);
    assert.ok(store.hasUnsavedChanges);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'indexedDB', previous);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});

test('petting during an awaited CPU turn leaves play unchanged and survives completion', async () => {
  const game = newDuel();
  let resolveCpu!: (cell: number) => void;
  const turn = game.open(
    occupied[0],
    () =>
      new Promise<number>((resolve) => {
        resolveCpu = resolve;
      }),
  );
  const before = { player: game.player, cpu: game.cpu, round: game.round, result: game.result };
  assert.equal(await game.petPerotei(), true);
  assert.deepEqual({ player: game.player, cpu: game.cpu, round: game.round, result: game.result }, before);
  resolveCpu(occupied[0]);
  await turn;
  for (const cell of occupied.slice(1)) await game.open(cell, chooseOccupied);
  assert.equal(game.result, 'draw');
  assert.equal(game.achievements[2], true);
  const finished = { player: game.player, cpu: game.cpu, round: game.round, result: game.result };
  assert.equal(await game.petPerotei(), false);
  assert.deepEqual({ player: game.player, cpu: game.cpu, round: game.round, result: game.result }, finished);
  const afterResult = newDuel();
  for (const cell of occupied) await afterResult.open(cell, chooseOccupied);
  assert.equal(await afterResult.petPerotei(), true);
  assert.equal(afterResult.result, 'draw');
});
