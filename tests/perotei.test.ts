import test from 'node:test';
import assert from 'node:assert/strict';
import { peroteiReaction } from '../src/perotei';
import type { Board, PublicState } from '../src/model';
import { getPreset } from '../src/presets';

const preset = getPreset('PS20');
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
const state = (found: number, recovered = false): PublicState => {
  const items = board.slice(0, found);
  return { items, opened: items.flatMap((item) => (recovered ? item.cells : [item.cells[0]])) };
};

test('ordinary discoveries, empty cells and recovery do not produce a reaction', () => {
  const before = { player: state(0), cpu: state(0) };
  assert.equal(peroteiReaction(before, { player: state(1), cpu: state(1), result: 'playing' }, preset), null);
  assert.equal(
    peroteiReaction(before, { player: state(0), cpu: { opened: [8], items: [] }, result: 'playing' }, preset),
    null,
  );
  const late = { player: state(6), cpu: state(7) };
  assert.equal(peroteiReaction(late, { ...late, cpu: state(7, true), result: 'playing' }, preset), null);
});

test('only the side first discovering the penultimate item gets its milestone reaction', () => {
  const before = { player: state(6), cpu: state(6) };
  assert.deepEqual(peroteiReaction(before, { ...before, cpu: state(7), result: 'playing' }, preset), {
    phrase: '調子いいペロ',
    mood: 'excited',
  });
  assert.deepEqual(peroteiReaction(before, { ...before, player: state(7), result: 'playing' }, preset), {
    phrase: 'まだまだこれからペロ',
    mood: 'normal',
  });
  assert.equal(peroteiReaction(before, { player: state(7), cpu: state(7), result: 'playing' }, preset), null);
  assert.equal(
    peroteiReaction(
      { player: state(7), cpu: state(6) },
      { player: state(7), cpu: state(7), result: 'playing' },
      preset,
    ),
    null,
  );
});

test('CPU final discovery compares all unrecovered item cells, including undiscovered items', () => {
  const before = { player: state(7, true), cpu: state(7, true) };
  const cpu = { items: board, opened: [...before.cpu.opened, board[7].cells[0]] };
  assert.deepEqual(peroteiReaction(before, { ...before, cpu, result: 'playing' }, preset), {
    phrase: '勝ちそうペロ！',
    mood: 'excited',
  });
  const tiedPlayer = { ...state(7), opened: [...state(7).opened, 1] };
  assert.deepEqual(
    peroteiReaction(
      { player: state(7), cpu: state(7) },
      { player: tiedPlayer, cpu: state(8), result: 'playing' },
      preset,
    ),
    { phrase: '終局が見えたペロ', mood: 'normal' },
  );
  assert.equal(
    peroteiReaction({ ...before, cpu: state(7) }, { ...before, cpu: state(8), result: 'playing' }, preset),
    null,
  );
  assert.equal(
    peroteiReaction(
      { ...before, cpu },
      { ...before, cpu: { ...cpu, opened: [...cpu.opened, 28] }, result: 'playing' },
      preset,
    ),
    null,
    'recovery after final discovery must not trigger a new comparison',
  );
});

test('simultaneous final discoveries compare remaining moves instead of announcing defeat', () => {
  const before = { player: state(7), cpu: state(7) };
  assert.deepEqual(peroteiReaction(before, { player: state(8), cpu: state(8), result: 'playing' }, preset), {
    phrase: '終局が見えたペロ',
    mood: 'normal',
  });
});

test('player final discovery announces trouble only while CPU still has undiscovered items', () => {
  const before = { player: state(7), cpu: state(6) };
  assert.deepEqual(peroteiReaction(before, { player: state(8), cpu: state(7), result: 'playing' }, preset), {
    phrase: '苦しいペロ',
    mood: 'sad',
  });
  assert.equal(
    peroteiReaction({ ...before, cpu: state(8) }, { player: state(8), cpu: state(8), result: 'playing' }, preset),
    null,
  );
});

test('player final discovery distinguishes one unrecovered item from multiple items, not remaining cells', () => {
  for (const deferred of [false, true]) {
    const player = state(7, true);
    if (deferred) player.opened = player.opened.filter((cell) => cell !== 25);
    const after = { items: board, opened: [...player.opened, 27] };
    assert.deepEqual(
      peroteiReaction({ player, cpu: state(6) }, { player: after, cpu: state(7), result: 'playing' }, preset),
      { phrase: deferred ? '苦しいペロ' : 'もうダメペロ……', mood: 'sad' },
    );
  }
});

test('results take priority, stay in the CPU perspective, and survive continued collection', () => {
  const before = { player: state(7), cpu: state(7) };
  for (const [result, phrase, mood] of [
    ['win', '負けたペロ', 'sad'],
    ['loss', '勝ったペロ', 'excited'],
    ['draw', '引分けペロ', 'normal'],
  ] as const) {
    assert.deepEqual(peroteiReaction(before, { player: state(8), cpu: state(8), result }, preset), { phrase, mood });
  }
  assert.deepEqual(peroteiReaction(before, { player: state(8, true), cpu: state(7), result: 'loss' }, preset), {
    phrase: '勝ったペロ',
    mood: 'excited',
  });
});
