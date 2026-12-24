/**
 * A link in words written elsewhere (a pull request, a briefing, a plan, the reviewer), or null
 * when it leads nowhere from here. What only means something beside its own text (docs/guide.md,
 * ../x, nodejs.org, #checked) or on the host (/home/me/plan.md, file:) would open ah's own
 * address, which shows ah's page: it's plain words instead, as in the app.
 */
export const webHref = (href: string): string | null => (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href) && !/^file:/i.test(href) ? href : null);
