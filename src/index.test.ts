import assert from 'node:assert/strict';
import test from 'node:test';

import * as sharedPackage from '#src/index';

test('a settings file can import defineConfig, and the package shares no other function', function checkSharedNames() {
  assert.deepEqual(Object.keys(sharedPackage), ['defineConfig']);
});
