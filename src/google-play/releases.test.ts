import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { getPlayTrack, listPlayTracks } from '#src/google-play/tracks';
import { promotePlayRelease, releaseToPlay, setPlayRollout } from '#src/google-play/releases';
import { createFakePlayClient } from '#src/google-play/play-edit.fake';
import { DEMO_ANDROID_APP } from '#src/settings/demo-app.fake';

test('a new Play build goes to the internal track, and is checked before it is published', async function release(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'launch-play-'));
  const aabPath = join(directory, 'app.aab');
  await writeFile(aabPath, 'aab');
  const play = createFakePlayClient([]);
  let reviewBehavior = '';

  play.client.edits.bundles.upload = async function uploadBundle({ editId }) {
    assert.equal(editId, 'edit-1');
    play.calls.push('upload bundle');

    return { data: { versionCode: 12 } };
  };
  play.client.edits.commit = async function commitEdit({ changesInReviewBehavior }) {
    play.calls.push('commit');
    reviewBehavior = changesInReviewBehavior;
  };

  const versionCode = await releaseToPlay(play.client, {
    app: { ...DEMO_ANDROID_APP, version: '1.0.0' },
    aabPath,
    mappingPath: null,
    versionCode: 12,
  });

  assert.equal(versionCode, '12');
  assert.deepEqual(play.calls, [
    'insert',
    'upload bundle',
    'list tracks',
    'update internal',
    'validate',
    'commit',
  ]);
  assert.deepEqual(play.trackUpdates, [
    { track: 'internal', releases: [{ versionCodes: ['12'], status: 'completed' }] },
  ]);
  assert.equal(reviewBehavior, 'ERROR_IF_IN_REVIEW');
});

test('an internal release has release notes but no rollout fraction', async function internalNotes(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'launch-play-rollout-'));
  const aabPath = join(directory, 'app.aab');
  await writeFile(aabPath, 'aab');
  const play = createFakePlayClient([]);

  play.client.edits.bundles.upload = async function uploadBundle() {
    return { data: { versionCode: 13 } };
  };

  const versionCode = await releaseToPlay(play.client, {
    app: {
      ...DEMO_ANDROID_APP,
      version: '1.1.0',
      versionCode: 13,
      releaseNotes: { 'en-US': 'Faster startup.' },
      rolloutFraction: 0.1,
    },
    aabPath,
    mappingPath: null,
    versionCode: 13,
  });

  assert.equal(versionCode, '13');
  assert.deepEqual(play.trackUpdates[0]?.releases, [
    {
      versionCodes: ['13'],
      status: 'completed',
      releaseNotes: [{ language: 'en-US', text: 'Faster startup.' }],
    },
  ]);
});

test('the R8 mapping file is uploaded for the new version code', async function releaseWithMapping(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'launch-play-mapping-'));
  const aabPath = join(directory, 'app.aab');
  const mappingPath = join(directory, 'mapping.txt');
  await writeFile(aabPath, 'aab');
  await writeFile(mappingPath, 'com.demo.Main -> a:');
  const play = createFakePlayClient([]);

  play.client.edits.bundles.upload = async function uploadBundle() {
    play.calls.push('upload bundle');

    return { data: { versionCode: 14 } };
  };

  await releaseToPlay(play.client, {
    app: { ...DEMO_ANDROID_APP, version: '1.2.0' },
    aabPath,
    mappingPath,
    versionCode: 14,
  });

  assert.deepEqual(play.calls, [
    'insert',
    'upload bundle',
    'upload proguard for 14',
    'list tracks',
    'update internal',
    'validate',
    'commit',
  ]);
});

test('reading a Play track shows its releases and publishes nothing', async function track(): Promise<void> {
  const play = createFakePlayClient([
    {
      versionCodes: ['12'],
      status: 'inProgress',
      userFraction: 0.1,
      releaseNotes: [{ language: 'en-US', text: 'Faster startup.' }],
    },
  ]);
  const status = await getPlayTrack(play.client, 'com.demo.app', 'production');

  assert.deepEqual(play.calls, ['insert', 'get production']);
  assert.deepEqual(status, {
    track: 'production',
    releases: [
      {
        versionCodes: ['12'],
        status: 'inProgress',
        userFraction: 0.1,
        releaseNotes: [{ language: 'en-US', text: 'Faster startup.' }],
      },
    ],
  });
});

test('a bundle with another version code stops the release before any track changes', async function wrongVersionCode(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'launch-play-code-'));
  const aabPath = join(directory, 'app.aab');
  await writeFile(aabPath, 'aab');
  const play = createFakePlayClient([]);
  play.client.edits.bundles.upload = async function uploadOlderBundle() {
    play.calls.push('upload');

    return { data: { versionCode: 11 } };
  };

  await assert.rejects(
    function releaseWrongBundle() {
      return releaseToPlay(play.client, {
        app: promotedApp,
        aabPath,
        mappingPath: null,
        versionCode: 12,
      });
    },
    {
      message:
        'Play read version code 11 from the bundle, not 12. Check versionCode in android/app/build.gradle.',
    },
  );
  assert.deepEqual(play.calls, ['insert', 'upload']);
});

