import assert from 'node:assert/strict';
import test from 'node:test';

import {
  getShortImageHash,
  listImageGroupChanges,
  parseImageFilesByLanguage,
} from '#src/store-sync/store-images';

const PHONE_HASH = 'a'.repeat(64);
const TABLET_HASH = 'b'.repeat(64);

const playImageRules = {
  label: 'android.images',
  imageLimitsByGroup: new Map([
    ['phoneScreenshots', 2],
    ['icon', 1],
  ]),
  defaultImageLimit: 0,
};

test('image settings keep the file order of each language and group', function parseImageSettings(): void {
  assert.equal(parseImageFilesByLanguage(undefined, playImageRules), null);
  assert.deepEqual(
    parseImageFilesByLanguage(
      { 'en-US': { phoneScreenshots: ['two.png', 'one.png'], icon: ['icon.png'] } },
      playImageRules,
    ),
    { 'en-US': { phoneScreenshots: ['two.png', 'one.png'], icon: ['icon.png'] } },
  );
});

test('image settings reject unknown groups, long lists and empty paths', function rejectImageSettings(): void {
  assert.throws(
    function parseUnknownGroup() {
      parseImageFilesByLanguage({ 'en-US': { watchScreenshots: [] } }, playImageRules);
    },
    {
      message:
        'android.images.en-US.watchScreenshots is not a known image group. Use one of: phoneScreenshots, icon.',
    },
  );
  assert.throws(
    function parseLongList() {
      parseImageFilesByLanguage({ 'en-US': { icon: ['one.png', 'two.png'] } }, playImageRules);
    },
    { message: 'android.images.en-US.icon allows at most 1 images.' },
  );
  assert.throws(
    function parseEmptyPath() {
      parseImageFilesByLanguage({ 'en-US': { phoneScreenshots: ['one.png', ''] } }, playImageRules);
    },
    { message: 'android.images.en-US.phoneScreenshots[1] must be a file path.' },
  );
  assert.throws(
    function parseFileText() {
      parseImageFilesByLanguage({ 'en-US': { icon: 'icon.png' } }, playImageRules);
    },
    { message: 'android.images.en-US.icon must be a list of file paths.' },
  );
});

test('image settings accept any group when the store names no groups', function parseAnyGroup(): void {
  assert.deepEqual(
    parseImageFilesByLanguage(
      { fr: { APP_IPHONE_67: ['one.png'] } },
      { label: 'ios.screenshots', imageLimitsByGroup: null, defaultImageLimit: 10 },
    ),
    { fr: { APP_IPHONE_67: ['one.png'] } },
  );
});

test('an image group changes when any live image differs in place', function listChangedImageGroups(): void {
  assert.deepEqual(listImageGroupChanges('en-US.icon', [PHONE_HASH], [PHONE_HASH]), []);
  assert.deepEqual(
    listImageGroupChanges(
      'en-US.phoneScreenshots',
      [TABLET_HASH, PHONE_HASH],
      [PHONE_HASH, TABLET_HASH],
    ),
    [
      {
        field: 'en-US.phoneScreenshots',
        live: `${getShortImageHash(TABLET_HASH)}, ${getShortImageHash(PHONE_HASH)}`,
        planned: `${getShortImageHash(PHONE_HASH)}, ${getShortImageHash(TABLET_HASH)}`,
      },
    ],
  );
  assert.deepEqual(listImageGroupChanges('en-US.icon', [], [PHONE_HASH]), [
    { field: 'en-US.icon', live: null, planned: 'sha256:aaaaaaaaaaaa' },
  ]);
  assert.deepEqual(listImageGroupChanges('en-US.icon', ['image 0'], []), [
    { field: 'en-US.icon', live: 'image 0', planned: null },
  ]);
});
