import type { DashboardAddonConfig } from './api'

export function getProductAddonConfig(config: DashboardAddonConfig): DashboardAddonConfig | undefined {
  return config.groups.length > 0 ? config : undefined
}
