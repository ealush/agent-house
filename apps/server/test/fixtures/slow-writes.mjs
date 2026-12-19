// Loaded into a host (NODE_OPTIONS=--import): writing a file whose path has SLOW_FILE in it takes
// SLOW_MS longer, as on a busy disk, so what doesn't wait for it shows.
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';

const { writeFile } = fsp;
fsp.writeFile = async (path, ...rest) => {
  if (String(path).includes(process.env.SLOW_FILE)) await new Promise((r) => setTimeout(r, Number(process.env.SLOW_MS)));
  return writeFile(path, ...rest);
};
syncBuiltinESMExports();
