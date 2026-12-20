// Browser preview, black box: a dev server started inside a session is found,
// previewed through ah's own proxy port behind the same sign-in, and comes back
// after ah restarts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import type { Socket } from 'node:net';
import { startAh, cleanup, http, signIn, until, type Ah } from './helpers.ts';

/** GET on a preview port, as a browser on this machine would (Host = localhost:<port>). */
function viaPreview(port: number, path: string, cookie?: string) {
  return new Promise<{ status: number; body: string; headers: Record<string, unknown> }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers: { host: `localhost:${port}`, ...(cookie ? { cookie } : {}) }, agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode!, body, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

const DEV = `node -e "require('http').createServer((q,r)=>r.end('dev server saw '+(q.headers.cookie||'no cookie')+' at '+q.headers.host)).listen(0,'127.0.0.1',function(){console.log('LISTENING='+this.address().port)})"`;

test('a dev server in a session is previewed behind ah’s sign-in, and survives a restart', async () => {
  let ah: Ah = await startAh();
  try {
    const cookie = await signIn(ah);
    const created = await http(ah, 'POST', '/api/windows', { cookie, body: { preset: 'shell', cwd: `${ah.dir}/files` } });
    assert.equal(created.status, 201, created.body);
    const { id, uid } = created.json();
    await http(ah, 'POST', `/api/sessions/${uid}/send`, { cookie, body: { text: DEV } });
    const devPort = Number(await until(async () => /LISTENING=(\d+)/.exec(ah.tmux('capture-pane', '-p', '-t', id))?.[1], 10000, 'dev server up'));

    // Found among the session's own listening ports.
    const info = await until(async () => {
      const r = (await http(ah, 'GET', `/api/sessions/${uid}/preview`, { cookie })).json();
      return r.ports.includes(devPort) && r;
    }, 8000, 'port detected');
    assert.equal(info.preview, null);
    assert.equal(info.live, true);

    assert.equal((await http(ah, 'PUT', `/api/sessions/${uid}/preview`, { cookie, body: { target: 0 } })).status, 400);
    assert.equal((await http(ah, 'PUT', `/api/sessions/${uid}/preview`, { body: { target: devPort } })).status, 401, 'signed in only');
    const started = await http(ah, 'PUT', `/api/sessions/${uid}/preview`, { cookie, body: { target: devPort } });
    assert.equal(started.status, 200, started.body);
    const { port } = started.json().preview;
    assert.ok(port >= 47600 && port <= 47699);

    assert.equal((await viaPreview(port, '/')).status, 401, 'the preview asks for the same sign-in');
    const ok = await viaPreview(port, '/', `${cookie}; theme=dark`);
    assert.equal(ok.status, 200);
    assert.equal(ok.body, `dev server saw theme=dark at localhost:${devPort}`, 'no ah cookie reaches the dev server');
    assert.match(String(ok.headers['content-security-policy']), new RegExp(`frame-ancestors .*http://localhost:${ah.port}`));

    // ah's own pages may frame previews.
    const page = await http(ah, 'GET', '/');
    assert.match(String(page.headers['content-security-policy']), /frame-src http:\/\/localhost:\*/);

    // Restart ah: the preview comes back for the still-running session.
    ah = await ah.restart();
    const back = await until(async () => (await http(ah, 'GET', `/api/sessions/${uid}/preview`, { cookie })).json().preview, 20000, 'preview restored');
    assert.equal(back.target, devPort);
    assert.equal((await viaPreview(back.port, '/', cookie)).status, 200);

    assert.equal((await http(ah, 'DELETE', `/api/sessions/${uid}/preview`, { cookie })).status, 200);
    assert.equal((await http(ah, 'GET', `/api/sessions/${uid}/preview`, { cookie })).json().preview, null);
    await assert.rejects(viaPreview(back.port, '/', cookie), 'its port is closed');
  } finally {
    await cleanup(ah);
  }
});

const DEV6 = `node -e "const s=require('http').createServer((q,r)=>r.end('the session’s own'));s.on('upgrade',(q,k)=>{k.on('error',()=>{});k.write('HTTP/1.1 101 OK\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\n\\r\\n')});s.listen(PORT,'::1',()=>console.log('UP='+6))"`;

test('a preview goes to the session’s own server whichever address that has, and what’s open ends with the sign-in', async () => {
  const ah: Ah = await startAh();
  const other = createServer((_q, r) => r.end('not the session’s'));
  await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
  try {
    const target = (other.address() as { port: number }).port;
    const cookie = await signIn(ah);
    const { id, uid } = (await http(ah, 'POST', '/api/windows', { cookie, body: { preset: 'shell', cwd: `${ah.dir}/files` } })).json();
    await http(ah, 'POST', `/api/sessions/${uid}/send`, { cookie, body: { text: DEV6.replace('PORT', String(target)) } });
    await until(async () => /UP=6/.test(ah.tmux('capture-pane', '-p', '-t', id)), 10000, 'dev server up');
    const { port } = (await http(ah, 'PUT', `/api/sessions/${uid}/preview`, { cookie, body: { target } })).json().preview;
    assert.equal((await viaPreview(port, '/', cookie)).body, 'the session’s own');

    // Live reload's socket, then this device signs out.
    const socket = await new Promise<Socket>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path: '/hmr', headers: { host: `localhost:${port}`, cookie, connection: 'Upgrade', upgrade: 'websocket' }, agent: false });
      req.on('upgrade', (_r, s) => resolve(s as Socket));
      req.on('error', reject);
      req.end();
    });
    let ended = false;
    socket.on('error', () => {}).on('close', () => (ended = true)).resume();
    assert.equal((await http(ah, 'POST', '/api/auth/logout', { cookie })).status, 200);
    await until(async () => ended, 5000, 'its live socket ended');
    assert.equal((await viaPreview(port, '/', cookie)).status, 401);
  } finally {
    other.closeAllConnections();
    other.close();
    await cleanup(ah);
  }
});
