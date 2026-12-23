import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectActionResponse } from './http-projections.js';

test('HTTP action projection returns only the caller private state', () => {
  const result = projectActionResponse({
    version: 8,
    publicState: { turnNumber: 4 },
    privateStates: {
      p1: { hand: ['caller-card'] },
      p2: { hand: ['opponent-secret-card'] },
    },
  }, 'p1');

  assert.deepEqual(result, {
    version: 8,
    publicState: { turnNumber: 4 },
    privateState: { hand: ['caller-card'] },
  });
  assert.equal(JSON.stringify(result).includes('opponent-secret-card'), false);
});
