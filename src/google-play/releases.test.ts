import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { getPlayTrack, listPlayTracks } from '#src/google-play/tracks';
import { promotePlayRelease, releaseToPlay, setPlayRollout } from '#src/google-play/releases';
import type { PlayEditClient, PlayRelease } from '#src/google-play/client';

test('releaseToPlay uploads to the internal track, validates, and commits', async function release(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'launch-play-'));
  const aabPath = join(directory, 'app.aab');
  await writeFile(aabPath, 'aab');
  const calls: string[] = [];
  let capturedRelease: PlayRelease | null = null;
  let updatedTrack = '';
  let reviewBehavior = '';
  const client: PlayEditClient = {
    edits: {
      async insert() {
        calls.push('insert');

        return { data: { id: 'edit-1' } };
      },
      async validate() {
        calls.push('validate');
      },
      bundles: {
        async list() {
          return { data: {} };
        },
        async upload(bundleUpload) {
          calls.push('upload');
          assert.equal(bundleUpload.editId, 'edit-1');

          return { data: { versionCode: 12 } };
        },
      },
      deobfuscationfiles: {
        async upload() {
          return { data: {} };
        },
      },
      tracks: {
        async list() {
          return { data: { tracks: [] } };
        },
        async get() {
          return { data: { track: 'production', releases: [] } };
        },
        async update(trackUpdate) {
          calls.push('update');
          updatedTrack = trackUpdate.track;
          // This flow sends exactly one release in the track update.
          capturedRelease = trackUpdate.requestBody.releases[0] ?? null;
        },
      },
      async commit(editCommit) {
        calls.push('commit');
        reviewBehavior = editCommit.changesInReviewBehavior;
      },
    },
  };
  const versionCode = await releaseToPlay(client, {
    app: {
      name: 'Demo',
      packageName: 'com.demo.app',
      version: '1.0.0',
      versionCode: 1,
      track: 'production',
      projectPath: '.',
    },
    aabPath,
    mappingPath: null,
    versionCode: 12,
  });

  assert.equal(versionCode, '12');
  assert.deepEqual(calls, ['insert', 'upload', 'update', 'validate', 'commit']);
  assert.equal(updatedTrack, 'internal');
  assert.deepEqual(capturedRelease, { versionCodes: ['12'], status: 'completed' });
  assert.equal(reviewBehavior, 'ERROR_IF_IN_REVIEW');
});

test('releaseToPlay sends release notes and ignores the rollout fraction on internal', async function internalNotes(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'launch-play-rollout-'));
  const aabPath = join(directory, 'app.aab');
  await writeFile(aabPath, 'aab');
  let capturedRelease: PlayRelease | null = null;
  const client: PlayEditClient = {
    edits: {
      async insert() {
        return { data: { id: 'edit-2' } };
      },
      async validate() {},
      bundles: {
        async list() {
          return { data: {} };
        },
        async upload() {
          return { data: { versionCode: 13 } };
        },
      },
      deobfuscationfiles: {
        async upload() {
          return { data: {} };
        },
      },
      tracks: {
        async list() {
          return { data: { tracks: [] } };
        },
        async get() {
          return { data: { track: 'production', releases: [] } };
        },
        async update(trackUpdate) {
          // This flow sends exactly one release in the track update.
          capturedRelease = trackUpdate.requestBody.releases[0] ?? null;
        },
      },
      async commit() {},
    },
  };
  const versionCode = await releaseToPlay(client, {
    app: {
      name: 'Demo',
      packageName: 'com.demo.app',
      version: '1.1.0',
      versionCode: 13,
      track: 'production',
      projectPath: '.',
      releaseNotes: { 'en-US': 'Faster startup.' },
      rolloutFraction: 0.1,
    },
    aabPath,
    mappingPath: null,
    versionCode: 13,
  });

  assert.equal(versionCode, '13');
  assert.deepEqual(capturedRelease, {
    versionCodes: ['13'],
    status: 'completed',
    releaseNotes: [{ language: 'en-US', text: 'Faster startup.' }],
  });
});

