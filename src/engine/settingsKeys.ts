/**
 * Every `wat321.*` setting key, so one literal never drifts between the
 * services, the reset command, the workspace-scope heal, and the
 * activator. Keys are unprefixed, as `getConfiguration("wat321")` takes
 * them. `affectsConfiguration` needs `wat321.${SETTING.key}`.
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
