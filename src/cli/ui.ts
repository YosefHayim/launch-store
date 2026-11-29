// @clack/prompts is the only interactive dependency. No raw terminal handling.

import {
  confirm as clackConfirm,
  intro as clackIntro,
  isCancel,
  isTTY,
  log,
  note as clackNote,
  outro as clackOutro,
  password as clackPassword,
  select as clackSelect,
  text as clackText,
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
    intro(message) {
      clackIntro(message);
    },
    outro(message) {
      clackOutro(message);
    },
    info(message) {
      log.step(message);
    },
    warn(message) {
      log.warn(message);
    },
    error(message) {
      log.error(message);
    },
    note(message, title) {
      clackNote(message, title);
    },
    text: textPrompt,
    password: passwordPrompt,
    select: selectPrompt,
    confirm: confirmPrompt,
  };
}

async function textPrompt(message: string, initialValue?: string): Promise<string> {
  assertInteractive('text prompt');
  const answer = await clackText({
    message,
    ...(initialValue == null ? {} : { initialValue }),
  });

  return readAnswer<string>(answer, message);
}

async function passwordPrompt(message: string): Promise<string> {
  assertInteractive('password prompt');
  const answer = await clackPassword({ message });

  return readAnswer<string>(answer, message);
}

async function selectPrompt(message: string, options: readonly PromptOption[]): Promise<string> {
  assertInteractive('select prompt');
  const answer = await clackSelect<string>({
    message,
    options: options.map(function toClackOption(option) {
      return {
        value: option.value,
        label: option.hint == null ? option.label : `${option.label} — ${option.hint}`,
      };
    }),
  });

  return readAnswer<string>(answer, message);
}

async function confirmPrompt(message: string): Promise<boolean> {
  assertInteractive('confirmation');
  const answer = await clackConfirm({ message });

  return readAnswer<boolean>(answer, message);
}

function assertInteractive(kind: string): void {
  if (!isTTY) {
    throw new Error(
      `${kind} needs a terminal. Pass flags or set the LAUNCH_* environment variables.`,
    );
  }
}

function readAnswer<T>(answer: unknown, label: string): T {
  if (isCancel(answer)) {
    throw new Error(`Cancelled at ${label}.`);
  }

  return answer as T;
}
