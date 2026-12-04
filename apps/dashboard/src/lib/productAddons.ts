import type { DashboardAddonConfig, DashboardAddonGroup } from './api'

export function getProductAddonConfig(config: DashboardAddonConfig): DashboardAddonConfig | undefined {
  return config.groups.length > 0 ? config : undefined
}

export function copyAddonTemplateGroup(
  group: DashboardAddonGroup,
  createId: () => string = () => crypto.randomUUID(),
): DashboardAddonGroup {
  return {
    ...group,
    id: createId(),
    options: group.options.map((option) => ({ ...option, id: createId() })),
  }
}
