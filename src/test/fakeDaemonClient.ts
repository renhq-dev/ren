import type {
  AdminClient,
  GitHistoryClient,
  RenDaemonClient,
  SchedulesClient,
} from "../lib/daemon/client";
import type { ProjectsDaemon, ProjectsHost } from "../lib/daemon/projects";

function unexpectedRpc(name: string): () => Promise<never> {
  return async () => {
    throw new Error(`Unexpected RPC: ${name}`);
  };
}

function unexpectedSync(name: string): () => never {
  return () => {
    throw new Error(`Unexpected call: ${name}`);
  };
}

export function createStubProjectsDaemon(overrides: Partial<ProjectsDaemon> = {}): ProjectsDaemon {
  return {
    addProject: unexpectedRpc("addProject"),
    cloneGithubProject: unexpectedRpc("cloneGithubProject"),
    createProjectDirectory: unexpectedRpc("createProjectDirectory"),
    renameProject: unexpectedRpc("renameProject"),
    setProjectDefaultBaseBranch: unexpectedRpc("setProjectDefaultBaseBranch"),
    removeProject: unexpectedRpc("removeProject"),
    readProjectConfig: unexpectedRpc("readProjectConfig"),
    writeProjectConfig: unexpectedRpc("writeProjectConfig"),
    setWorkspaceBaseBranch: unexpectedRpc("setWorkspaceBaseBranch"),
    getBranchSuggestions: unexpectedRpc("getBranchSuggestions"),
    getDirectorySuggestions: unexpectedRpc("getDirectorySuggestions"),
    inspectPath: unexpectedRpc("inspectPath"),
    searchGithubRepositories: unexpectedRpc("searchGithubRepositories"),
    ...overrides,
  };
}

export function createStubAdminClient(overrides: Partial<AdminClient> = {}): AdminClient {
  return {
    getLastServerInfoMessage: () => null,
    inspectProviderInstallation: unexpectedRpc("inspectProviderInstallation"),
    checkProviderUpdates: unexpectedRpc("checkProviderUpdates"),
    updateProvider: unexpectedRpc("updateProvider"),
    observeProviderUpdates: unexpectedSync("observeProviderUpdates"),
    listLocalSpeechModels: unexpectedRpc("listLocalSpeechModels"),
    downloadLocalSpeechModel: unexpectedRpc("downloadLocalSpeechModel"),
    deleteLocalSpeechModel: unexpectedRpc("deleteLocalSpeechModel"),
    getDaemonStatus: unexpectedRpc("getDaemonStatus"),
    listConnectedClients: unexpectedRpc("listConnectedClients"),
    restartServer: unexpectedRpc("restartServer"),
    collectDiagnostics: unexpectedRpc("collectDiagnostics"),
    invokePluginRpc: unexpectedRpc("invokePluginRpc"),
    observePluginRpc: unexpectedSync("observePluginRpc"),
    subscribeConnectionStatus: () => () => {},
    isConnected: true,
    ...overrides,
  };
}

export function createStubSchedulesClient(
  overrides: Partial<SchedulesClient> = {},
): SchedulesClient {
  return {
    scheduleList: unexpectedRpc("scheduleList"),
    scheduleInspect: unexpectedRpc("scheduleInspect"),
    schedulePause: unexpectedRpc("schedulePause"),
    scheduleResume: unexpectedRpc("scheduleResume"),
    scheduleDelete: unexpectedRpc("scheduleDelete"),
    scheduleRunOnce: unexpectedRpc("scheduleRunOnce"),
    scheduleCreate: unexpectedRpc("scheduleCreate"),
    scheduleUpdate: unexpectedRpc("scheduleUpdate"),
    ...overrides,
  };
}

function createStubGitClient(overrides: Partial<GitHistoryClient> = {}): GitHistoryClient {
  return {
    getCheckoutStatus: unexpectedRpc("getCheckoutStatus"),
    listCheckoutCommits: unexpectedRpc("listCheckoutCommits"),
    getCommitFileDiff: unexpectedRpc("getCommitFileDiff"),
    ...overrides,
  };
}

function createStubProjectsHost(overrides: Partial<ProjectsHost> = {}): ProjectsHost {
  return {
    projects: () => [],
    locations: () => [],
    threads: () => [],
    ensureLoaded: () => {},
    forceRefresh: () => {},
    addProject: unexpectedRpc("addProject"),
    cloneProject: unexpectedRpc("cloneProject"),
    createDirectory: unexpectedRpc("createDirectory"),
    setWorktreeBaseBranch: unexpectedRpc("setWorktreeBaseBranch"),
    suggestBranches: unexpectedRpc("suggestBranches"),
    suggestDirectories: unexpectedRpc("suggestDirectories"),
    inspectPath: unexpectedRpc("inspectPath"),
    searchRepositories: unexpectedRpc("searchRepositories"),
    renameProject: unexpectedRpc("renameProject"),
    setDefaultBaseBranch: unexpectedRpc("setDefaultBaseBranch"),
    removeProject: unexpectedRpc("removeProject"),
    readProjectConfig: unexpectedRpc("readProjectConfig"),
    writeProjectConfig: unexpectedRpc("writeProjectConfig"),
    ...overrides,
  };
}

