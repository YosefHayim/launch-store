import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import type { AppStoreApp } from '#src/cli/init/session';
import { createAppIdSuggestion, createPackageNameSuggestion } from '#src/cli/init/app-ids';
import { runInitCommand } from '#src/cli/init/command';
import { runCli } from '#src/cli/main';
import type { CliUi, FindAnswerProblem } from '#src/cli/ui';
import { getKeychainSecret, saveKeychainSecret } from '#src/keychain';
import { parseAppleCredentials } from '#src/store-credentials';
import { createMemoryKeychain } from '#src/keychain.fake';
import { createLaunchSettingsFileCode } from '#src/settings/settings-file';
import { loadLaunchSettings } from '#src/settings/launch-settings';

describe('createAppIdSuggestion', function describeAppIdSuggestion() {
  it('reverses the domain and adds the app name', function suggestFromDomain() {
    assert.equal(createAppIdSuggestion('acme.com', 'Cal Friend AI'), 'com.acme.calfriendai');
  });

  it('drops the web address, www, and characters the stores reject', function cleanDomain() {
    assert.equal(
      createAppIdSuggestion('https://www.Acme-Labs.co.uk/about', 'Demo_App!'),
      'uk.co.acmelabs.demoapp',
    );
  });

  it('starts each part with a letter', function startPartsWithLetters() {
    assert.equal(createAppIdSuggestion('42labs.io', '3D Viewer'), 'io.labs.dviewer');
  });

  it('names the app part app when the app name has no letters', function useAppForDigitsOnly() {
    assert.equal(createAppIdSuggestion('acme.com', '2048'), 'com.acme.app');
  });

  it('rejects a domain with no letters', function rejectEmptyDomain() {
    assert.throws(
      function suggestWithoutDomain() {
        return createAppIdSuggestion('---', 'Demo');
      },
      { message: '--- has no letters to use in an app ID. Enter a domain such as acme.com.' },
    );
  });
});

interface ScriptedAnswers {
  [questionStart: string]: string | string[] | boolean | null;
}

/** Answers each question by the start of its message, runs the question's check, and keeps what it printed. */
interface ScriptedUi {
  ui: CliUi;
  printedSteps: string[];
  printedWarnings: string[];
  askedQuestions: string[];
}

/** The answer that takes the question's suggested answer, like pressing Enter. */
const SUGGESTED_ANSWER = 'take the suggested answer';

