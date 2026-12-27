/**
 * The settings by the name `getConfiguration("wat321")` takes. `affectsConfiguration` needs `wat321.` before
 * it.
 */
export const SETTING = {
  enableClaude: "enableClaude",
  enableCodex: "enableCodex",
  displayMode: "displayMode",
  usageDisplay: "usageDisplay",
  statusBarPriority: "statusBarPriority",
  enableHeatmap: "enableHeatmap",
  enableTokensPerSecondCounters: "enableTokensPerSecondCounters",
  notificationsMode: "notifications.mode",
  notificationsClaude: "notifications.claude",
  notificationsCodex: "notifications.codex",
  clearAllData: "clearAllData",
  epicHandshakeEnabled: "epicHandshake.enabled",
  epicHandshakeSuppressCodexNotifications: "epicHandshake.suppressCodexNotifications",
  enableOpenCode: "enableOpenCode",
  localEndpoint: "localEndpoint",
} as const satisfies Record<string, string>;
