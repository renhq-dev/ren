import { isLoopbackHost } from "../platform/devServer";
import { t } from "../i18n/runtime";
import type { HostsSettingsData } from "./settingsData";

export function primaryHostOptions(data: HostsSettingsData, current: URL) {
  const local = isLoopbackHost(current.hostname);
  const localLabel = t("settings.hosts.thisMac");
  const label = data.primaryHost?.label || current.hostname;
  const options = [
    { value: "", label: local ? label : localLabel, description: local ? localLabel : "" },
  ];
  if (!local) {
    options.push({ value: current.origin, label, description: connectionLabel(current) });
  } else {
    for (const host of data.hosts) {
      if (!host.enabled || host.status !== "online" || !host.serverId) continue;
      let url: URL;
      try {
        url = new URL(host.targetDescription);
      } catch {
        continue;
      }
      if (
        url.protocol !== "wss:" ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        (url.pathname !== "/" && url.pathname !== "/ws") ||
        isLoopbackHost(url.hostname)
      )
        continue;
      url.protocol = "https:";
      if (options.some((option) => option.value === url.origin)) continue;
      const name =
        host.label?.trim() ||
        data.peerSnapshot?.(host).sessionClient?.admin.getLastServerInfoMessage()?.hostname ||
        url.hostname;
      options.push({ value: url.origin, label: name, description: connectionLabel(url) });
    }
  }
  return { value: local ? "" : current.origin, options };
}

function connectionLabel(url: URL) {
  return url.hostname.endsWith(".ts.net") ? t("settings.hosts.tailscale") : url.host;
}
