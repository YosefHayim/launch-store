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
  confirm(message: string): Promise<boolean>;
  /** Shows a spinner with the message while load runs, then clears it. */
  waitFor<Loaded>(message: string, load: () => Promise<Loaded>): Promise<Loaded>;
}

export type FindAnswerProblem = (answer: string) => string | null;

export type FindFileProblem = (filePath: string) => Promise<string | null>;

export function createCliUi(): CliUi {
  return {
    intro: showIntro,
    outro: showOutro,
    step(message) {
      log.step(message);
    },
    warn(message) {
      log.warn(message);
    },
    error(message) {
      log.error(message);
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

function showIntro(message: string): void {
  intro(message);
}

function showOutro(message: string): void {
  outro(message);
}

function showNote(message: string, title?: string): void {
  note(message, title);
}

async function askQuestion(
  message: string,
  suggestedAnswer?: string | null,
  findAnswerProblem?: FindAnswerProblem,
): Promise<string> {
  assertInteractive('text prompt');
  const questionPrompt: TextOptions = {
    message,
    validate: function findRequiredAnswerProblem(answer) {
      const isEmptyAnswer = answer == null || answer.trim().length == 0;

      if (isEmptyAnswer) {
        return 'Type an answer.';
      }

      return findAnswerProblem?.(answer.trim()) ?? undefined;
    },
  };
  const hasSuggestedAnswer = suggestedAnswer != null;

  if (hasSuggestedAnswer) {
    questionPrompt.initialValue = suggestedAnswer;
  }

  const answer = await text(questionPrompt);

  return requireTypedAnswer(answer, message).trim();
}

async function askOptionalQuestion(
  message: string,
  suggestedAnswer?: string | null,
  findAnswerProblem?: FindAnswerProblem,
): Promise<string | null> {
  assertInteractive('text prompt');
  const questionPrompt: TextOptions = {
    message,
    validate: function findOptionalAnswerProblem(answer) {
      const isEmptyAnswer = answer == null || answer.trim().length == 0;

      if (isEmptyAnswer) {
        return undefined;
      }

      return findAnswerProblem?.(answer.trim()) ?? undefined;
    },
  };
  const hasSuggestedAnswer = suggestedAnswer != null;

  if (hasSuggestedAnswer) {
    questionPrompt.initialValue = suggestedAnswer;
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
  assertInteractive('path prompt');
  const answer = await path({
    message,
    // The prompt does not expand ~, so it starts in the home folder instead.
    initialValue: `${homedir()}/`,
    validate: async function findPickedFileProblem(filePath) {
      const isEmptyPath = filePath == null || filePath.length == 0;

      if (isEmptyPath) {
        return 'Type the path to the file.';
      }

      return (await findFileProblem(filePath)) ?? undefined;
    },
  });

  return requireTypedAnswer(answer, message);
}

async function askSelect(
  message: string,
  choices: readonly PromptOption[],
  chosenValue?: string | null,
): Promise<string> {
  assertInteractive('select prompt');
  const selectPrompt: Parameters<typeof select<string>>[0] = {
    message,
    options: choices.map(createClackOption),
  };
  const hasChosenValue = chosenValue != null;

  if (hasChosenValue) {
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
  assertInteractive('multiple choice prompt');
  const answer = await multiselect({
    message,
    options: choices.map(createClackOption),
    initialValues: [...chosenValues],
    required: false,
  });

  rejectCancellation(answer, message);

  const isChoiceList = Array.isArray(answer);

  if (!isChoiceList) {
    throw new Error(`Expected a list of choices at ${message}.`);
  }

  return answer;
}

function createClackOption(option: PromptOption): { value: string; label: string } {
  const hasHint = option.hint != null;

  if (hasHint) {
    return { value: option.value, label: `${option.label} — ${option.hint}` };
  }

  return { value: option.value, label: option.label };
}

async function askConfirm(message: string): Promise<boolean> {
  assertInteractive('confirmation');
  const answer = await confirm({ message });

  return requireYesNoAnswer(answer, message);
}

// The braille "dots" frames Expo shows through ora.
// @see https://github.com/sindresorhus/cli-spinners/blob/main/spinners.json
const brailleDotFrames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

// @see https://bomb.sh/docs/clack/packages/prompts/#spinner
async function waitFor<Loaded>(message: string, load: () => Promise<Loaded>): Promise<Loaded> {
  const isTerminal = isTTY(process.stdout);

  if (!isTerminal) {
    return load();
  }

  const loadingSpinner = spinner({ frames: brailleDotFrames, delay: 80 });

  loadingSpinner.start(message);

  try {
    return await load();
  } finally {
    loadingSpinner.clear();
  }
}

function assertInteractive(kind: string): void {
  const isTerminal = isTTY(process.stdin);

  if (!isTerminal) {
    throw new Error(
      `${kind} needs a terminal. Pass flags or set the LAUNCH_* environment variables.`,
    );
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

  const isBooleanAnswer = typeof answer == 'boolean';

  if (!isBooleanAnswer) {
    throw new Error(`Expected a yes or no answer at ${label}.`);
  }

  return answer;
}

function rejectCancellation(answer: unknown, label: string): void {
  if (isCancel(answer)) {
    throw new Error(`Cancelled at ${label}.`);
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
