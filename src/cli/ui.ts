// @clack/prompts is the only interactive dependency. No raw terminal handling.

import {
  confirm,
  intro,
  isCancel,
  isTTY,
  log,
  note,
  outro,
  password,
  select,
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
  askQuestion(message: string, suggestedAnswer?: string): Promise<string>;
  password(message: string): Promise<string>;
  select(message: string, choices: readonly PromptOption[]): Promise<string>;
  confirm(message: string): Promise<boolean>;
}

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
    password: askPassword,
    select: askSelect,
    confirm: askConfirm,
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

async function askQuestion(message: string, suggestedAnswer?: string): Promise<string> {
  assertInteractive('text prompt');
  const questionPrompt: TextOptions = { message };
  const hasSuggestedAnswer = suggestedAnswer != null;

  if (hasSuggestedAnswer) {
    questionPrompt.initialValue = suggestedAnswer;
  }

  const answer = await text(questionPrompt);

  return requireTypedAnswer(answer, message);
}

async function askPassword(message: string): Promise<string> {
  assertInteractive('password prompt');
  const answer = await password({ message });

  return requireTypedAnswer(answer, message);
}

async function askSelect(message: string, choices: readonly PromptOption[]): Promise<string> {
  assertInteractive('select prompt');
  const answer = await select({
    message,
    options: choices.map(function createClackOption(option) {
      const hasHint = option.hint != null;

      if (hasHint) {
        return { value: option.value, label: `${option.label} — ${option.hint}` };
      }

      return { value: option.value, label: option.label };
    }),
  });

  return requireTypedAnswer(answer, message);
}

async function askConfirm(message: string): Promise<boolean> {
  assertInteractive('confirmation');
  const answer = await confirm({ message });

  return requireYesNoAnswer(answer, message);
}

function assertInteractive(kind: string): void {
  if (!isTTY) {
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
