import type { MigrationNote, MigrationNoteLevel } from '#src/migrate/migrated-setup';
import { isName, listWords, splitAtSpaces } from '#src/migrate/setup-words';

/** fastlane actions that a Launch command replaces, or that still need a person. */
interface LaneActionGroup {
  actionNames: string[];
  level: MigrationNoteLevel;
  launchStep: string;
}

const LANE_ACTION_GROUPS: LaneActionGroup[] = [
  {
    actionNames: ['build_app', 'build_ios_app', 'gym'],
    level: 'mapped',
    launchStep: 'launch upload builds and uploads the iOS app',
  },
  {
    actionNames: ['gradle', 'build_android_app'],
    level: 'mapped',
    launchStep: 'launch upload --platform android builds and uploads the Android app',
  },
  {
    actionNames: ['upload_to_testflight', 'pilot'],
    level: 'mapped',
    launchStep:
      'launch upload uploads to TestFlight, and launch testflight submit sends it to beta review',
  },
  {
    actionNames: ['upload_to_app_store', 'deliver', 'appstore'],
    level: 'mapped',
    launchStep: 'launch sync updates the listing, and launch submit sends the build to review',
  },
  {
    actionNames: ['upload_to_play_store', 'supply'],
    level: 'mapped',
    launchStep: 'launch upload --platform android uploads the build, and launch submit promotes it',
  },
  {
    actionNames: [
      'match',
      'sync_code_signing',
      'cert',
      'get_certificates',
      'sigh',
      'get_provisioning_profile',
    ],
    level: 'manual',
    launchStep:
      'make signing files with launch credentials certificates create and launch credentials profiles create',
  },
  {
    actionNames: [
      'capture_screenshots',
      'capture_ios_screenshots',
      'snapshot',
      'capture_android_screenshots',
      'screengrab',
      'frame_screenshots',
      'frameit',
    ],
    level: 'manual',
    launchStep:
      'Launch uploads the screenshots listed in ios.screenshots but does not take them; keep this lane to make the images',
  },
  {
    actionNames: ['increment_build_number', 'increment_version_code'],
    level: 'mapped',
    launchStep:
      'launch upload takes the next build number and version code from App Store Connect and Play',
  },
  {
    actionNames: ['increment_version_number'],
    level: 'manual',
    launchStep:
      'Launch does not raise the version; write ios.version and android.version in launch.config.ts',
  },
];

interface FastlaneLane {
  name: string;
  platform: string | null;
  laneCode: string;
}

export function listLaneNotes(fastfile: string | null): MigrationNote[] {
  if (fastfile == null) {
    return [];
  }

  const notes: MigrationNote[] = [];
  const customLaneNames: string[] = [];

  for (const lane of listFastlaneLanes(fastfile)) {
    const laneName = pickLaneName(lane);
    const laneWords = listWords(lane.laneCode);
    let hasKnownAction = false;

    for (const actionGroup of LANE_ACTION_GROUPS) {
      const calledActionNames = actionGroup.actionNames.filter(function isCalledInLane(actionName) {
        return laneWords.includes(actionName);
      });

      if (calledActionNames.length > 0) {
        hasKnownAction = true;
        notes.push({
          level: actionGroup.level,
          message: `Lane ${laneName} runs ${calledActionNames.join(', ')}: ${actionGroup.launchStep}.`,
        });
      }
    }

    if (!hasKnownAction) {
      customLaneNames.push(laneName);
    }
  }

  if (customLaneNames.length > 0) {
    notes.push({
      level: 'manual',
      message: `Lanes ${customLaneNames.join(', ')} run steps Launch does not know. Keep them in fastlane or move them to a script.`,
    });
  }

  return notes;
}

function pickLaneName(lane: FastlaneLane): string {
  if (lane.platform != null) {
    return `${lane.platform} ${lane.name}`;
  }

  return lane.name;
}

/** Each lane with the code from its opening line to the next lane, and the platform block it sits in. */
function listFastlaneLanes(fastfile: string): FastlaneLane[] {
  const lanes: FastlaneLane[] = [];
  let platform: string | null = null;

  for (const line of fastfile.split('\n')) {
    platform = findBlockName(line, ['platform']) ?? platform;

    const laneName = findBlockName(line, ['lane', 'private_lane']);

    if (laneName != null) {
      lanes.push({ name: laneName, platform, laneCode: '' });
    }

    const openLane = lanes.at(-1);

    if (openLane != null) {
      openLane.laneCode += `${line}\n`;
    }
  }

  return lanes;
}

/** The name in a line that opens a block, such as beta in `lane :beta do |options|`. */
function findBlockName(line: string, blockKeywords: readonly string[]): string | null {
  const [keyword, nameWithColon, blockStart] = splitAtSpaces(line);
  const isBlockLine = keyword != null && blockKeywords.includes(keyword);

  if (!isBlockLine || nameWithColon == null || blockStart == null) {
    return null;
  }

  const name = nameWithColon.slice(1);
  const opensBlock = blockStart.startsWith('do') && listWords(blockStart)[0] == 'do';

  if (!nameWithColon.startsWith(':') || !isName(name) || !opensBlock) {
    return null;
  }

  return name;
}