test('holding a rollout halts the active staged release on Play', async function halt(): Promise<void> {
  const play = createFakePlayClient([
    { versionCodes: ['12'], status: 'inProgress', userFraction: 0.05 },
    { versionCodes: ['11'], status: 'completed' },
  ]);
  const status = await setPlayRollout(play.client, {
    packageName: 'com.demo.app',
    track: 'production',
    status: 'halted',
  });

  assert.deepEqual(play.calls, [
    'insert',
    'get production',
    'update production',
    'validate',
    'commit',
  ]);
  assert.deepEqual(play.trackUpdates[0]?.releases, [
    { versionCodes: ['12'], status: 'halted', userFraction: 0.05 },
    { versionCodes: ['11'], status: 'completed' },
  ]);
  assert.equal(status.releases[0]?.status, 'halted');
});

test('a halted staged release resumes at the fraction it had', async function resume(): Promise<void> {
  const play = createFakePlayClient([
    { versionCodes: ['12'], status: 'halted', userFraction: 0.1 },
  ]);
  await setPlayRollout(play.client, {
    packageName: 'com.demo.app',
    track: 'production',
    status: 'resume',
  });

  assert.deepEqual(play.trackUpdates, [
    {
      track: 'production',
      releases: [{ versionCodes: ['12'], status: 'inProgress', userFraction: 0.1 }],
    },
  ]);
});

/** A staged release with every detail Play can send. */
const detailedRollout = {
  name: '1.2.0 spring',
  versionCodes: ['12'],
  status: 'inProgress',
  userFraction: 0.05,
  releaseNotes: [{ language: 'en-US', text: 'Spring update.' }],
  countryTargeting: { countries: ['US', 'GB'], includeRestOfWorld: false },
  inAppUpdatePriority: 4,
};

/** Play leaves versionCodes out of a draft that has no bundle yet. */
const draftWithoutBundle = { name: 'Summer', status: 'draft' };

for (const { rolloutStatus, startStatus, savedRollout } of [
  {
    rolloutStatus: 'halted',
    startStatus: 'inProgress',
    savedRollout: { ...detailedRollout, status: 'halted' },
  },
  {
    rolloutStatus: 'resume',
    startStatus: 'halted',
    savedRollout: { ...detailedRollout, status: 'inProgress' },
  },
] as const) {
  test(`a rollout set to ${rolloutStatus} keeps its name, notes, countries, priority and the drafts next to it`, async function keepRolloutDetails(): Promise<void> {
    const play = createFakePlayClient([
      { ...detailedRollout, status: startStatus },
      draftWithoutBundle,
    ]);

    await setPlayRollout(play.client, {
      packageName: 'com.demo.app',
      track: 'production',
      status: rolloutStatus,
    });

    assert.deepEqual(play.trackUpdates, [
      {
        track: 'production',
        releases: [savedRollout, { ...draftWithoutBundle, versionCodes: [] }],
      },
    ]);
  });
}

test('a completed rollout loses only its fraction and keeps every other detail', async function completeRollout(): Promise<void> {
  const play = createFakePlayClient([detailedRollout]);

  await setPlayRollout(play.client, {
    packageName: 'com.demo.app',
    track: 'production',
    status: 'completed',
  });

  const { userFraction: _stagedFraction, ...rolloutWithoutFraction } = detailedRollout;

  assert.deepEqual(play.trackUpdates, [
    { track: 'production', releases: [{ ...rolloutWithoutFraction, status: 'completed' }] },
  ]);
});

test('a promoted release keeps its name, update priority and notes', async function keepPromotedDetails(): Promise<void> {
  const play = createFakePlayClient([
    {
      name: '1.1.0 (13)',
      versionCodes: ['13'],
      status: 'completed',
      releaseNotes: [{ language: 'en-US', text: 'Written in Play Console.' }],
      inAppUpdatePriority: 5,
    },
  ]);
  const { releaseNotes: _configuredNotes, ...appWithoutNotes } = promotedApp;

  await promotePlayRelease(play.client, {
    app: appWithoutNotes,
    versionCode: '13',
    fromTrack: 'internal',
  });

  assert.deepEqual(play.trackUpdates[0]?.releases, [
    {
      name: '1.1.0 (13)',
      versionCodes: ['13'],
      status: 'inProgress',
      userFraction: 0.1,
      releaseNotes: [{ language: 'en-US', text: 'Written in Play Console.' }],
      inAppUpdatePriority: 5,
    },
  ]);
});

