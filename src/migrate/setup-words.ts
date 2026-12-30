// Reads names, words and quoted text from the Ruby and .env files of a fastlane setup.

import { DIGITS, hasOnlyCharacters, LETTERS } from '#src/character-checks';

const NAME_CHARACTERS = `${LETTERS}${DIGITS}_`;

/** Whether the word can name a lane, a setting or a key: letters, digits and _, no digit first. */
export function isName(word: string): boolean {
  const startsWithDigit = DIGITS.includes(word.charAt(0));

  return hasOnlyCharacters(word, NAME_CHARACTERS) && !startsWithDigit;
}

/** The parts of a line between its spaces and tabs. */
export function splitAtSpaces(line: string): string[] {
  const parts = line.replaceAll('\t', ' ').replaceAll('\r', ' ').split(' ');

  return parts.filter(function isFilled(part) {
    return part.length > 0;
  });
}

/** Every name in the code as a whole word, so gymnastics does not count as gym. */
export function listWords(code: string): string[] {
  const codeWithSpaces = Array.from(code, function keepNameCharacter(character) {
    if (NAME_CHARACTERS.includes(character)) {
      return character;
    }

    return ' ';
  });

  return splitAtSpaces(codeWithSpaces.join(''));
}

/** The text between the quotes that the code starts with, or null when it starts another way. */
export function readQuotedText(code: string): string | null {
  // Ruby reads both kinds of quotes, so both split the code in the same way.
  const [codeBeforeQuote, quotedText, ...partsAfterQuote] = code.replaceAll("'", '"').split('"');
  const hasClosingQuote = partsAfterQuote.length > 0;

  if (codeBeforeQuote != '' || quotedText == null || !hasClosingQuote) {
    return null;
  }

  return quotedText;
}
