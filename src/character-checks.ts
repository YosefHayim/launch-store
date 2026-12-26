// Plain checks on the characters of an ID, a date, or a name.

export const DIGITS = '0123456789';
export const LOWERCASE_LETTERS = 'abcdefghijklmnopqrstuvwxyz';
export const CAPITAL_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const LETTERS = LOWERCASE_LETTERS + CAPITAL_LETTERS;

/** Whether the text has at least one character and every character is an allowed one. */
export function hasOnlyCharacters(text: string, allowedCharacters: string): boolean {
  if (text.length == 0) {
    return false;
  }

  return Array.from(text).every(function isAllowed(character) {
    return allowedCharacters.includes(character);
  });
}

/** The text without the characters that are not allowed. */
export function keepCharacters(text: string, allowedCharacters: string): string {
  const keptCharacters = Array.from(text).filter(function isAllowed(character) {
    return allowedCharacters.includes(character);
  });

  return keptCharacters.join('');
}

/** The text from its first character that is not one of the unwanted characters. */
export function removeLeadingCharacters(text: string, unwantedCharacters: string): string {
  const characters = Array.from(text);
  const firstKeptPosition = characters.findIndex(function isKept(character) {
    return !unwantedCharacters.includes(character);
  });

  if (firstKeptPosition == -1) {
    return '';
  }

  return characters.slice(firstKeptPosition).join('');
}

/** Whether the text looks like the shape, where 0 stands for any digit: 2026-12-01 fits 0000-00-00. */
export function fitsDigitShape(text: string, digitShape: string): boolean {
  const textCharacters = Array.from(text);
  const textWithZeros = textCharacters.map(function hideDigit(character) {
    if (DIGITS.includes(character)) {
      return '0';
    }

    return character;
  });

  return textWithZeros.join('') == digitShape;
}
