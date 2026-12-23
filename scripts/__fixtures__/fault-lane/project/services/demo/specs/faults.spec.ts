// One case per verdict of the fault-detection lane, all offline: the lane selects the version with
// QA_ENV, and each case stands for what a real one would observe there.
import { expect, test } from '@playwright/test';

const faulty = process.env.QA_ENV === 'faulty';

test('TC-DEMO-01 fails on the faulty version only', () => {
  expect(faulty ? 200 : 404, 'the status').toBe(404);
});

test('TC-DEMO-02 passes on both', () => {
  expect(true).toBe(true);
});

test('TC-DEMO-03 fails on both', () => {
  expect(500).toBe(200);
});

test('TC-DEMO-04 fails on the faulty version and no fault names it', () => {
  expect(faulty).toBe(false);
});

test('TC-DEMO-05 fails on both and no fault names it', () => {
  expect(500).toBe(200);
});
