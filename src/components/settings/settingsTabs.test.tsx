import { describe, expect, it } from "vitest";
import {
  isHostSettingsTab,
  SETTINGS_GROUPS,
  SETTINGS_PAGE_IDS,
  SETTINGS_TABS,
  settingsPageLoadingName,
  settingsTabLabel,
} from "../../lib/settings/settingsTabs";
import {
  isHostEntryPage,
  SETTINGS_PAGE_DESCRIPTORS,
  SETTINGS_PRELOADERS,
  type AppSettingsPageDeps,
  type AppSettingsPageDescriptor,
  type HostSettingsPageDeps,
  type HostSettingsPageDescriptor,
  type SettingsPageRegistry,
} from "./settingsTabs";

describe("Settings page descriptors", () => {
  it("registers every page in metadata order with matching id, scope, and labels", () => {
    expect(Object.keys(SETTINGS_PAGE_DESCRIPTORS)).toEqual([...SETTINGS_PAGE_IDS]);
    expect(SETTINGS_PRELOADERS).toHaveLength(SETTINGS_PAGE_IDS.length);
    expect(SETTINGS_TABS).toEqual(SETTINGS_GROUPS.flatMap((group) => group.tabs));

    for (const page of SETTINGS_PAGE_IDS) {
      const descriptor = SETTINGS_PAGE_DESCRIPTORS[page];
      expect(descriptor.id).toBe(page);
      expect(descriptor.scope).toBe(isHostSettingsTab(page) ? "host" : "app");
      expect(typeof descriptor.component.preload).toBe("function");
      expect(typeof descriptor.render).toBe("function");
      expect(settingsTabLabel(page).length).toBeGreaterThan(0);
      expect(settingsPageLoadingName(page).length).toBeGreaterThan(0);
    }

    expect(settingsTabLabel("index")).toBe("Settings");
    expect(settingsPageLoadingName("general")).toBe("general settings");
    expect(settingsPageLoadingName("projects")).toBe("projects");
    expect(isHostSettingsTab("index")).toBe(false);
    expect(isHostEntryPage({ tab: "general", page: "dictation" })).toBe(false);
    expect(isHostEntryPage({ tab: "hosts", page: "remote-access" })).toBe(false);
    expect(isHostEntryPage({ tab: "profiles", page: "new-profile" })).toBe(true);
    expect(isHostEntryPage({ tab: "harnesses", page: { harnessId: "claude" } })).toBe(true);
  });

  it("separates app-scoped and host-scoped descriptor contracts at compile time", () => {
    const checkContractSeparation = (
      appDeps: AppSettingsPageDeps,
      hostDeps: HostSettingsPageDeps,
      appDescriptor: AppSettingsPageDescriptor<"general">,
      hostDescriptor: HostSettingsPageDescriptor<"projects">,
    ) => {
      // @ts-expect-error host-scoped descriptor cannot render with app-scoped deps
      void hostDescriptor.render(appDeps);
      // @ts-expect-error app-scoped descriptor cannot render with host-scoped deps
      void appDescriptor.render(hostDeps);

      // @ts-expect-error host-scoped descriptor cannot be assigned to app-scoped descriptor contract
      const badAppDescriptor: AppSettingsPageDescriptor = hostDescriptor;
      // @ts-expect-error app-scoped descriptor cannot be assigned to host-scoped descriptor contract
      const badHostDescriptor: HostSettingsPageDescriptor = appDescriptor;

      // @ts-expect-error host-scoped descriptor cannot be assigned to app-scoped registry slot
      const badAppSlot: SettingsPageRegistry["general"] = hostDescriptor;
      // @ts-expect-error app-scoped descriptor cannot be assigned to host-scoped registry slot
      const badHostSlot: SettingsPageRegistry["projects"] = appDescriptor;

      const checkInvalidGenericIds = (
        // @ts-expect-error app-scoped descriptor id cannot be a host-scoped page
        badAppId: AppSettingsPageDescriptor<"projects">,
        // @ts-expect-error host-scoped descriptor id cannot be an app-scoped page
        badHostId: HostSettingsPageDescriptor<"general">,
      ) => [badAppId, badHostId];

      return [
        // @ts-expect-error app-scoped deps cannot access peer-host client
        appDeps.client,
        // @ts-expect-error app-scoped deps cannot access peer-host connected state
        appDeps.connected,
        // @ts-expect-error app-scoped deps cannot access remote hostId
        appDeps.hostId,
        // @ts-expect-error app-scoped deps cannot access remote flag
        appDeps.isRemote,
        // @ts-expect-error app-scoped deps cannot access host schedulesData
        appDeps.schedulesData,
        // @ts-expect-error host-scoped deps cannot access primaryClient
        hostDeps.primaryClient,
        // @ts-expect-error host-scoped deps cannot access primaryConnected
        hostDeps.primaryConnected,
        // @ts-expect-error host-scoped deps cannot access app hosts data
        hostDeps.hosts,
        // @ts-expect-error host-scoped deps cannot access appUpdates
        hostDeps.appUpdates,
        badAppDescriptor,
        badHostDescriptor,
        badAppSlot,
        badHostSlot,
        checkInvalidGenericIds,
      ];
    };

    expect(typeof checkContractSeparation).toBe("function");
  });
});
