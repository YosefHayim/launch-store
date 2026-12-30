// The publish rules that every Google Play change shares, checked on each of the six changes.

import assert from 'node:assert/strict';
import test from 'node:test';

import type { PlayEditClient } from '#src/google-play/client';
import { promotePlayRelease, releaseToPlay, setPlayRollout } from '#src/google-play/releases';
import { playStoreImagesSurface, type PlayStoreImagesClient } from '#src/google-play/store-images';
import {
  playStoreListingSurface,
  type PlayStoreListingClient,
} from '#src/google-play/store-listing';
import { playTestersSurface, type PlayTestersClient } from '#src/google-play/testers';
import type { AndroidAppSettings } from '#src/settings/android-app';
import type { LaunchSettings } from '#src/settings/launch-settings';
import { createFakeStoreAccess } from '#src/store-sync/store-access.fake';
import type { StoreSurface } from '#src/store-sync/store-surface';

type PublishStep = 'open' | 'change' | 'validate' | 'commit';

type FakePlayClient = PlayEditClient &
  PlayStoreListingClient &
  PlayStoreImagesClient &
  PlayTestersClient;

interface FakePlay {
  client: FakePlayClient;
  steps: string[];
}

interface PlayChange {
  name: string;
  publish(client: FakePlayClient): Promise<unknown>;
}

const androidApp: AndroidAppSettings = {
  name: 'Demo',
  packageName: 'com.demo.app',
  version: '1.0.0',
  versionCode: 12,
  track: 'production',
  projectPath: '.',
  testers: { alpha: ['friends@googlegroups.com'] },
  listing: { 'en-US': { title: 'Demo Puzzle' } },
  // An empty list removes the live image, so no image file is needed.
  images: { 'en-US': { icon: [] } },
};

const demoSettings: LaunchSettings = { name: 'Demo', projectPath: '.', android: androidApp };

const playChanges: PlayChange[] = [
  {
    name: 'an uploaded bundle',
    async publish(client) {
      await releaseToPlay(client, {
        app: androidApp,
        aabPath: import.meta.filename,
        mappingPath: null,
        versionCode: 12,
      });
    },
  },
  {
    name: 'a promoted release',
    async publish(client) {
      await promotePlayRelease(client, {
        app: androidApp,
        versionCode: '12',
        fromTrack: 'internal',
      });
    },
  },
  {
    name: 'a rollout change',
    async publish(client) {
      await setPlayRollout(client, {
        packageName: 'com.demo.app',
        track: 'internal',
        status: 'halted',
      });
    },
  },
  {
    name: 'the store listing',
    async publish(client) {
      await applySurface(playStoreListingSurface, client);
    },
  },
  {
    name: 'the store images',
    async publish(client) {
      await applySurface(playStoreImagesSurface, client);
    },
  },
  {
    name: 'the testers',
    async publish(client) {
      await applySurface(playTestersSurface, client);
    },
  },
];

async function applySurface(surface: StoreSurface, client: FakePlayClient): Promise<void> {
  const storeAccess = createFakeStoreAccess({
    playStoreListingClient: client,
    playStoreImagesClient: client,
    playTestersClient: client,
  });
  const surfacePlan = await surface.planChanges(demoSettings, storeAccess);

  await surfacePlan?.applyChanges();
}

function createFakePlay(refusedStep: PublishStep | null): FakePlay {
  const steps: string[] = [];
  let openedEdits = 0;

  function recordStep(step: PublishStep, detail: string): void {
    steps.push(`${step} ${detail}`);

    if (step == refusedStep) {
      throw new Error(`Google Play refused to ${step}.`);
    }
  }

  const client: FakePlayClient = {
    edits: {
      async insert({ packageName }) {
        openedEdits += 1;
        recordStep('open', packageName);

        return { data: { id: `edit-${String(openedEdits)}` } };
      },
      async validate({ packageName, editId }) {
        recordStep('validate', `${packageName} ${editId}`);
      },
      async commit({ packageName, editId, changesInReviewBehavior }) {
        recordStep('commit', `${packageName} ${editId} ${changesInReviewBehavior}`);
      },
      bundles: {
        async list() {
          return { data: {} };
        },
        async upload({ editId }) {
          recordStep('change', editId);

          return { data: { versionCode: 12 } };
        },
      },
      deobfuscationfiles: {
        async upload() {},
      },
      tracks: {
        async get() {
          return {
            data: {
              track: 'internal',
              releases: [{ versionCodes: ['12'], status: 'inProgress', userFraction: 0.1 }],
            },
          };
        },
        async list() {
          return { data: { tracks: [] } };
        },
        async update({ editId }) {
          recordStep('change', editId);
        },
      },
      listings: {
        async list() {
          return { data: {} };
        },
        async update({ editId }) {
          recordStep('change', editId);
        },
      },
      images: {
        async list() {
          return { data: { images: [{ id: 'old-image', sha256: 'old' }] } };
        },
        async deleteall({ editId }) {
          recordStep('change', editId);
        },
        async upload() {},
      },
      testers: {
        async get() {
          return { data: {} };
        },
        async update({ editId }) {
          recordStep('change', editId);
        },
      },
    },
  };

  return { client, steps };
}

for (const playChange of playChanges) {
  test(`${playChange.name}: checked, then published once, and never while Google reviews another change`, async function publishOnce(): Promise<void> {
    const play = createFakePlay(null);

    await playChange.publish(play.client);

    const editId = play.steps.at(-1)?.split(' ')[2] ?? '';

    assert.deepEqual(play.steps.slice(-3), [
      `change ${editId}`,
      `validate com.demo.app ${editId}`,
      `commit com.demo.app ${editId} ERROR_IF_IN_REVIEW`,
    ]);

    const commits = play.steps.filter(function isCommit(step) {
      return step.startsWith('commit');
    });

    assert.equal(commits.length, 1);
  });

  test(`${playChange.name}: nothing is published when Google Play refuses the check`, async function refuseCheck(): Promise<void> {
    const play = createFakePlay('validate');

    await assert.rejects(playChange.publish(play.client), {
      message: 'Google Play refused to validate.',
    });

    assert.equal(play.steps.at(-1)?.startsWith('validate'), true);
  });

  test(`${playChange.name}: nothing is published when the change itself fails`, async function refuseChange(): Promise<void> {
    const play = createFakePlay('change');

    await assert.rejects(playChange.publish(play.client), {
      message: 'Google Play refused to change.',
    });

    assert.equal(play.steps.at(-1)?.startsWith('change'), true);
  });
}
