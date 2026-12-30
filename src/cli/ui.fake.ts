// A CliUi for tests: it prints nothing, answers every confirmation the same way, and fails on any other question.

import type { CliUi } from '#src/cli/ui';

/** A quiet UI that keeps every line it was asked to show, such as "warn: Xcode is missing". */
export function createRecordingUi(confirmAnswer: boolean, shownLines: string[]): CliUi {
  return {
    ...createQuietUi(confirmAnswer),
    step(message) {
      shownLines.push(`step: ${message}`);
    },
    warn(message) {
      shownLines.push(`warn: ${message}`);
    },
    error(message) {
      shownLines.push(`error: ${message}`);
    },
    outro(message) {
      shownLines.push(`outro: ${message}`);
    },
  };
}

export function createQuietUi(confirmAnswer: boolean): CliUi {
  return {
    intro() {},
    outro() {},
    step() {},
    warn() {},
    error() {},
    note() {},
    async askQuestion() {
      throw new Error('This command must not ask questions.');
    },
    async askOptionalQuestion() {
      throw new Error('This command must not ask questions.');
    },
    async askFilePath() {
      throw new Error('This command must not ask for a file.');
    },
    async select() {
      throw new Error('This command must not ask the user to pick.');
    },
    async chooseMany() {
      throw new Error('This command must not ask the user to pick.');
    },
    async confirm() {
      return confirmAnswer;
    },
    async waitFor(_message, load) {
      return load();
    },
  };
}
