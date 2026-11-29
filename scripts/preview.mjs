// 本地预览：用 Node 的 http 服务承载 Worker，便于在没有 workerd 的机器上检查页面。
// 用法：npm run preview  → http://localhost:8791/
import http from 'node:http';

import worker from '../src/index.js';

const port = Number(process.env.PORT || 8791);
const store = new Map();
const env = {
  CONFIGS: {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); },
  },
};

http.createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const request = new Request('http://localhost:' + port + req.url, {
      method: req.method,
      headers: req.headers,
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : body,
    });
    const response = await worker.fetch(request, env);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(String(error && error.stack || error));
  }
}).listen(port, '127.0.0.1', () => {
  console.log('WebPanel preview: http://localhost:' + port + '/');
});
