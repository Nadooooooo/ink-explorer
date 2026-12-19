import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import { publicApiPath, allowedPublicMethod, proxyPublicApi, CLIENT_ADDRESS_HEADER, vouchedClient } from "./public-proxy.mjs";
import { guardUpgradeSocket } from "./upgrade-socket.mjs";
const port = Number(process.env.INK_GATEWAY_PORT || 4186);
const upstream = new URL(process.env.INK_GATEWAY_UPSTREAM || "http://127.0.0.1:4188");
const originToken = process.env.INK_ORIGIN_TOKEN;
const authorized = req => {
  if (!originToken) return true;
  const received = Buffer.from(String(req.headers["x-ink-origin-token"] || ""));
  const expected = Buffer.from(originToken);
  return received.length === expected.length && timingSafeEqual(received, expected);
};
if (upstream.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(upstream.hostname) || upstream.username || upstream.password || upstream.pathname !== "/" || upstream.search || upstream.hash) throw new Error("Gateway upstream must be loopback HTTP");
const route = req => {
  const url = new URL(req.url, "http://gateway.invalid");
  // Serve strips the mounted /ink prefix; accept it as well for direct tests
  // and reverse proxies that preserve their configured mount path.
  return publicApiPath(url.pathname.replace(/^\/ink(?=\/)/, "") + url.search);
};
const server = http.createServer((req, res) => {
  if (!authorized(req)) { res.writeHead(403, { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" }); return res.end("Forbidden"); }
  let path;
  try { path = route(req); } catch { res.writeHead(404); return res.end(); }
  // Only the public site, which holds the origin token, may name the visitor.
  return proxyPublicApi(req, res, { origin: upstream.origin, path, client: originToken ? req.headers[CLIENT_ADDRESS_HEADER] : undefined });
});
server.on("upgrade", (req, socket, head) => {
  guardUpgradeSocket(socket);
  if (!authorized(req)) { socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); return; }
  let path;
  try { path = route(req); } catch { return socket.destroy(); }
  if (!/^\/(?:testnet\/)?api\/live$/.test(path) || !allowedPublicMethod(path, req.method)) return socket.destroy();
  const headers = { ...req.headers, host: upstream.host };
  delete headers.authorization; delete headers.cookie;
  delete headers["x-ink-origin-token"];
  for (const key of Object.keys(headers)) if (key.startsWith("x-forwarded-") || key === "forwarded") delete headers[key];
  if (!originToken || !vouchedClient(headers[CLIENT_ADDRESS_HEADER])) delete headers[CLIENT_ADDRESS_HEADER];
  const request = http.request({ hostname: upstream.hostname, port: upstream.port, path, headers, method: "GET" });
  request.on("upgrade", (response, upstreamSocket, upstreamHead) => {
    socket.write(`HTTP/1.1 ${response.statusCode} Switching Protocols\r\n${Object.entries(response.headers).map(([key, value]) => `${key}: ${value}`).join("\r\n")}\r\n\r\n`);
    if (head.length) upstreamSocket.write(head); if (upstreamHead.length) socket.write(upstreamHead);
    socket.pipe(upstreamSocket).pipe(socket);
    socket.on("error", () => upstreamSocket.destroy()); socket.on("close", () => upstreamSocket.destroy()); upstreamSocket.on("error", () => socket.destroy());
  });
  request.on("response", response => { response.resume(); socket.destroy(); });
  request.on("error", () => socket.destroy()); socket.on("close", () => request.destroy());
  request.setTimeout(10000, () => request.destroy()); request.end();
});
server.listen(port, "127.0.0.1", () => console.log(`Ink public API gateway listening on loopback port ${port}`));
