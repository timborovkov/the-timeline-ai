export const PUBLIC_PAGE_REDIRECTS: Readonly<Record<string, string>> = {
  '/features': '/how-it-works',
  // Feature-led use cases became role pages; each maps to the role it mostly served.
  '/use-cases/team-daily-log': '/use-cases/founders',
  '/use-cases/work-history': '/use-cases/founders',
  '/use-cases/customer-context': '/use-cases/consultancies-and-agencies',
  '/use-cases/onboarding-and-repeat-questions': '/use-cases/consultancies-and-agencies',
  '/use-cases/communication-trail': '/use-cases/audit-and-ops-firms',
  '/use-cases/task-board': '/use-cases/product-and-engineering',
  '/solutions/client-project-handoffs': '/use-cases/consultancies-and-agencies',
  '/solutions/weekly-project-updates': '/use-cases/founders',
  '/solutions/crm-context-from-team-activity': '/use-cases/consultancies-and-agencies',
};
