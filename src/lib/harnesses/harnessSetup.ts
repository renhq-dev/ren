import { harnessInstallUrl, type Harness, type HarnessDetail } from "./harnessesAdmin";

const MAX_INSTALL_LINKS = 3;

interface HarnessInstallLink {
  harness: Harness;
  url: string;
}

export type HarnessSetupState =
  | { kind: "off"; harnesses: readonly Harness[] }
  | { kind: "missing"; links: readonly HarnessInstallLink[] }
  | { kind: "blocked"; harnesses: readonly Harness[] };

export function describeHarnessSetup(
  harnesses: readonly Harness[],
  details: ReadonlyMap<string, HarnessDetail>,
): HarnessSetupState {
  const inspection = (harness: Harness) =>
    details.get(harness.provider)?.installation?.inspection?.status;
  const installed = harnesses.filter((harness) => inspection(harness) === "installed");
  const off = installed.filter((harness) => !harness.enabled || harness.status === "loading");
  if (off.length > 0) return { kind: "off", harnesses: off };
  const blocked = harnesses.filter(
    (harness) => harness.enabled && inspection(harness) !== "not_installed",
  );
  if (blocked.length > 0) return { kind: "blocked", harnesses: blocked };
  const links = harnesses.flatMap((harness) => {
    const url =
      inspection(harness) === "not_installed"
        ? harnessInstallUrl(harness, details.get(harness.provider))
        : null;
    return url ? [{ harness, url }] : [];
  });
  return { kind: "missing", links: links.slice(0, MAX_INSTALL_LINKS) };
}
