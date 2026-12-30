import assert from 'node:assert/strict';
import test from 'node:test';

import { describePlayReleases } from '#src/google-play/tracks';

test('a Google Play track without releases says that it has none', function describeEmptyTrack() {
  assert.equal(describePlayReleases({ track: 'beta', releases: [] }), 'no active releases');
});
