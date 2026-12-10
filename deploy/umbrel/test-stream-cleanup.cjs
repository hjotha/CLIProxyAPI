const assert = require("node:assert/strict");
const { once } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const express = require("/app/node_modules/express");

async function listen(server) {
  const ready = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await ready;
  return server.address().port;
}

async function closesWithin(close, path) {
  let timer;
  try {
    await Promise.race([
      close,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Upstream stayed open for ${path}`)), 1500);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const requests = new Map();
  const sockets = new Set();
  const upstream = http.createServer((req, res) => {
    req.resume();
    req.once("end", () => {
      if (req.url === "/complete") {
        res.end("OK");
        return;
      }

      const received = requests.get(req.url);
      received(once(res, "close"));
      if (req.url.startsWith("/stream/")) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write("data: first\n\n");
      }
    });
  });
  const port = await listen(upstream);

  const manifest = `/tmp/proxy-test-${process.pid}.yml`;
  fs.writeFileSync(manifest, "id: proxy-test\nname: Proxy test\n");
  Object.assign(process.env, {
    APP_MANIFEST_FILE: manifest,
    CUSTOM_DOTENV_FILE: "/dev/null",
    APP_HOST: "127.0.0.1",
    APP_PORT: String(port),
    MANAGER_IP: "127.0.0.1",
    PROXY_AUTH_ADD: "false",
    UMBREL_AUTH_SECRET: "test-secret",
    LOG_LEVEL: "silent",
  });

  const app = express();
  require("/app/utils/proxy.js").apply(app);
  const proxy = http.createServer(app);
  for (const server of [upstream, proxy]) {
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
    });
  }
  const base = `http://127.0.0.1:${await listen(proxy)}`;

  try {
    const body = await new Promise((resolve, reject) => {
      http.get(`${base}/complete`, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => { body += chunk; });
        res.on("end", () => resolve(body));
      }).on("error", reject);
    });
    assert.equal(body, "OK");

    const paths = Array.from({ length: 24 }, (_, i) =>
      `/${i % 2 ? "stream" : "pending"}/${i}`);
    const outcomes = await Promise.allSettled(paths.map(async (path) => {
      const received = new Promise((resolve) => {
        requests.set(path, (close) => resolve({ close }));
      });
      const request = http.request(`${base}${path}`, { method: "POST" });
      request.on("error", () => {});
      const response = path.startsWith("/stream/") ? once(request, "response") : null;
      request.end("{}");
      const { close } = await received;

      if (response) {
        const [clientResponse] = await response;
        const [chunk] = await once(clientResponse, "data");
        assert.match(chunk.toString(), /data: first/);
      }
      request.destroy();
      await closesWithin(close, path);
    }));
    const failures = outcomes.filter((outcome) => outcome.status === "rejected");
    assert.equal(failures.length, 0,
      `${failures.length}/${paths.length} cancellations leaked an upstream connection. ${failures[0]?.reason.message ?? ""}`);
    console.log("PASS normal response and 24 upstream closes after cancellation (12 before headers, 12 during SSE)");
  } finally {
    for (const socket of sockets) socket.destroy();
    proxy.close();
    upstream.close();
    fs.unlinkSync(manifest);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
