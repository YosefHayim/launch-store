// Parse unknown values at trust boundaries without type assertions.

const DIGITS = '0123456789';

export function parseDocument(serializedDocument: string, label: string): unknown {
  try {
    const parsedDocument: unknown = JSON.parse(serializedDocument);

    return parsedDocument;
  } catch (error) {
    throw new Error(`${label} is not valid JSON.`, { cause: error });
  }
}

export function pickFields(candidate: unknown): Record<string, unknown> | null {
  const isPlainObject =
    candidate != null && typeof candidate == 'object' && !Array.isArray(candidate);

  if (!isPlainObject) {
    return null;
  }

  return Object.fromEntries(Object.entries(candidate));
}

export function requireFields(candidate: unknown, label: string): Record<string, unknown> {
  const fields = pickFields(candidate);

  if (fields == null) {
    throw new Error(`${label} must be an object.`);
  }

  return fields;
}

export function pickErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

export function pickString(fields: Record<string, unknown>, name: string): string | null {
  const candidate = fields[name];

  const isNonEmptyString = typeof candidate == 'string' && candidate.length > 0;

  if (!isNonEmptyString) {
    return null;
  }

  return candidate;
}

/** A string field of an object that may itself be missing. */
export function pickOptionalString(
  fields: Record<string, unknown> | null | undefined,
  name: string,
): string | null {
  if (fields == null) {
    return null;
  }

  return pickString(fields, name);
}

export function requireString(
  fields: Record<string, unknown>,
  name: string,
  label: string,
): string {
  const candidate = pickString(fields, name);

  if (candidate == null) {
    throw new Error(`${label} is required.`);
  }

  return candidate;
}

/** Reads an object whose every field is a list of non-empty strings. */
export function requireStringLists(candidate: unknown, label: string): Record<string, string[]> {
  const fields = requireFields(candidate, label);
  const stringLists: Record<string, string[]> = {};

  for (const [name, listCandidate] of Object.entries(fields)) {
    stringLists[name] = requireStringList(listCandidate, `${label}.${name}`);
  }

  return stringLists;
}

/** Reads a list of non-empty text, such as ['USA', 'GBR']. */
export function requireStringList(candidate: unknown, label: string): string[] {
  if (!Array.isArray(candidate)) {
    throw new Error(`${label} must be a list of text.`);
  }

  const listMembers: unknown[] = candidate;

  return listMembers.map(function requireListString(listMember, position) {
    const isNonEmptyString = typeof listMember == 'string' && listMember.length > 0;

    if (!isNonEmptyString) {
      throw new Error(`${label}[${position}] must be non-empty text.`);
    }

    return listMember;
  });
}

/** Reads an object whose only fields are the allowed names. */
export function requireKnownFields(
  candidate: unknown,
  allowedNames: readonly string[],
  label: string,
): Record<string, unknown> {
  const fields = requireFields(candidate, label);
  const unknownNames = Object.keys(fields).filter(function isUnknownName(name) {
    return !allowedNames.includes(name);
  });

  if (unknownNames.length > 0) {
    throw new Error(
      `${label} has unknown fields: ${unknownNames.join(', ')}. Use ${allowedNames.join(', ')}.`,
    );
  }

  return fields;
}

/** Reads an object whose only fields are the allowed names, each a non-empty string. */
export function requireStringFields<FieldName extends string>(
  candidate: unknown,
  allowedFields: readonly FieldName[],
  label: string,
): Partial<Record<FieldName, string>> {
  const fields = requireKnownFields(candidate, allowedFields, label);
  const stringFields: Partial<Record<FieldName, string>> = {};

  for (const fieldName of allowedFields) {
    if (fields[fieldName] == null) {
      continue;
    }

    stringFields[fieldName] = requireString(fields, fieldName, `${label}.${fieldName}`);
  }

  return stringFields;
}

export function requireChoice<Choice extends string>(
  candidate: unknown,
  allowedChoices: readonly Choice[],
  label: string,
): Choice {
  if (!isAllowedChoice(candidate, allowedChoices)) {
    throw new Error(`${label} must be one of: ${allowedChoices.join(', ')}.`);
  }

  return candidate;
}

/** True when the candidate is one of the allowed choices. */
export function isAllowedChoice<Choice extends string>(
  candidate: unknown,
  allowedChoices: readonly Choice[],
): candidate is Choice {
  return allowedChoices.some(function isSameChoice(allowedChoice) {
    return allowedChoice == candidate;
  });
}

/** True for digits with at most one decimal point, such as 0.99 or 5. */
export function isPriceAmount(amount: string): boolean {
  const amountParts = amount.split('.');
  const hasTooManyParts = amountParts.length > 2;

  if (hasTooManyParts) {
    return false;
  }

  return amountParts.every(function isDigitsOnly(amountPart) {
    const hasDigits = amountPart.length > 0;

    return (
      hasDigits &&
      [...amountPart].every(function isDigit(character) {
        return DIGITS.includes(character);
      })
    );
  });
}

export function requireWholeNumber(candidate: unknown, fieldName: string): number {
  const isWholeNumberAboveZero =
    typeof candidate == 'number' && Number.isInteger(candidate) && candidate >= 1;

  if (!isWholeNumberAboveZero) {
    throw new Error(`${fieldName} must be a whole number above zero.`);
  }

  return candidate;
}