function createScriptedUi(answers: ScriptedAnswers): ScriptedUi {
  const printedSteps: string[] = [];
  const printedWarnings: string[] = [];
  const askedQuestions: string[] = [];

  function findAnswer(message: string): string | string[] | boolean | null {
    askedQuestions.push(message);

    const answerStart = Object.keys(answers).find(function isAnswerFor(questionStart) {
      return message.startsWith(questionStart);
    });
    const hasNoAnswer = answerStart == null;

    if (hasNoAnswer) {
      throw new Error(`No scripted answer for: ${message}`);
    }

    return answers[answerStart] ?? null;
  }

  function findTypedAnswer(
    message: string,
    suggestedAnswer: string | null | undefined,
  ): string | null {
    const answer = findAnswer(message);
    const isSuggestionTaken = answer == SUGGESTED_ANSWER;

    if (isSuggestionTaken) {
      return suggestedAnswer ?? null;
    }

    const isTypedAnswer = typeof answer == 'string' || answer == null;

    if (!isTypedAnswer) {
      throw new Error(`The answer for ${message} is not typed text.`);
    }

    return answer;
  }

  function checkAnswer(answer: string, findAnswerProblem: FindAnswerProblem | undefined): void {
    const problem = findAnswerProblem?.(answer) ?? null;
    const hasProblem = problem != null;

    if (hasProblem) {
      throw new Error(problem);
    }
  }

  const ui: CliUi = {
    intro() {},
    outro() {},
    step(message) {
      printedSteps.push(message);
    },
    warn(message) {
      printedWarnings.push(message);
    },
    error() {},
    note() {},
    async askQuestion(message, suggestedAnswer, findAnswerProblem) {
      const answer = findTypedAnswer(message, suggestedAnswer);
      const isAnswerMissing = answer == null;

      if (isAnswerMissing) {
        throw new Error(`${message} needs an answer.`);
      }

      checkAnswer(answer, findAnswerProblem);

      return answer;
    },
    async askOptionalQuestion(message, suggestedAnswer, findAnswerProblem) {
      const answer = findTypedAnswer(message, suggestedAnswer);
      const isAnswerSkipped = answer == null || answer.length == 0;

      if (isAnswerSkipped) {
        return null;
      }

      checkAnswer(answer, findAnswerProblem);

      return answer;
    },
    async askFilePath(message, findFileProblem) {
      const filePath = findTypedAnswer(message, null);
      const isPathMissing = filePath == null;

      if (isPathMissing) {
        throw new Error(`${message} needs a path.`);
      }

      const problem = await findFileProblem(filePath);
      const hasProblem = problem != null;

      if (hasProblem) {
        throw new Error(problem);
      }

      return filePath;
    },
    async select(message, _choices, chosenValue) {
      const answer = findTypedAnswer(message, chosenValue);
      const isAnswerMissing = answer == null;

      if (isAnswerMissing) {
        throw new Error(`${message} needs a choice.`);
      }

      return answer;
    },
    async chooseMany(message) {
      const answer = findAnswer(message);
      const isList = Array.isArray(answer);

      if (!isList) {
        throw new Error(`The answer for ${message} is not a list.`);
      }

      return answer;
    },
    async confirm(message) {
      const answer = findAnswer(message);
      const isYesOrNo = typeof answer == 'boolean';

      if (!isYesOrNo) {
        throw new Error(`The answer for ${message} is not yes or no.`);
      }

      return answer;
    },
    async waitFor(_message, load) {
      return load();
    },
  };

  return { ui, printedSteps, printedWarnings, askedQuestions };
}

const FAKE_PRIVATE_KEY = '-----BEGIN PRIVATE KEY-----\nnot-a-real-key\n-----END PRIVATE KEY-----\n';
const FAKE_SERVICE_ACCOUNT = JSON.stringify({
  type: 'service_account',
  client_email: 'uploader@demo.iam.gserviceaccount.com',
  private_key: '-----BEGIN PRIVATE KEY-----\nnot-a-real-key\n-----END PRIVATE KEY-----\n',
});

interface InitProject {
  projectFolder: string;
  appleKeyPath: string;
  playKeyPath: string;
}

/** A project folder with an app.json and the two key files init asks for. */
async function createInitProject(): Promise<InitProject> {
  const projectFolder = await mkdtemp(join(tmpdir(), 'launch-init-'));
  const appleKeyPath = join(projectFolder, 'AuthKey_ABC123XYZ9.p8');
  const playKeyPath = join(projectFolder, 'play-service-account.json');

  await writeFile(
    join(projectFolder, 'app.json'),
    JSON.stringify({
      expo: { name: 'Demo', version: '2.0.0', ios: { bundleIdentifier: 'com.old.demo' } },
    }),
  );
  await writeFile(appleKeyPath, FAKE_PRIVATE_KEY);
  await writeFile(playKeyPath, FAKE_SERVICE_ACCOUNT);

  return { projectFolder, appleKeyPath, playKeyPath };
}

async function listDemoApps(): Promise<AppStoreApp[]> {
  return [{ name: 'Demo', bundleId: 'com.acme.demo' }];
}

function createFirstRunAnswers(initProject: InitProject): ScriptedAnswers {
  return {
    'Which platforms': 'both',
    'Project root': SUGGESTED_ANSWER,
    'Project name': SUGGESTED_ANSWER,
    'Path to the App Store Connect API key': initProject.appleKeyPath,
    'Key ID': SUGGESTED_ANSWER,
    'Issuer ID': 'issuer-1',
    'Which App Store Connect app': 'com.acme.demo',
    'iOS version': SUGGESTED_ANSWER,
    'iOS build number': SUGGESTED_ANSWER,
    'Xcode scheme': SUGGESTED_ANSWER,
    'Release after App Store approval': SUGGESTED_ANSWER,
    'Android package name': SUGGESTED_ANSWER,
    'Android version name': SUGGESTED_ANSWER,
    'Android version code': SUGGESTED_ANSWER,
    'Play track': SUGGESTED_ANSWER,
    'Release notes for en-US': '',
    'Staged rollout fraction': '',
    'Path to the Play service account key': initProject.playKeyPath,
  };
}

