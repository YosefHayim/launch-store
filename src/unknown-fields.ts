// Parse unknown values at trust boundaries without type assertions.

export function readJson(text: string, label: string): unknown {
  try {
    const value: unknown = JSON.parse(text);

    return value;
  } catch (error) {
    throw new Error(`${label} is not valid JSON.`, { cause: error });
  }
}

export function readObject(value: unknown, label: string): Record<string, unknown> {
  if (value == null || typeof value != 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }

  return Object.fromEntries(Object.entries(value));
}

export function readText(fields: Record<string, unknown>, name: string): string | null {
  const value = fields[name];

  if (typeof value != 'string' || value.length == 0) {
    return null;
  }

  return value;
}

// One stable envelope for every agent-facing command.
export function writeJsonEnvelope(
  out: (message: string) => void,
  command: string,
  fields: Record<string, unknown>,
): void {
  out(JSON.stringify({ schemaVersion: 1, command, ...fields }, null, 2));
}
