import { api } from './api.ts';
import { askConfirm, showError } from './ask.tsx';

/** Confirm, then bounce the daemon. True once the restart is under way. */
export async function restartServer(): Promise<boolean> {
  if (
    !(await askConfirm({
      title: 'Restart the ah server?',
      body: 'The page disconnects for a few seconds while the server restarts. Sessions keep running.',
      confirm: 'Restart',
      danger: true,
    }))
  )
    return false;
  try {
    await api.restart();
    return true;
  } catch (e) {
    showError(e, "Couldn't restart the server");
    return false;
  }
}
