import assert from 'node:assert/strict';
import test from 'node:test';

import { runRolloutCommand } from '#src/cli/rollout';
import { createQuietUi } from '#src/cli/ui.fake';
import { createFakePlayClient } from '#src/google-play/play-edit.fake';
import { DEMO_ANDROID_APP, DEMO_PROJECT } from '#src/settings/demo-app.fake';

test('--version-code picks the Play release that is changed', async function holdChosenRelease() {
  const play = createFakePlayClient([
    { versionCodes: ['11'], status: 'inProgress', userFraction: 0.5 },
    { versionCodes: ['12'], status: 'inProgress', userFraction: 0.05 },
  ]);

  await runRolloutCommand({
    ui: createQuietUi(true),
    action: 'hold',
    platform: 'android',
    versionCode: '12',
    yes: true,
    settings: {
      ...DEMO_PROJECT,
      android: { ...DEMO_ANDROID_APP, versionCode: 12 },
    },
    dependencies: {
      async loadServiceAccountKey() {
        return '{}';
      },
      createPlayEditClient() {
        return play.client;
      },
    },
  });

  assert.deepEqual(play.trackUpdates, [
    {
      track: 'production',
      releases: [
        { versionCodes: ['11'], status: 'inProgress', userFraction: 0.5 },
        { versionCodes: ['12'], status: 'halted', userFraction: 0.05 },
      ],
    },
  ]);
});
