import assert from 'node:assert/strict';
import test from 'node:test';
import { PetStrokeCounter } from '../src/pet-strokes';

test('six alternating threshold traversals complete three round trips exactly once', () => {
  for (const direction of [1, -1]) {
    const counter = new PetStrokeCounter(100);
    for (let leg = 1; leg <= 6; leg++) {
      assert.equal(counter.move(100 + (leg % 2) * 24 * direction), leg === 6);
    }
    for (const x of [124, 100, 76, 100, 124, 100]) assert.equal(counter.move(x), false);
  }
});

test('subthreshold jitter never completes a traversal', () => {
  const counter = new PetStrokeCounter(0);
  for (let i = 0; i < 20; i++) {
    for (const x of [23, -23, 0]) assert.equal(counter.move(x), false);
  }
  for (const x of [24, 0, 24, 0, 24]) assert.equal(counter.move(x), false);
  assert.equal(counter.move(0), true);
});

test('continuous movement counts once and reversal measures travel from the extreme', () => {
  const counter = new PetStrokeCounter(0);
  for (const x of [24, 48, 72, 96, 120, 144, 167, 168]) assert.equal(counter.move(x), false);
  for (let i = 0; i < 10; i++) {
    for (const x of [145, 168]) assert.equal(counter.move(x), false);
  }
  for (const x of [144, 168, 144, 168]) assert.equal(counter.move(x), false);
  assert.equal(counter.move(144), true);
});

test('a custom minimum travel applies to every leg', () => {
  const counter = new PetStrokeCounter(10, 5);
  for (const x of [14, 15, 11, 10, 15, 10, 15]) assert.equal(counter.move(x), false);
  assert.equal(counter.move(10), true);
});
