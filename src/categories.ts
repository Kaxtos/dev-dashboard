// Project categories offered when creating or editing a project. A project may also carry
// any other category (typed by hand), and the dashboard's filter shows whatever is in use.
export const PROJECT_CATEGORIES = ['Web App', 'Website', 'API', 'Mobile', 'Tools', 'Other']

const ICONS: Record<string, string> = {
  All: '🚀', 'Web App': '🌐', Website: '📰', API: '🔌', Mobile: '📱', Tools: '🔧', Other: '📁',
}

export function categoryIcon(category: string): string {
  return ICONS[category] || '📁'
}
