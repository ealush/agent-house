#!/usr/bin/env node
// An agent that opens on its question about a folder (a Space's when it's given one with `--add-dir`,
// else where it starts), and after a yes writes a conversation as transcript-agent.js does.
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = (text, ...rest) => {
  if (/TRUSTED|ADDED/.test(text)) {
    process.stdout.write = write;
    process.stdin.removeAllListeners('data');
    void import('./transcript-agent.js');
  }
  return write(text, ...rest);
};
await import(process.argv.includes('--add-dir') ? './added-folder.js' : './move-picker.js');