export function createStrictRenDaemonClient(
  overrides: Partial<RenDaemonClient> = {},
): RenDaemonClient {
  const admin = overrides.admin ?? createStubAdminClient();
  return {
    routed: false,
    admin,
    projects: overrides.projects ?? createStubProjectsHost(),
    config: overrides.config ?? {
      get: unexpectedRpc("config.get"),
      patch: unexpectedRpc("config.patch"),
    },
    git: overrides.git ?? createStubGitClient(),
    schedules: overrides.schedules ?? createStubSchedulesClient(),
    threads: overrides.threads ?? {
      ref: unexpectedSync("threads.ref"),
    },
    harnesses: overrides.harnesses ?? {
      snapshot: unexpectedRpc("harnesses.snapshot"),
      waitForReady: unexpectedRpc("harnesses.waitForReady"),
      listModels: unexpectedRpc("harnesses.listModels"),
      listModes: unexpectedRpc("harnesses.listModes"),
      listControls: unexpectedRpc("harnesses.listControls"),
      refresh: unexpectedRpc("harnesses.refresh"),
      diagnostic: unexpectedRpc("harnesses.diagnostic"),
      subscribe: () => () => {},
    },
    fetchThreadHistory: unexpectedRpc("fetchThreadHistory"),
    listArchivedLocations: unexpectedRpc("listArchivedLocations"),
    fetchRecentHarnessSessions: unexpectedRpc("fetchRecentHarnessSessions"),
    fetchThread: unexpectedRpc("fetchThread"),
    resumeThread: unexpectedRpc("resumeThread"),
    fetchThreads: unexpectedRpc("fetchThreads"),
    inspectWorktreeRecovery: unexpectedRpc("inspectWorktreeRecovery"),
    restoreWorktree: unexpectedRpc("restoreWorktree"),
    importThread: unexpectedRpc("importThread"),
    cancelThread: unexpectedRpc("cancelThread"),
    respondToPermission: unexpectedRpc("respondToPermission"),
    sendMessage: unexpectedRpc("sendMessage"),
    listSkills: unexpectedRpc("listSkills"),
    listHarnessSubagents: unexpectedRpc("listHarnessSubagents"),
    listHarnessSubagentsBatch: unexpectedRpc("listHarnessSubagentsBatch"),
    listRunningHarnessSubagents: unexpectedRpc("listRunningHarnessSubagents"),
    subscribeHarnessSubagents: unexpectedSync("subscribeHarnessSubagents"),
    fetchHarnessSubagentTimeline: unexpectedRpc("fetchHarnessSubagentTimeline"),
    setThreadModel: unexpectedRpc("setThreadModel"),
    setThreadReasoning: unexpectedRpc("setThreadReasoning"),
    setThreadPermissions: unexpectedRpc("setThreadPermissions"),
    setThreadOptions: unexpectedRpc("setThreadOptions"),
    applyThreadConfig: unexpectedRpc("applyThreadConfig"),
    switchThreadHarness: unexpectedRpc("switchThreadHarness"),
    listUsageReports: unexpectedRpc("listUsageReports"),
    subscribeUsageReportChanges: () => () => {},
    subscribeBackgroundWork: () => () => {},
    observeDiff: unexpectedSync("observeDiff"),
    fetchThreadPrompts: unexpectedRpc("fetchThreadPrompts"),
    searchThreadTimeline: unexpectedRpc("searchThreadTimeline"),
    uploadFile: unexpectedRpc("uploadFile"),
    readFile: unexpectedRpc("readFile"),
    listDirectory: unexpectedRpc("listDirectory"),
    startDictationStream: unexpectedRpc("startDictationStream"),
    sendDictationStreamChunk: unexpectedRpc("sendDictationStreamChunk"),
    finishDictationStream: unexpectedRpc("finishDictationStream"),
    cancelDictationStream: unexpectedSync("cancelDictationStream"),
    subscribeDictationEvents: () => () => {},
    observeWorktreeSetup: () => () => {},
    runWorktreeSetup: unexpectedRpc("runWorktreeSetup"),
    observeTerminals: unexpectedSync("observeTerminals"),
    createTerminal: unexpectedRpc("createTerminal"),
    killTerminal: unexpectedRpc("killTerminal"),
    renameTerminal: unexpectedRpc("renameTerminal"),
    observeTerminal: unexpectedSync("observeTerminal"),
    sendTerminalInput: unexpectedSync("sendTerminalInput"),
    ...overrides,
  };
}
