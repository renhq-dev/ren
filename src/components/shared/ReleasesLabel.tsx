import ExternalLink from "@lucide/solid/icons/external-link";
import { t } from "../../lib/i18n/runtime";

export function ReleasesLabel() {
  return (
    <>
      {t("platform.updates.actionReleases").replace(/\s*↗$/, "")}
      <ExternalLink size={12} strokeWidth={2} aria-hidden="true" />
    </>
  );
}
