#!/usr/bin/env node
// A slow road to a demo host, for the app's UI tests (EarlierMessagesUITests): passes everything on to
// it, and answers the pages before a conversation's oldest message late, with an error, or not at all.
//
//   node scripts/demo/slow.mjs <demo state dir> [port=47791]      its controls on port + 1:
//     GET /set?older=0          the pages before go through, after that many milliseconds
//     GET /set?older=fail       they fail (503), 0.3 s after they were asked for: long enough to be drawn
//     GET /set?older=hold       they wait until the next /set, and go through then
//     GET /set?away=1           nobody is there: connections end and new ones are refused; away=0 is back
//     GET /asked                how many such pages were asked for since the last /set
//     GET /code                 a setup code of the demo host's
import http from 'node:http';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const dir = resolve(process.argv[2] ?? '.');
const port = Number(process.argv[3] ?? 47791);
const host = JSON.parse(readFileSync(join(dir, 'demo.json'), 'utf8')).port;
let older = '0';
let away = false;
let asked = 0;
const held = [];
const sockets = new Set();

// As they came, `Host` too: what a device signs to pair names the address it was given.
const pass = (req, res) => {
  const there = http.request({ host: '127.0.0.1', port: host, method: req.method, path: req.url, headers: req.headers }, (answer) => {
    res.writeHead(answer.statusCode, answer.headers);
    answer.pipe(res);
  });
  there.on('error', () => res.destroy());
  res.on('close', () => there.destroy());
  req.pipe(there);
};
const server = http.createServer((req, res) => {
  if (!/\/feed\?(.*&)?before=\d/.test(req.url)) return pass(req, res);
  asked++;
  if (older === 'fail') return void setTimeout(() => res.writeHead(503, { 'content-type': 'application/json' }).end('{"error":"busy"}'), 300);
  const answer = () => (res.destroyed ? undefined : pass(req, res));
  if (older === 'hold') return void held.push(answer);
  setTimeout(answer, Number(older));
});
server.on('upgrade', (req, socket, head) => {
  const there = net.connect(host, '127.0.0.1', () => {
    const lines = Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`);
    there.write(`${req.method} ${req.url} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`);
    there.write(head);
    there.pipe(socket).pipe(there);
  });
  for (const one of [there, socket]) one.on('error', () => (there.destroy(), socket.destroy()));
});
server.on('connection', (socket) => {
  if (away) return socket.destroy();
  sockets.add(socket);
  socket.on('close', () => sockets.delete(socket));
});
server.listen(port, '127.0.0.1');

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/set') {
    asked = 0;
    if (url.searchParams.has('older')) older = url.searchParams.get('older');
    if (url.searchParams.has('away')) away = url.searchParams.get('away') === '1';
    if (away) for (const socket of sockets) socket.destroy();
    if (older !== 'hold') held.splice(0).forEach((answer) => answer());
    return res.end('ok');
  }
  if (url.pathname === '/asked') return res.end(String(asked));
  if (url.pathname === '/code') return res.end(execFileSync(process.execPath, [new URL('code.mjs', import.meta.url).pathname, dir]).toString().trim());
  res.writeHead(404).end();
}).listen(port + 1, '127.0.0.1');
