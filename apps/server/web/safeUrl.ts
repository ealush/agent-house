// Addresses in what a session's host answers, which needn't be this one (docs/spec/20-one-house.md):
// a link with any other scheme would open an app of yours (vscode:, ssh:) when pressed.

/** A page on the web; null for anything else. */
export const webUrl = (url: string | null | undefined): string | null => (url && /^https?:\/\//i.test(url) ? url : null);

/** A picture to show and open: one on the web, a path on this ah, or the picture itself. */
export const pictureUrl = (src: string): string | null => webUrl(src) ?? (/^\/(?![/\\])|^data:image\//i.test(src) ? src : null);
