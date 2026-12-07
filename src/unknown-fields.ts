// Parse unknown values at trust boundaries without type assertions.

export function readJson(text: string, label: string): unknown {
  try {
    const value: unknown = JSON.parse(text);

    return value;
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

export function readObject(value: unknown, label: string): Record<string, unknown> {
  const fields = pickFields(value);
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

export function readText(fields: Record<string, unknown>, name: string): string | null {
  const value = fields[name];

  const isNonEmptyText = typeof value == 'string' && value.length > 0;

  if (!isNonEmptyText) {
    return null;
  }

  return value;
}
