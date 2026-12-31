import { describe, expect, expectTypeOf, it } from "vitest";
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
  type HostSettingsPageDeps,
} from "./settingsTabs";

describe("Settings page descriptors", () => {
  it("registers every page in metadata order with a renderer, lazy loading, and labels", () => {
    expect(Object.keys(SETTINGS_PAGE_DESCRIPTORS)).toEqual([...SETTINGS_PAGE_IDS]);
    expect(SETTINGS_PRELOADERS).toHaveLength(SETTINGS_PAGE_IDS.length);
    expect(SETTINGS_TABS.filter(isHostSettingsTab)).toEqual(SETTINGS_GROUPS.host);

    for (const page of SETTINGS_PAGE_IDS) {
      const descriptor = SETTINGS_PAGE_DESCRIPTORS[page];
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
    type Pages = typeof SETTINGS_PAGE_DESCRIPTORS;
    type AppPage = Pages["general"];
    type HostPage = Pages["projects"];
    expectTypeOf<AppPage>().not.toExtend<HostPage>();
    expectTypeOf<HostPage>().not.toExtend<AppPage>();
    expectTypeOf<AppPage["render"]>().parameter(0).toEqualTypeOf<AppSettingsPageDeps>();
    expectTypeOf<HostPage["render"]>().parameter(0).toEqualTypeOf<HostSettingsPageDeps>();
    type HostOnly = "client" | "connected" | "hostId" | "isRemote" | "schedulesData";
    type AppOnly = "primaryClient" | "primaryConnected" | "hosts" | "appUpdates";
    expectTypeOf<Extract<keyof AppSettingsPageDeps, HostOnly>>().toBeNever();
    expectTypeOf<Extract<keyof HostSettingsPageDeps, AppOnly>>().toBeNever();
  });
});
