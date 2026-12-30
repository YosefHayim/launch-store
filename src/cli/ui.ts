// @clack/prompts is the only interactive dependency. No raw terminal handling.

import { homedir } from 'node:os';

import {
  confirm,
  intro,
  isCancel,
  isTTY,
  log,
  multiselect,
  note,
  outro,
  path,
  select,
  spinner,
  type TextOptions,
  text,
} from '@clack/prompts';

import type { ManualBlocker } from '#src/preflight/manual-blockers';

export interface PromptOption {
  value: string;
  label: string;
  hint?: string;
}

export interface CliUi {
  intro(message: string): void;
  outro(message: string): void;
  step(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  note(message: string, title?: string): void;
  /** A required answer. findAnswerProblem returns why an answer is wrong, or null when it is fine. */
  askQuestion(
    message: string,
    suggestedAnswer?: string | null,
    findAnswerProblem?: FindAnswerProblem,
  ): Promise<string>;
  /** An answer the user may skip with Enter, which gives null. */
  askOptionalQuestion(
    message: string,
    suggestedAnswer?: string | null,
    findAnswerProblem?: FindAnswerProblem,
  ): Promise<string | null>;
  /** A file path, typed in the open with Tab completion; the check may read the file. */
  askFilePath(message: string, findFileProblem: FindFileProblem): Promise<string>;
  select(
    message: string,
    choices: readonly PromptOption[],
    chosenValue?: string | null,
  ): Promise<string>;
  /** Any number of choices, none required. */
  chooseMany(
    message: string,
    choices: readonly PromptOption[],
    chosenValues?: readonly string[],
  ): Promise<string[]>;
  /** adviceWithoutTerminal is the error when nobody can answer; it says to add --yes by default. */
  confirm(message: string, adviceWithoutTerminal?: string): Promise<boolean>;
  /** Shows a spinner with the message while load runs, then clears it. */
  waitFor<Loaded>(message: string, load: () => Promise<Loaded>): Promise<Loaded>;
}

export type FindAnswerProblem = (answer: string) => string | null;

export type FindFileProblem = (filePath: string) => Promise<string | null>;

// Store names, API error messages, and file contents can hold escape codes that move the
// cursor, change colors, or flip the text direction. Every message this file prints goes
// through removeTerminalControls, so those codes reach the terminal as nothing.
export function createCliUi(): CliUi {
  return {
    intro: showIntro,
    outro: showOutro,
    step(message) {
      log.step(removeTerminalControls(message));
    },
    warn(message) {
      log.warn(removeTerminalControls(message));
    },
    error(message) {
      log.error(removeTerminalControls(message));
    },
    note: showNote,
    askQuestion,
    askOptionalQuestion,
    askFilePath,
    select: askSelect,
    chooseMany,
    confirm: askConfirm,
    waitFor,
  };
}

/**
 * Whether a terminal would act on the character instead of showing it: a control character such
 * as ESC, or a mark that flips the text direction. New lines and tabs are fine.
 * @see https://www.unicode.org/charts/PDF/U0080.pdf
 */
function isTerminalControl(character: string): boolean {
  if (character == '\n' || character == '\t') {
    return false;
  }

  const isControlCode = character < ' ' || (character >= '\u007F' && character <= '\u009F');
  const isDirectionMark =
    (character >= '\u202A' && character <= '\u202E') ||
    (character >= '\u2066' && character <= '\u2069');

  return isControlCode || isDirectionMark;
}

/** The message without control characters and text-direction marks; new lines and tabs stay. */
export function removeTerminalControls(message: string): string {
  const shownCharacters = Array.from(message).filter(function isShown(character) {
    return !isTerminalControl(character);
  });

  return shownCharacters.join('');
}

/**
 * The line with each control character and text-direction mark written as a \\uXXXX escape, so
 * the terminal cannot act on it and a JSON line still parses to the same text.
 */
export function escapeTerminalControls(line: string): string {
  const safeCharacters = Array.from(line, function escapeControl(character) {
    if (isTerminalControl(character)) {
      return `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`;
    }

    return character;
  });

  return safeCharacters.join('');
}

function showIntro(message: string): void {
  intro(removeTerminalControls(message));
}

function showOutro(message: string): void {
  outro(removeTerminalControls(message));
}

function showNote(message: string, title?: string): void {
  if (title != null) {
    note(removeTerminalControls(message), removeTerminalControls(title));

    return;
  }

  note(removeTerminalControls(message));
}

async function askQuestion(
  message: string,
  suggestedAnswer?: string | null,
  findAnswerProblem?: FindAnswerProblem,
): Promise<string> {
  requireTerminalForSetup();
  const questionPrompt: TextOptions = {
    message: removeTerminalControls(message),
    validate: function findRequiredAnswerProblem(answer) {
      const isEmptyAnswer = answer == null || answer.trim().length == 0;

      if (isEmptyAnswer) {
        return 'Type an answer.';
      }

      return pickShownProblem(findAnswerProblem?.(answer.trim()) ?? null);
    },
  };

  if (suggestedAnswer != null) {
    questionPrompt.initialValue = removeTerminalControls(suggestedAnswer);
  }

  const answer = await text(questionPrompt);

  return requireTypedAnswer(answer, message).trim();
}

async function askOptionalQuestion(
  message: string,
  suggestedAnswer?: string | null,
  findAnswerProblem?: FindAnswerProblem,
): Promise<string | null> {
  requireTerminalForSetup();
  const questionPrompt: TextOptions = {
    message: removeTerminalControls(message),
    validate: function findOptionalAnswerProblem(answer) {
      const isEmptyAnswer = answer == null || answer.trim().length == 0;

      if (isEmptyAnswer) {
        return undefined;
      }

      return pickShownProblem(findAnswerProblem?.(answer.trim()) ?? null);
    },
  };

  if (suggestedAnswer != null) {
    questionPrompt.initialValue = removeTerminalControls(suggestedAnswer);
  }

  const answer = await text(questionPrompt);

  rejectCancellation(answer, message);

  const isSkipped = typeof answer != 'string' || answer.trim().length == 0;

  if (isSkipped) {
    return null;
  }

  return answer.trim();
}

// @see https://bomb.sh/docs/clack/packages/prompts/#path-selection
async function askFilePath(message: string, findFileProblem: FindFileProblem): Promise<string> {
  requireTerminalForSetup();
  const answer = await path({
    message: removeTerminalControls(message),
    // The prompt does not expand ~, so it starts in the home folder instead.
    initialValue: `${homedir()}/`,
    validate: async function findPickedFileProblem(filePath) {
      const isEmptyPath = filePath == null || filePath.length == 0;

      if (isEmptyPath) {
        return 'Type the path to the file.';
      }

      return pickShownProblem(await findFileProblem(filePath));
    },
  });

  return requireTypedAnswer(answer, message);
}

async function askSelect(
  message: string,
  choices: readonly PromptOption[],
  chosenValue?: string | null,
): Promise<string> {
  requireTerminalForSetup();
  const selectPrompt: Parameters<typeof select<string>>[0] = {
    message: removeTerminalControls(message),
    options: choices.map(createClackOption),
  };

  if (chosenValue != null) {
    selectPrompt.initialValue = chosenValue;
  }

  const answer = await select(selectPrompt);

  return requireTypedAnswer(answer, message);
}

async function chooseMany(
  message: string,
  choices: readonly PromptOption[],
  chosenValues: readonly string[] = [],
): Promise<string[]> {
  requireTerminalForSetup();
  const answer = await multiselect({
    message: removeTerminalControls(message),
    options: choices.map(createClackOption),
    initialValues: [...chosenValues],
    required: false,
  });

  rejectCancellation(answer, message);

  if (!Array.isArray(answer)) {
    throw new Error(`Expected a list of choices at ${message}.`);
  }

  return answer;
}

function createClackOption(option: PromptOption): { value: string; label: string } {
  if (option.hint != null) {
    return {
      value: option.value,
      label: removeTerminalControls(`${option.label} — ${option.hint}`),
    };
  }

  return { value: option.value, label: removeTerminalControls(option.label) };
}

/** The problem as the prompt shows it under the answer; clack reads undefined as no problem. */
function pickShownProblem(problem: string | null): string | undefined {
  if (problem == null) {
    return undefined;
  }

  return removeTerminalControls(problem);
}

async function askConfirm(
  message: string,
  adviceWithoutTerminal = 'This change needs your approval. Run the command in a terminal, or add --yes.',
): Promise<boolean> {
  if (!isTTY(process.stdin)) {
    throw new Error(adviceWithoutTerminal);
  }

  const answer = await confirm({ message: removeTerminalControls(message) });

  return requireYesNoAnswer(answer, message);
}

// The braille "dots" frames Expo shows through ora.
// @see https://github.com/sindresorhus/cli-spinners/blob/main/spinners.json
const brailleDotFrames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

// @see https://bomb.sh/docs/clack/packages/prompts/#spinner
async function waitFor<Loaded>(message: string, load: () => Promise<Loaded>): Promise<Loaded> {
  if (!isTTY(process.stdout)) {
    return load();
  }

  const loadingSpinner = spinner({ frames: brailleDotFrames, delay: 80 });

  loadingSpinner.start(removeTerminalControls(message));

  try {
    return await load();
  } finally {
    loadingSpinner.clear();
  }
}

export const INIT_NEEDS_TERMINAL =
  'launch init asks questions, so it needs a terminal. In CI, commit launch.config.ts and set the LAUNCH_* environment variables.';

/** Only launch init asks for text, files, and choices. */
function requireTerminalForSetup(): void {
  if (!isTTY(process.stdin)) {
    throw new Error(INIT_NEEDS_TERMINAL);
  }
}

function requireTypedAnswer(answer: unknown, label: string): string {
  rejectCancellation(answer, label);

  const isNonEmptyAnswer = typeof answer == 'string' && answer.length > 0;

  if (!isNonEmptyAnswer) {
    throw new Error(`Expected text at ${label}.`);
  }

  return answer;
}

function requireYesNoAnswer(answer: unknown, label: string): boolean {
  rejectCancellation(answer, label);

  if (typeof answer != 'boolean') {
    throw new Error(`Expected a yes or no answer at ${label}.`);
  }

  return answer;
}

function rejectCancellation(answer: unknown, label: string): void {
  if (isCancel(answer)) {
    throw new Error(`Cancelled at ${label}.`);
  }
}

/** Each step the store APIs can't do, with the page where the user does it. */
export function printManualSteps(ui: CliUi, manualBlockers: readonly ManualBlocker[]): void {
  for (const manualBlocker of manualBlockers) {
    ui.warn(`${manualBlocker.label} — ${manualBlocker.detail}`);
    ui.step(`Do it here: ${manualBlocker.url}`);
  }
}

// Agents read schemaVersion and command first, so every --json report starts with both.
export function printAgentReport(
  printLine: (line: string) => void,
  command: string,
  reportFields: Record<string, unknown>,
): void {
  printLine(JSON.stringify({ schemaVersion: 1, command, ...reportFields }, null, 2));
}
