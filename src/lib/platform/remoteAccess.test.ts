import { describe, expect, it } from "vitest";
import { parseRemoteAccessResult, parseRemoteAccessStatus } from "./remoteAccess";

const HOST = "mac.tail0a1b2c.ts.net";

describe("parseRemoteAccessStatus", () => {
  it("refuses an answer from an older server", () => {
    expect(parseRemoteAccessStatus(null)).toBeNull();
    expect(parseRemoteAccessStatus({ state: "later", port: 5173, servePort: 5173 })).toBeNull();
  });

  it("drops an address that isn't this host over HTTPS", () => {
    const read = (url: string) =>
      parseRemoteAccessStatus({ state: "active", port: 5173, servePort: 5173, dnsName: HOST, url })
        ?.url;
    expect(read(`https://${HOST}:5173`)).toBe(`https://${HOST}:5173`);
    for (const url of [
      "javascript:alert(1)",
      `http://${HOST}`,
      "https://evil.example",
      `https://${HOST}@evil.example`,
    ]) {
      expect(read(url)).toBeNull();
    }
  });
});

describe("parseRemoteAccessResult", () => {
  const status = { state: "no_https", port: 5173, servePort: 5173, dnsName: HOST };

  it("keeps only a valid Tailscale admin URL", () => {
    expect(
      parseRemoteAccessResult({
        status,
        error: "HTTPS is still off.",
        adminUrl: " https://login.tailscale.com/f/serve?node=n1 ",
      })?.adminUrl,
    ).toBe("https://login.tailscale.com/f/serve?node=n1");
    for (const bad of [
      "https://login.tailscale.com.evil.example/f/serve",
      "https://evil.example/f/serve",
      "https://login.tailscale.com/f/serve extra",
      "javascript:alert(1)",
    ]) {
      expect(parseRemoteAccessResult({ status, error: null, adminUrl: bad })?.adminUrl).toBeNull();
    }
  });
});