test('releaseToPlay uploads the R8 mapping file for the new version code', async function releaseWithMapping(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'launch-play-mapping-'));
  const aabPath = join(directory, 'app.aab');
  const mappingPath = join(directory, 'mapping.txt');
  await writeFile(aabPath, 'aab');
  await writeFile(mappingPath, 'com.demo.Main -> a:');
  const calls: string[] = [];
  const client: PlayEditClient = {
    edits: {
      async insert() {
        return { data: { id: 'edit-3' } };
      },
      async validate() {},
      bundles: {
        async list() {
          return { data: {} };
        },
        async upload() {
          calls.push('upload bundle');

          return { data: { versionCode: 14 } };
        },
      },
      deobfuscationfiles: {
        async upload(mappingUpload) {
          calls.push(
            `upload ${mappingUpload.deobfuscationFileType} for ${mappingUpload.apkVersionCode} in ${mappingUpload.editId}`,
          );

          return { data: {} };
        },
      },
      tracks: {
        async list() {
          return { data: { tracks: [] } };
        },
        async get() {
          return { data: { track: 'internal', releases: [] } };
        },
        async update() {
          calls.push('update track');
        },
      },
      async commit() {
        calls.push('commit');
      },
    },
  };

  await releaseToPlay(client, {
    app: {
      name: 'Demo',
      packageName: 'com.demo.app',
      version: '1.2.0',
      versionCode: 1,
      track: 'production',
      projectPath: '.',
    },
    aabPath,
    mappingPath,
    versionCode: 14,
  });

  assert.deepEqual(calls, [
    'upload bundle',
    'upload proguard for 14 in edit-3',
    'update track',
    'commit',
  ]);
});