async function saveCommentedSettingsFile(initProject: InitProject): Promise<string> {
  const settingsPath = join(initProject.projectFolder, 'launch.config.ts');
  const settingsFileCode = createLaunchSettingsFileCode({
    name: 'Demo',
    projectPath: '.',
    ios: {
      name: 'Demo',
      bundleId: 'com.acme.demo',
      version: '1.0.0',
      buildNumber: 1,
      scheme: 'Demo',
      projectPath: '.',
    },
  });

  await writeFile(settingsPath, `// Ask Dana before you change the version.\n${settingsFileCode}`);

  return settingsPath;
}

describe('runInitCommand', function describeInitCommand() {
  it('writes the config and saves both keys on the first run', async function runFirstInit() {
    const initProject = await createInitProject();
    const scriptedUi = createScriptedUi(createFirstRunAnswers(initProject));
    const memoryKeychain = createMemoryKeychain();

    const settings = await runInitCommand({
      ui: scriptedUi.ui,
      cwd: initProject.projectFolder,
      keychainRunner: memoryKeychain.keychainRunner,
      listAppleApps: listDemoApps,
    });

    assert.equal(settings.ios?.bundleId, 'com.acme.demo');
    assert.equal(settings.ios?.version, '2.0.0');
    assert.equal(settings.android?.packageName, 'com.acme.demo');
    assert.equal(settings.android?.releaseNotes, undefined);
    assert.equal(settings.android?.rolloutFraction, undefined);

    const savedSettings = await loadLaunchSettings(
      join(initProject.projectFolder, 'launch.config.ts'),
    );

    assert.deepEqual(savedSettings, settings);
    assert.deepEqual(
      parseAppleCredentials(
        (await getKeychainSecret(memoryKeychain.keychainRunner, 'apple')) ?? '',
      ),
      {
        keyId: 'ABC123XYZ9',
        issuerId: 'issuer-1',
        privateKey: FAKE_PRIVATE_KEY,
      },
    );
    assert.equal(
      await getKeychainSecret(memoryKeychain.keychainRunner, 'google:com.acme.demo'),
      FAKE_SERVICE_ACCOUNT,
    );
  });

  it('says where each key is saved without printing the key', async function printKeyPlaces() {
    const initProject = await createInitProject();
    const scriptedUi = createScriptedUi(createFirstRunAnswers(initProject));

    await runInitCommand({
      ui: scriptedUi.ui,
      cwd: initProject.projectFolder,
      keychainRunner: createMemoryKeychain().keychainRunner,
      listAppleApps: listDemoApps,
    });

    const printedLines = [...scriptedUi.printedSteps, ...scriptedUi.printedWarnings].join('\n');

    assert.match(printedLines, /security find-generic-password -s launch -a apple/);
    assert.match(
      printedLines,
      /security find-generic-password -s launch -a google:com\.acme\.demo/,
    );
    assert.doesNotMatch(printedLines, /not-a-real-key/);
    assert.match(printedLines, /app\.json has ios\.bundleIdentifier com\.old\.demo/);
  });

  it('asks only about the release when the re-run picks it', async function changeAndroidReleaseOnly() {
    const initProject = await createInitProject();
    const memoryKeychain = createMemoryKeychain();
    const firstRunAnswers = createFirstRunAnswers(initProject);

    firstRunAnswers['Release notes for en-US'] = 'First notes';

    const firstSettings = await runInitCommand({
      ui: createScriptedUi(firstRunAnswers).ui,
      cwd: initProject.projectFolder,
      keychainRunner: memoryKeychain.keychainRunner,
      listAppleApps: listDemoApps,
    });
    const reRunUi = createScriptedUi({
      'launch.config.ts exists': ['androidRelease'],
      'Android version name': '2.1.0',
      'Android version code': '7',
      'Play track': 'internal',
      'Release notes for en-US': '',
      'Staged rollout fraction': '0.2',
      'Rewrite launch.config.ts': true,
    });

    const settings = await runInitCommand({
      ui: reRunUi.ui,
      cwd: initProject.projectFolder,
      keychainRunner: memoryKeychain.keychainRunner,
      listAppleApps: listDemoApps,
    });

    assert.deepEqual(settings.ios, firstSettings.ios);
    assert.equal(settings.android?.version, '2.1.0');
    assert.equal(settings.android?.versionCode, 7);
    assert.equal(settings.android?.track, 'internal');
    assert.equal(settings.android?.releaseNotes, undefined);
    assert.equal(settings.android?.rolloutFraction, 0.2);
    assert.equal(reRunUi.askedQuestions.length, 7);
  });

  it('warns that comments are lost and asks once before it changes an existing file', async function confirmRewrite() {
    const initProject = await createInitProject();
    const settingsPath = await saveCommentedSettingsFile(initProject);
    const scriptedUi = createScriptedUi({
      'launch.config.ts exists': ['project'],
      'Project root': SUGGESTED_ANSWER,
      'Project name': 'Renamed Demo',
      'Rewrite launch.config.ts with your answers?': true,
    });

    await runInitCommand({
      ui: scriptedUi.ui,
      cwd: initProject.projectFolder,
      keychainRunner: createMemoryKeychain().keychainRunner,
      listAppleApps: listDemoApps,
    });

    const rewrittenFileCode = await readFile(settingsPath, 'utf8');

    assert.ok(rewrittenFileCode.includes('name: "Renamed Demo"'));
    assert.deepEqual(scriptedUi.printedWarnings, [
      'Rewriting launch.config.ts drops its comments and formatting.',
    ]);
    assert.deepEqual(scriptedUi.askedQuestions.slice(-1), [
      'Rewrite launch.config.ts with your answers?',
    ]);
  });

  it('leaves the file and its comments as they were when the rewrite is declined', async function declineRewrite() {
    const initProject = await createInitProject();
    const settingsPath = await saveCommentedSettingsFile(initProject);
    const savedFileCode = await readFile(settingsPath, 'utf8');
    const scriptedUi = createScriptedUi({
      'launch.config.ts exists': ['project'],
      'Project root': SUGGESTED_ANSWER,
      'Project name': 'Renamed Demo',
      'Rewrite launch.config.ts with your answers?': false,
    });

    await assert.rejects(
      runInitCommand({
        ui: scriptedUi.ui,
        cwd: initProject.projectFolder,
        keychainRunner: createMemoryKeychain().keychainRunner,
        listAppleApps: listDemoApps,
      }),
      { message: 'Cancelled.' },
    );

    assert.equal(await readFile(settingsPath, 'utf8'), savedFileCode);
  });

  it('leaves the config alone when the re-run picks nothing', async function changeNothing() {
    const initProject = await createInitProject();
    const memoryKeychain = createMemoryKeychain();

    const firstSettings = await runInitCommand({
      ui: createScriptedUi(createFirstRunAnswers(initProject)).ui,
      cwd: initProject.projectFolder,
      keychainRunner: memoryKeychain.keychainRunner,
      listAppleApps: listDemoApps,
    });
    const settings = await runInitCommand({
      ui: createScriptedUi({ 'launch.config.ts exists': [] }).ui,
      cwd: initProject.projectFolder,
      keychainRunner: memoryKeychain.keychainRunner,
      listAppleApps: listDemoApps,
    });

    assert.deepEqual(settings, firstSettings);
  });

  it('opens the settings file --config names', async function openNamedSettingsFile() {
    const initProject = await createInitProject();
    const settingsPath = join(initProject.projectFolder, 'other.config.ts');
    const savedFileCode = createLaunchSettingsFileCode({
      name: 'Demo',
      projectPath: initProject.projectFolder,
      ios: {
        name: 'Demo',
        bundleId: 'com.acme.demo',
        version: '1.0.0',
        buildNumber: 1,
        scheme: 'Demo',
        projectPath: initProject.projectFolder,
      },
    });
    const scriptedUi = createScriptedUi({
      'other.config.ts exists': ['project'],
      'Project root': SUGGESTED_ANSWER,
      'Project name': 'Renamed Demo',
      'Rewrite other.config.ts': true,
    });

    await writeFile(settingsPath, savedFileCode);
    await runCli(['init', '--config', settingsPath], { ui: scriptedUi.ui });

    const settings = await readFile(settingsPath, 'utf8');

    assert.ok(settings.includes('name: "Renamed Demo"'));
  });

  it('creates the named settings file and leaves launch.config.ts alone', async function createNamedSettingsFile() {
    const initProject = await createInitProject();
    const mainSettingsPath = join(initProject.projectFolder, 'launch.config.ts');
    const mainFileCode = 'export default {};\n';

    await writeFile(mainSettingsPath, mainFileCode);

    const settings = await runInitCommand({
      ui: createScriptedUi(createFirstRunAnswers(initProject)).ui,
      cwd: initProject.projectFolder,
      settingsPath: 'other.config.ts',
      keychainRunner: createMemoryKeychain().keychainRunner,
      listAppleApps: listDemoApps,
    });
    const savedSettings = await loadLaunchSettings(
      join(initProject.projectFolder, 'other.config.ts'),
    );

    assert.deepEqual(savedSettings, settings);
    assert.equal(await readFile(mainSettingsPath, 'utf8'), mainFileCode);
  });

  it('stops before the first question when the folder of --config does not exist', async function rejectMissingFolder() {
    const initProject = await createInitProject();
    const scriptedUi = createScriptedUi(createFirstRunAnswers(initProject));
    const memoryKeychain = createMemoryKeychain();

    await assert.rejects(
      runInitCommand({
        ui: scriptedUi.ui,
        cwd: initProject.projectFolder,
        settingsPath: 'settings/launch.config.ts',
        keychainRunner: memoryKeychain.keychainRunner,
        listAppleApps: listDemoApps,
      }),
      {
        message: `Cannot open the folder ${join(initProject.projectFolder, 'settings')}. Check that it exists, then run launch init again.`,
      },
    );
    assert.deepEqual(scriptedUi.askedQuestions, []);
    assert.equal(memoryKeychain.storedSecrets.size, 0);
  });

  it('names the file it would replace when that file does not load', async function nameBrokenSettingsFile() {
    const initProject = await createInitProject();
    const brokenFileCode = 'export default {};\n';
    const settingsPath = join(initProject.projectFolder, 'other.config.ts');
    const scriptedUi = createScriptedUi({ 'Start over and replace other.config.ts?': false });

    await writeFile(settingsPath, brokenFileCode);
    await assert.rejects(
      runInitCommand({ ui: scriptedUi.ui, settingsPath, listAppleApps: listDemoApps }),
      { message: 'Cancelled.' },
    );

    assert.equal(await readFile(settingsPath, 'utf8'), brokenFileCode);
    assert.deepEqual(scriptedUi.askedQuestions, [
      'Start over and replace other.config.ts? All its settings and comments are lost. Say no to fix the file by hand.',
    ]);
  });

  it('says what to do in CI when the settings file is broken and nobody can answer', async function explainMissingTerminal() {
    const initProject = await createInitProject();
    const settingsPath = join(initProject.projectFolder, 'launch.config.ts');
    const launchScript = join(import.meta.dirname, '..', 'main.ts');

    await writeFile(settingsPath, 'export default {};\n');

    // A real run without a terminal. It stops at the first question, before any saved key is read.
    const launchRun = spawnSync(
      process.execPath,
      ['--conditions=development', launchScript, 'init', '--config', settingsPath],
      { cwd: initProject.projectFolder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );

    assert.equal(launchRun.status, 1);
    assert.ok(
      launchRun.stderr.includes('Error: launch init asks questions, so it needs a terminal.'),
    );
    assert.ok(!launchRun.stderr.includes('--yes'));
  });

  it('asks for the .p8 file again when the saved Apple key holds a path', async function replaceBrokenAppleKey() {
    const initProject = await createInitProject();
    const memoryKeychain = createMemoryKeychain();

    await saveKeychainSecret(
      memoryKeychain.keychainRunner,
      'apple',
      JSON.stringify({
        keyId: 'OLD',
        issuerId: 'issuer-0',
        privateKey: '~/Downloads/AuthKey_OLD.p8',
      }),
    );

    const scriptedUi = createScriptedUi(createFirstRunAnswers(initProject));

    await runInitCommand({
      ui: scriptedUi.ui,
      cwd: initProject.projectFolder,
      keychainRunner: memoryKeychain.keychainRunner,
      listAppleApps: listDemoApps,
    });

    assert.ok(
      scriptedUi.printedWarnings.some(function isBrokenKeyWarning(warning) {
        return warning.startsWith('The saved Apple key has no .p8 private key');
      }),
    );
    assert.equal(
      parseAppleCredentials((await getKeychainSecret(memoryKeychain.keychainRunner, 'apple')) ?? '')
        .privateKey,
      FAKE_PRIVATE_KEY,
    );
  });

  it('rejects a key path that is not a .p8 private key', async function rejectWrongKeyFile() {
    const initProject = await createInitProject();
    const firstRunAnswers = createFirstRunAnswers(initProject);

    firstRunAnswers['Path to the App Store Connect API key'] = initProject.playKeyPath;

    await assert.rejects(
      runInitCommand({
        ui: createScriptedUi(firstRunAnswers).ui,
        cwd: initProject.projectFolder,
        keychainRunner: createMemoryKeychain().keychainRunner,
        listAppleApps: listDemoApps,
      }),
      { message: /That file is not a \.p8 private key/ },
    );
  });

  it('refuses a key path that is a folder, a named pipe, or a file over 64 KB', async function rejectNonKeyFiles() {
    const initProject = await createInitProject();
    const namedPipePath = join(initProject.projectFolder, 'AuthKey_PIPE.p8');
    const bigKeyPath = join(initProject.projectFolder, 'AuthKey_BIG.p8');

    execFileSync('mkfifo', [namedPipePath]);
    await writeFile(bigKeyPath, FAKE_PRIVATE_KEY + 'A'.repeat(64 * 1024));

    for (const refusedPath of [initProject.projectFolder, namedPipePath, bigKeyPath]) {
      const firstRunAnswers = createFirstRunAnswers(initProject);

      firstRunAnswers['Path to the App Store Connect API key'] = refusedPath;

      // biome-ignore lint/performance/noAwaitInLoops: one refused path at a time names the path that failed.
      await assert.rejects(
        runInitCommand({
          ui: createScriptedUi(firstRunAnswers).ui,
          cwd: initProject.projectFolder,
          keychainRunner: createMemoryKeychain().keychainRunner,
          listAppleApps: listDemoApps,
        }),
        { message: /No readable key file at that path/ },
      );
    }
  });

  it('checks the key file again when it changes after the prompt accepted it', async function rejectSwappedKeyFile() {
    const initProject = await createInitProject();
    const scriptedUi = createScriptedUi(createFirstRunAnswers(initProject)).ui;
    const memoryKeychain = createMemoryKeychain();
    const acceptingUi: CliUi = {
      ...scriptedUi,
      async askFilePath(message, findFileProblem) {
        const filePath = await scriptedUi.askFilePath(message, findFileProblem);

        await writeFile(filePath, FAKE_SERVICE_ACCOUNT);

        return filePath;
      },
    };

    await assert.rejects(
      runInitCommand({
        ui: acceptingUi,
        cwd: initProject.projectFolder,
        keychainRunner: memoryKeychain.keychainRunner,
        listAppleApps: listDemoApps,
      }),
      { message: /That file is not a \.p8 private key/ },
    );
    assert.equal(await getKeychainSecret(memoryKeychain.keychainRunner, 'apple'), null);
  });

  it('types a new bundle ID with a domain suggestion when no apps are listed', async function typeNewBundleId() {
    const initProject = await createInitProject();
    const firstRunAnswers = createFirstRunAnswers(initProject);

    await writeFile(
      join(initProject.projectFolder, 'app.json'),
      JSON.stringify({ expo: { name: 'Demo' } }),
    );
    delete firstRunAnswers['Which App Store Connect app'];
    firstRunAnswers['Your domain'] = 'acme.io';
    firstRunAnswers['iOS bundle ID'] = SUGGESTED_ANSWER;

    const settings = await runInitCommand({
      ui: createScriptedUi(firstRunAnswers).ui,
      cwd: initProject.projectFolder,
      keychainRunner: createMemoryKeychain().keychainRunner,
      async listAppleApps() {
        return [];
      },
    });

    assert.equal(settings.ios?.bundleId, 'io.acme.demo');
    assert.equal(settings.android?.packageName, 'io.acme.demo');
  });

  it('refuses a bundle ID the App Store would not accept', async function rejectBadBundleId() {
    const initProject = await createInitProject();

    for (const refusedBundleId of ['demo', 'com.acme_labs.demo', 'com..demo']) {
      const firstRunAnswers = createFirstRunAnswers(initProject);

      firstRunAnswers['iOS bundle ID'] = refusedBundleId;

      // biome-ignore lint/performance/noAwaitInLoops: one refused ID at a time names the ID that failed.
      await assert.rejects(
        runInitCommand({
          ui: createScriptedUi(firstRunAnswers).ui,
          cwd: initProject.projectFolder,
          keychainRunner: createMemoryKeychain().keychainRunner,
          async listAppleApps() {
            return [];
          },
        }),
        {
          message:
            'Use letters, digits, and hyphens, in two or more parts split by dots, such as com.acme.demo.',
        },
      );
    }
  });

  it('refuses a package name Google Play would not accept', async function rejectBadPackageName() {
    const initProject = await createInitProject();

    for (const refusedPackageName of ['demo', 'com.1acme.demo', 'com.acme-labs.demo']) {
      const firstRunAnswers = createFirstRunAnswers(initProject);

      firstRunAnswers['Android package name'] = refusedPackageName;

      // biome-ignore lint/performance/noAwaitInLoops: one refused name at a time names the one that failed.
      await assert.rejects(
        runInitCommand({
          ui: createScriptedUi(firstRunAnswers).ui,
          cwd: initProject.projectFolder,
          keychainRunner: createMemoryKeychain().keychainRunner,
          listAppleApps: listDemoApps,
        }),
        {
          message:
            'Use two or more parts split by dots. Each part starts with a letter and holds only letters, digits, and underscores, such as com.acme.demo.',
        },
      );
    }
  });

  it('suggests no Key ID when the file name does not hold one', async function skipKeyIdSuggestion() {
    const initProject = await createInitProject();
    const firstRunAnswers = createFirstRunAnswers(initProject);
    const renamedKeyPath = join(initProject.projectFolder, 'AuthKey_my-key.p8');

    await writeFile(renamedKeyPath, FAKE_PRIVATE_KEY);
    firstRunAnswers['Path to the App Store Connect API key'] = renamedKeyPath;

    await assert.rejects(
      runInitCommand({
        ui: createScriptedUi(firstRunAnswers).ui,
        cwd: initProject.projectFolder,
        keychainRunner: createMemoryKeychain().keychainRunner,
        listAppleApps: listDemoApps,
      }),
      function isKeyIdAnswerMissing(error: Error) {
        return error.message.startsWith('Key ID') && error.message.endsWith('needs an answer.');
      },
    );
  });
});

describe('createPackageNameSuggestion', function describePackageNameSuggestion() {
  it('drops the hyphens a package name may not hold', function dropHyphens() {
    assert.equal(
      createPackageNameSuggestion('com.jts-calfriend-ai.appname'),
      'com.jtscalfriendai.appname',
    );
  });

  it('gives null when fewer than two parts are left', function rejectShortBundleId() {
    assert.equal(createPackageNameSuggestion('123.demo'), null);
  });
});
