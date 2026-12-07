// Parse unknown values at trust boundaries without type assertions.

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
  const isNotObject = fields == null;

  if (isNotObject) {
    throw new Error(`${label} must be an object.`);
  }

  return fields;
}

export function pickErrorMessage(error: unknown): string {
  const isError = error instanceof Error;

  if (isError) {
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

export function requireString(
  fields: Record<string, unknown>,
  name: string,
  label: string,
): string {
  const candidate = pickString(fields, name);

  const hasFieldString = candidate != null;

  if (!hasFieldString) {
    throw new Error(`${label} is required.`);
  }

  return candidate;
}

/** Reads an object whose every field is a list of non-empty strings. */
export function requireStringLists(candidate: unknown, label: string): Record<string, string[]> {
  const fields = requireFields(candidate, label);
  const stringLists: Record<string, string[]> = {};

  for (const [name, listCandidate] of Object.entries(fields)) {
    const listLabel = `${label}.${name}`;
    const isList = Array.isArray(listCandidate);

    if (!isList) {
      throw new Error(`${listLabel} must be a list of text.`);
    }

    const listMembers: unknown[] = listCandidate;

    stringLists[name] = listMembers.map(function requireListString(listMember, position) {
      const isNonEmptyString = typeof listMember == 'string' && listMember.length > 0;

      if (!isNonEmptyString) {
        throw new Error(`${listLabel}[${position}] must be non-empty text.`);
      }

      return listMember;
    });
  }

  return stringLists;
}

/** Reads an object whose only fields are the allowed names, each a non-empty string. */
export function requireStringFields<FieldName extends string>(
  candidate: unknown,
  allowedFields: readonly FieldName[],
  label: string,
): Partial<Record<FieldName, string>> {
  const fields = requireFields(candidate, label);
  const allowedNames: readonly string[] = allowedFields;
  const filteringUnknownNames = Object.keys(fields).filter(function isUnknownName(name) {
    return !allowedNames.includes(name);
  });
  const hasUnknownNames = filteringUnknownNames.length > 0;

  if (hasUnknownNames) {
    throw new Error(
      `${label} has unknown fields: ${filteringUnknownNames.join(', ')}. Use ${allowedNames.join(', ')}.`,
    );
  }

  const stringFields: Partial<Record<FieldName, string>> = {};

  for (const fieldName of allowedFields) {
    const isMissing = fields[fieldName] == null;

    if (isMissing) {
      continue;
    }

    stringFields[fieldName] = requireString(fields, fieldName, `${label}.${fieldName}`);
  }

  return stringFields;
}
