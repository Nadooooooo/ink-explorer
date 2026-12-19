import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {guardUpgradeSocket} from '../server/upgrade-socket.mjs';

const root = join(import.meta.dirname, '..');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const listen = async server => { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return server.address().port; };
const freePort = async () => { const server = net.createServer(); const port = await listen(server); server.close(); await once(server, 'close'); return port; };
const upgradeRequest = (port, path) => new Promise((resolve, reject) => {
  const client = net.connect(port, '127.0.0.1', () => {
    client.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
    resolve(client);
  });
  client.on('error', reject);
});
const get = (port, path) => new Promise((resolve, reject) => {
  http.get({host: '127.0.0.1', port, path}, response => { response.resume(); response.on('end', () => resolve(response.statusCode)); }).on('error', reject);
});

test('a visitor resetting the connection during a socket upgrade does not raise an unhandled error', async t => {
  const server = http.createServer((req, res) => res.end('ok'));
  server.on('upgrade', (req, socket) => {
    guardUpgradeSocket(socket);
    // The answer comes after the visitor has already gone.
    setTimeout(() => socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n'), 150);
  });
  const port = await listen(server);
  t.after(() => server.close());
  const client = await upgradeRequest(port, '/api/live');
  await wait(30);
  client.resetAndDestroy();
  await wait(300);
  assert.equal(await get(port, '/'), 200);
});

test('the public API gateway survives a visitor who resets the connection while its upstream answers', async t => {
  let held = 0;
  const upstream = http.createServer((req, res) => res.end('{}'));
  // The upstream accepts the request but never finishes the upgrade.
  upstream.on('upgrade', socket => { held++; void socket; });
  const upstreamPort = await listen(upstream);
  t.after(() => { upstream.closeAllConnections?.(); upstream.close(); });
  const port = await freePort();
  const env = {...process.env, INK_GATEWAY_PORT: String(port), INK_GATEWAY_UPSTREAM: `http://127.0.0.1:${upstreamPort}`};
  delete env.INK_ORIGIN_TOKEN;
  const gateway = spawn(process.execPath, [join(root, 'server/public-gateway.mjs')], {env, stdio: ['ignore', 'pipe', 'pipe']});
  let errors = '';
  gateway.stderr.on('data', chunk => { errors += chunk; });
  t.after(() => gateway.kill());
  await new Promise((resolve, reject) => {
    gateway.stdout.on('data', chunk => { if (String(chunk).includes('listening')) resolve(); });
    gateway.once('exit', code => reject(new Error(`Gateway stopped early (${code}): ${errors}`)));
  });
  const client = await upgradeRequest(port, '/api/live');
  for (let tries = 0; held === 0 && tries < 50; tries++) await wait(20);
  assert.equal(held, 1, 'the upgrade reached the upstream');
  client.resetAndDestroy();
  await wait(300);
  assert.equal(gateway.exitCode, null, `the gateway stopped: ${errors}`);
  assert.equal(await get(port, '/api/stats'), 200);
});

test('the public site guards each upgrade socket before any other work', async () => {
  const source = await readFile(join(root, 'server/public-site.mjs'), 'utf8');
  const handler = source.slice(source.indexOf("server.on('upgrade'"));
  assert.match(handler, /^server\.on\('upgrade',\(req,socket,head\)=>\{\s*guardUpgradeSocket\(socket\);/);
});
