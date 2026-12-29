export const TERMINAL_ID_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;

export function validateTerminalId(id: string | undefined): string | undefined {
  if (id !== undefined && !TERMINAL_ID_PATTERN.test(id)) {
    throw new Error("Invalid terminalId");
  }
  return id;
}