test('getPlayTrack opens an edit without committing and returns releases', async function track(): Promise<void> {
  const calls: string[] = [];
  const client: PlayEditClient = {
    edits: {
      async insert() {
        calls.push('insert');

        return { data: { id: 'read-edit' } };
      },
      async validate() {
        calls.push('validate');
      },
      bundles: {
        async list() {
          return { data: {} };
        },
        async upload() {
          calls.push('upload');

          return { data: { versionCode: 1 } };
        },
      },
      deobfuscationfiles: {
        async upload() {
          return { data: {} };
        },
      },
      tracks: {
        async list() {
          return { data: { tracks: [] } };
        },
        async get(trackLookup) {
          calls.push('get');
          assert.equal(trackLookup.editId, 'read-edit');
          assert.equal(trackLookup.track, 'production');

          return {
            data: {
              track: 'production',
              releases: [
                {
                  versionCodes: ['12'],
                  status: 'inProgress',
                  userFraction: 0.1,
                  releaseNotes: [{ language: 'en-US', text: 'Faster startup.' }],
                },
              ],
            },
          };
        },
        async update() {
          calls.push('update');
        },
      },
      async commit() {
        calls.push('commit');
      },
    },
  };
  const status = await getPlayTrack(client, 'com.demo.app', 'production');

  assert.deepEqual(calls, ['insert', 'get']);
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

function rolloutClient(releases: PlayRelease[]): {
  client: PlayEditClient;
  calls: string[];
  updated: PlayRelease[];
} {
  const calls: string[] = [];
  const updated: PlayRelease[] = [];

  return {
    calls,
    updated,
    client: {
      edits: {
        async insert() {
          calls.push('insert');

          return { data: { id: 'rollout-edit' } };
        },
        async validate() {
          calls.push('validate');
        },
        bundles: {
          async list() {
            return { data: {} };
          },
          async upload() {
            return { data: {} };
          },
        },
        deobfuscationfiles: {
          async upload() {
            return { data: {} };
          },
        },
        tracks: {
          async list() {
            return { data: { tracks: [] } };
          },
          async get() {
            calls.push('get');

            return { data: { track: 'production', releases } };
          },
          async update(trackUpdate) {
            calls.push('update');
            updated.push(...trackUpdate.requestBody.releases);
          },
        },
        async commit() {
          calls.push('commit');
        },
      },
    },
  };
}

test('releaseToPlay stops before any track change when the bundle has another version code', async function wrongVersionCode(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'launch-play-code-'));
  const aabPath = join(directory, 'app.aab');
  await writeFile(aabPath, 'aab');
  const fixture = rolloutClient([]);
  fixture.client.edits.bundles.upload = async function uploadOlderBundle() {
    fixture.calls.push('upload');

    return { data: { versionCode: 11 } };
  };

  await assert.rejects(
    function releaseWrongBundle() {
      return releaseToPlay(fixture.client, {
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
  assert.deepEqual(fixture.calls, ['insert', 'upload']);
});

test('setPlayRollout halts the active staged release and commits', async function halt(): Promise<void> {
  const fixture = rolloutClient([
    { versionCodes: ['12'], status: 'inProgress', userFraction: 0.05 },
    { versionCodes: ['11'], status: 'completed' },
  ]);
  const status = await setPlayRollout(fixture.client, {
    packageName: 'com.demo.app',
    track: 'production',
    status: 'halted',
  });

  assert.deepEqual(fixture.calls, ['insert', 'get', 'update', 'validate', 'commit']);
  assert.deepEqual(fixture.updated, [
    { versionCodes: ['12'], status: 'halted', userFraction: 0.05 },
    { versionCodes: ['11'], status: 'completed' },
  ]);
  assert.equal(status.releases[0]?.status, 'halted');
});

test('setPlayRollout resumes a halted staged release at its fraction', async function resume(): Promise<void> {
  const fixture = rolloutClient([{ versionCodes: ['12'], status: 'halted', userFraction: 0.1 }]);
  await setPlayRollout(fixture.client, {
    packageName: 'com.demo.app',
    track: 'production',
    status: 'resume',
  });

  assert.deepEqual(fixture.updated, [
    { versionCodes: ['12'], status: 'inProgress', userFraction: 0.1 },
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
    const fixture = rolloutClient([]);

    fixture.client.edits.tracks.get = async function getDetailedTrack() {
      const releases = [{ ...detailedRollout, status: startStatus }, draftWithoutBundle];

      return { data: { track: 'production', releases } };
    };

    await setPlayRollout(fixture.client, {
      packageName: 'com.demo.app',
      track: 'production',
      status: rolloutStatus,
    });

    assert.deepEqual(fixture.updated, [savedRollout, { ...draftWithoutBundle, versionCodes: [] }]);
  });
}

test('a completed rollout loses only its fraction and keeps every other detail', async function completeRollout(): Promise<void> {
  const fixture = rolloutClient([detailedRollout]);

  await setPlayRollout(fixture.client, {
    packageName: 'com.demo.app',
    track: 'production',
    status: 'completed',
  });

  const { userFraction: _stagedFraction, ...rolloutWithoutFraction } = detailedRollout;

  assert.deepEqual(fixture.updated, [{ ...rolloutWithoutFraction, status: 'completed' }]);
});

test('a promoted release keeps its name, update priority and notes', async function keepPromotedDetails(): Promise<void> {
  const fixture = promotionClient([
    {
      name: '1.1.0 (13)',
      versionCodes: ['13'],
      status: 'completed',
      releaseNotes: [{ language: 'en-US', text: 'Written in Play Console.' }],
      inAppUpdatePriority: 5,
    },
  ]);
  const { releaseNotes: _configuredNotes, ...appWithoutNotes } = promotedApp;

  await promotePlayRelease(fixture.client, {
    app: appWithoutNotes,
    versionCode: '13',
    fromTrack: 'internal',
  });

  assert.deepEqual(fixture.trackUpdates[0]?.releases, [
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
  const fixture = promotionClient([{ versionCodes: ['13'], status: 'completed' }]);

  fixture.client.edits.tracks.list = async function listTracksWithDraft() {
    const releases = [{ versionCodes: ['11'], status: 'completed' }, waitingDraft];

    return { data: { tracks: [{ track: 'production', releases }] } };
  };

  await promotePlayRelease(fixture.client, {
    app: promotedApp,
    versionCode: '13',
    fromTrack: 'internal',
  });

  const promotedReleases = fixture.trackUpdates[0]?.releases ?? [];

  assert.equal(promotedReleases.length, 2);
  assert.deepEqual(promotedReleases[0]?.versionCodes, ['13']);
  assert.deepEqual(promotedReleases[1], waitingDraft);
});

test('an upload keeps the drafts that wait on the internal track', async function keepDraftOnUpload(): Promise<void> {
  const waitingDraft = { name: 'Summer', versionCodes: [], status: 'draft' };
  const fixture = promotionClient([]);

  fixture.client.edits.bundles.upload = async function readUploadedVersion() {
    return { data: { versionCode: 13 } };
  };
  fixture.client.edits.tracks.list = async function listTracksWithDraft() {
    return { data: { tracks: [{ track: 'internal', releases: [waitingDraft] }] } };
  };

  await releaseToPlay(fixture.client, {
    app: promotedApp,
    aabPath: import.meta.filename,
    mappingPath: null,
    versionCode: 13,
  });

  const uploadedReleases = fixture.trackUpdates[0]?.releases ?? [];

  assert.equal(uploadedReleases.length, 2);
  assert.deepEqual(uploadedReleases[1], waitingDraft);
});

function promotionClient(internalReleases: PlayRelease[]): {
  client: PlayEditClient;
  calls: string[];
  trackUpdates: { track: string; releases: PlayRelease[] }[];
} {
  const calls: string[] = [];
  const trackUpdates: { track: string; releases: PlayRelease[] }[] = [];

  return {
    calls,
    trackUpdates,
    client: {
      edits: {
        async insert() {
          calls.push('insert');

          return { data: { id: 'promote-edit' } };
        },
        async validate() {
          calls.push('validate');
        },
        bundles: {
          async list() {
            return { data: {} };
          },
          async upload() {
            return { data: {} };
          },
        },
        deobfuscationfiles: {
          async upload() {
            return { data: {} };
          },
        },
        tracks: {
          async list() {
            return { data: { tracks: [] } };
          },
          async get(trackLookup) {
            calls.push(`get ${trackLookup.track}`);

            return { data: { track: trackLookup.track, releases: internalReleases } };
          },
          async update(trackUpdate) {
            calls.push(`update ${trackUpdate.track}`);
            trackUpdates.push({
              track: trackUpdate.track,
              releases: trackUpdate.requestBody.releases,
            });
          },
        },
        async commit() {
          calls.push('commit');
        },
      },
    },
  };
}

const promotedApp = {
  name: 'Demo',
  packageName: 'com.demo.app',
  version: '1.1.0',
  versionCode: 13,
  track: 'production',
  projectPath: '.',
  releaseNotes: { 'en-US': 'Faster startup.' },
  rolloutFraction: 0.1,
};

test('promotePlayRelease moves an internal build to the staged track and commits', async function promote(): Promise<void> {
  const fixture = promotionClient([{ versionCodes: ['13'], status: 'completed' }]);
  const trackStatus = await promotePlayRelease(fixture.client, {
    app: promotedApp,
    versionCode: '13',
    fromTrack: 'internal',
  });

  assert.deepEqual(fixture.calls, [
    'insert',
    'get internal',
    'update production',
    'validate',
    'commit',
  ]);
  assert.deepEqual(fixture.trackUpdates, [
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

test('promotePlayRelease refuses a version code that is not on internal', async function missingInternal(): Promise<void> {
  const fixture = promotionClient([{ versionCodes: ['12'], status: 'completed' }]);

  await assert.rejects(
    function promoteMissingBuild() {
      return promotePlayRelease(fixture.client, {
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
  assert.deepEqual(fixture.calls, ['insert', 'get internal']);
});

test('promotePlayRelease promotes from the chosen source track', async function promoteFromBeta(): Promise<void> {
  const fixture = promotionClient([{ versionCodes: ['13'], status: 'completed' }]);
  await promotePlayRelease(fixture.client, {
    app: promotedApp,
    versionCode: '13',
    fromTrack: 'beta',
  });

  assert.deepEqual(fixture.calls, [
    'insert',
    'get beta',
    'update production',
    'validate',
    'commit',
  ]);
});

test('promotePlayRelease names the source track when the version code is missing', async function missingBeta(): Promise<void> {
  const fixture = promotionClient([{ versionCodes: ['12'], status: 'completed' }]);

  await assert.rejects(
    function promoteMissingBetaBuild() {
      return promotePlayRelease(fixture.client, {
        app: promotedApp,
        versionCode: '13',
        fromTrack: 'beta',
      });
    },
    { message: 'Version code 13 is not on the beta track.' },
  );
});

test('listPlayTracks reads every track and its releases in one uncommitted edit', async function listTracks(): Promise<void> {
  const fixture = rolloutClient([]);
  fixture.client.edits.tracks.list = async function listTrackHistory(editLookup) {
    fixture.calls.push(`list ${editLookup.editId}`);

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
  const playTracks = await listPlayTracks(fixture.client, 'com.demo.app');

  assert.deepEqual(fixture.calls, ['insert', 'list rollout-edit']);
  assert.deepEqual(playTracks, [
    { track: 'production', releases: [{ versionCodes: ['11'], status: 'completed' }] },
    {
      track: 'beta',
      releases: [{ versionCodes: ['12'], status: 'inProgress', userFraction: 0.2 }],
    },
    { track: 'alpha', releases: [] },
  ]);
});