test('a promotion keeps the drafts that wait on the new track', async function keepWaitingDraft(): Promise<void> {
  const waitingDraft = { name: 'Summer', versionCodes: ['20'], status: 'draft' };
  const play = createFakePlayClient([{ versionCodes: ['13'], status: 'completed' }]);

  play.client.edits.tracks.list = async function listTracksWithDraft() {
    const releases = [{ versionCodes: ['11'], status: 'completed' }, waitingDraft];

    return { data: { tracks: [{ track: 'production', releases }] } };
  };

  await promotePlayRelease(play.client, {
    app: promotedApp,
    versionCode: '13',
    fromTrack: 'internal',
  });

  const promotedReleases = play.trackUpdates[0]?.releases ?? [];

  assert.equal(promotedReleases.length, 2);
  assert.deepEqual(promotedReleases[0]?.versionCodes, ['13']);
  assert.deepEqual(promotedReleases[1], waitingDraft);
});

test('an upload keeps the drafts that wait on the internal track', async function keepDraftOnUpload(): Promise<void> {
  const waitingDraft = { name: 'Summer', versionCodes: [], status: 'draft' };
  const play = createFakePlayClient([]);

  play.client.edits.bundles.upload = async function readUploadedVersion() {
    return { data: { versionCode: 13 } };
  };
  play.client.edits.tracks.list = async function listTracksWithDraft() {
    return { data: { tracks: [{ track: 'internal', releases: [waitingDraft] }] } };
  };

  await releaseToPlay(play.client, {
    app: promotedApp,
    aabPath: import.meta.filename,
    mappingPath: null,
    versionCode: 13,
  });

  const uploadedReleases = play.trackUpdates[0]?.releases ?? [];

  assert.equal(uploadedReleases.length, 2);
  assert.deepEqual(uploadedReleases[1], waitingDraft);
});

const promotedApp = {
  ...DEMO_ANDROID_APP,
  version: '1.1.0',
  versionCode: 13,
  releaseNotes: { 'en-US': 'Faster startup.' },
  rolloutFraction: 0.1,
};

test('promoting an internal build publishes it as a staged release', async function promote(): Promise<void> {
  const play = createFakePlayClient([{ versionCodes: ['13'], status: 'completed' }]);
  const trackStatus = await promotePlayRelease(play.client, {
    app: promotedApp,
    versionCode: '13',
    fromTrack: 'internal',
  });

  assert.deepEqual(play.calls, [
    'insert',
    'get internal',
    'list tracks',
    'update production',
    'validate',
    'commit',
  ]);
  assert.deepEqual(play.trackUpdates, [
    {
      track: 'production',
      releases: [
        {
          versionCodes: ['13'],
          status: 'inProgress',
          userFraction: 0.1,
          releaseNotes: [{ language: 'en-US', text: 'Faster startup.' }],
        },
      ],
    },
  ]);
  assert.equal(trackStatus.track, 'production');
});

test("a build that never reached internal testing can't be promoted", async function missingInternal(): Promise<void> {
  const play = createFakePlayClient([{ versionCodes: ['12'], status: 'completed' }]);

  await assert.rejects(
    function promoteMissingBuild() {
      return promotePlayRelease(play.client, {
        app: promotedApp,
        versionCode: '13',
        fromTrack: 'internal',
      });
    },
    {
      message:
        'Version code 13 is not on the internal track. Run launch upload --platform android first.',
    },
  );
  assert.deepEqual(play.calls, ['insert', 'get internal']);
});

test('a build can be promoted from another track, such as beta', async function promoteFromBeta(): Promise<void> {
  const play = createFakePlayClient([{ versionCodes: ['13'], status: 'completed' }]);
  await promotePlayRelease(play.client, {
    app: promotedApp,
    versionCode: '13',
    fromTrack: 'beta',
  });

  assert.deepEqual(play.calls, [
    'insert',
    'get beta',
    'list tracks',
    'update production',
    'validate',
    'commit',
  ]);
});

test('a build missing from the chosen track is refused, and the error names the track', async function missingBeta(): Promise<void> {
  const play = createFakePlayClient([{ versionCodes: ['12'], status: 'completed' }]);

  await assert.rejects(
    function promoteMissingBetaBuild() {
      return promotePlayRelease(play.client, {
        app: promotedApp,
        versionCode: '13',
        fromTrack: 'beta',
      });
    },
    { message: 'Version code 13 is not on the beta track.' },
  );
});

test('every Play track is read with its releases, and nothing is published', async function listTracks(): Promise<void> {
  const play = createFakePlayClient([]);
  play.client.edits.tracks.list = async function listTrackHistory(editLookup) {
    play.calls.push(`list ${editLookup.editId}`);

    return {
      data: {
        tracks: [
          { track: 'production', releases: [{ versionCodes: ['11'], status: 'completed' }] },
          {
            track: 'beta',
            releases: [{ versionCodes: ['12'], status: 'inProgress', userFraction: 0.2 }],
          },
          { track: 'alpha' },
        ],
      },
    };
  };
  const playTracks = await listPlayTracks(play.client, 'com.demo.app');

  assert.deepEqual(play.calls, ['insert', 'list edit-1']);
  assert.deepEqual(playTracks, [
    { track: 'production', releases: [{ versionCodes: ['11'], status: 'completed' }] },
    {
      track: 'beta',
      releases: [{ versionCodes: ['12'], status: 'inProgress', userFraction: 0.2 }],
    },
    { track: 'alpha', releases: [] },
  ]);
});
