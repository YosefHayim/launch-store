// One JSON shape for every agent-facing command.

export type JsonPayload = Record<string, unknown>;

export function writeJson(
  out: (message: string) => void,
  command: string,
  fields: JsonPayload,
): void {
  out(JSON.stringify({ schemaVersion: 1, command, ...fields }, null, 2));
}
