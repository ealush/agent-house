#!/usr/bin/env node
// Changes what a demo project proposes as its setup while the app has its page open, for SetupSightUITests.
//
//   node scripts/demo/propose.mjs <project folder> [port=47793]
//     GET /set?setup=<line>&NAME=value…   its .ah/workspace.json is that line and those variables, in that order
import http from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const folder = join(resolve(process.argv[2] ?? '.'), '.ah');
mkdirSync(folder, { recursive: true });
http
  .createServer((req, res) => {
    const { setup, ...env } = Object.fromEntries(new URL(req.url, 'http://localhost').searchParams);
    if (!setup) return void res.writeHead(400).end();
    writeFileSync(join(folder, 'workspace.json'), JSON.stringify({ setup, env }));
    res.end('ok');
  })
  .listen(Number(process.argv[3] ?? 47793), '127.0.0.1');
