// Where Tailscale's command is. On a Mac the app from the App Store keeps it inside its bundle and
// puts nothing on PATH; its other builds do so only when asked to (Settings → CLI integration).
import { isExecutableOnPath } from './config.ts';

export const MAC_APP_CLI = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';

/** The program to run: `tailscale` from PATH, or the Mac app's own when PATH has none. */
export function tailscaleBin(path = process.env.PATH ?? '', platform: string = process.platform, app = MAC_APP_CLI): string {
  if (platform !== 'darwin' || isExecutableOnPath('tailscale', path)) return 'tailscale';
  return isExecutableOnPath(app, '') ? app : 'tailscale';
}
