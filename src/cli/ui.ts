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
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  note(message: string, title?: string): void;
  text(message: string, initialValue?: string): Promise<string>;
  password(message: string): Promise<string>;
  select(message: string, options: readonly PromptOption[]): Promise<string>;
  confirm(message: string): Promise<boolean>;
}

export function createCliUi(): CliUi {
  return {
    intro: showIntro,
    outro: showOutro,
    info(message) {
      log.step(message);
    },
    warn(message) {
      log.warn(message);
    },
    error(message) {
      log.error(message);
    },
    note: showNote,
    text: askText,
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

async function askText(message: string, initialValue?: string): Promise<string> {
  assertInteractive('text prompt');
  const textPrompt: TextOptions = { message };
  const hasSuggestedAnswer = initialValue != null;

  if (hasSuggestedAnswer) {
    textPrompt.initialValue = initialValue;
  }

  const answer = await text(textPrompt);

  return readTextAnswer(answer, message);
}

async function askPassword(message: string): Promise<string> {
  assertInteractive('password prompt');
  const answer = await password({ message });

  return readTextAnswer(answer, message);
}

async function askSelect(message: string, options: readonly PromptOption[]): Promise<string> {
  assertInteractive('select prompt');
  const answer = await select({
    message,
    options: options.map(function createClackOption(option) {
      const hasHint = option.hint != null;

      if (hasHint) {
        return { value: option.value, label: `${option.label} — ${option.hint}` };
      }

      return { value: option.value, label: option.label };
    }),
  });

  return readTextAnswer(answer, message);
}

async function askConfirm(message: string): Promise<boolean> {
  assertInteractive('confirmation');
  const answer = await confirm({ message });

  return readBooleanAnswer(answer, message);
}

function assertInteractive(kind: string): void {
  if (!isTTY) {
    throw new Error(
      `${kind} needs a terminal. Pass flags or set the LAUNCH_* environment variables.`,
    );
  }
}

function readTextAnswer(answer: unknown, label: string): string {
  rejectCancellation(answer, label);

  const isNonEmptyText = typeof answer == 'string' && answer.length > 0;

  if (!isNonEmptyText) {
    throw new Error(`Expected text at ${label}.`);
  }

  return answer;
}

function readBooleanAnswer(answer: unknown, label: string): boolean {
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
