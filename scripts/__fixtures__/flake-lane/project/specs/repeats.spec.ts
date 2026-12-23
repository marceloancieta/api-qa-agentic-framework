// Outcomes depend on the repeat index and the seed only, so the lane's verdicts are deterministic.
import { expect, test } from '@playwright/test';

test('always passes', () => {
  expect(1 + 1).toBe(2);
});

test('passes on even repeats only', () => {
  expect(test.info().repeatEachIndex % 2).toBe(0);
});

test('always fails', () => {
  expect('actual').toBe('expected');
});

test('held back but steady', { tag: '@quarantine' }, () => {
  expect(true).toBe(true);
});

test('held back and still unsteady @quarantine', () => {
  expect(test.info().repeatEachIndex).toBeLessThan(1);
});

test('fails with one seed @seeds', () => {
  expect(process.env.QA_SEED).not.toBe('fixture-1');
});

test('flaky with one seed only @seeds', () => {
  const { repeatEachIndex } = test.info();
  expect(process.env.QA_SEED === 'fixture-2' && repeatEachIndex === 1).toBe(false);
});
