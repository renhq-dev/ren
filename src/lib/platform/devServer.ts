export const SERVER_MODES = ["service", "terminal", "dev"] as const;
export type ServerMode = (typeof SERVER_MODES)[number];

export function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === "127.0.0.1" ||
    hostname === "localhost" ||
    hostname === "[::1]" ||
    hostname === "::1"
  );
}
