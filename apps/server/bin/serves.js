// Whether an `ah` command line starts the server: `serve`, or nothing but its own flags
// (`ah --port 7690`). Asked for help, or with any other flag, it doesn't: an agent's first
// `ah --help` started a second server on the running one's state (2026-12-20).
export const serves = ([cmd = 'serve', ...rest]) =>
  (cmd === 'serve' || cmd === '--port' || cmd === '--host') && !rest.includes('--help') && !rest.includes('-h');
