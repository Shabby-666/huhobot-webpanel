import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import worker from '../src/index.js';
import { parseConfig, flattenValues, applyChanges, stringifyConfig } from '../src/yaml-utils.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = existsSync(path.join(here, 'fixtures/config.yml'))
  ? path.join(here, 'fixtures/config.yml')
  : path.resolve(here, '../../../server/Spigot/src/main/resources/config.yml');
const configText = readFileSync(CONFIG_PATH, 'utf8');

function memoryKv() {
  const store = new Map();
  return {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); },
    async delete(key) { store.delete(key); },
    get store() { return store; },
  };
}

function call(request, env) {
  return worker.fetch(request, env);
}

test('真实 config.yml 可以被解析并摊平成 dotted path', () => {
  const doc = parseConfig(configText);
  const values = flattenValues(doc);
  assert.equal(values['bot.name'], 'HuHoBot');
  assert.equal(typeof values['chat-format.post-chat'], 'boolean');
  assert.ok(Object.keys(values).some((key) => key.startsWith('commands.agent.')));
  assert.ok(Object.keys(values).some((key) => key.startsWith('online-list.skin.sources')));
});

test('修改写回后 YAML 仍可解析，注释保留', () => {
  const doc = parseConfig(configText);
  const n = applyChanges(doc, {
    'bot.name': '我的服务器',
    'commands.agent.enable': false,
    'online-list.columns': 2,
    'bot.groups': ['AAA', 'BBB'],
  });
  assert.equal(n, 4);
  const text = stringifyConfig(doc);
  assert.match(text, /name: 我的服务器/);
  assert.match(text, /HuHoBot Agent 配置/);
  const values = flattenValues(parseConfig(text));
  assert.equal(values['bot.name'], '我的服务器');
  assert.equal(values['commands.agent.enable'], false);
  assert.equal(values['online-list.columns'], 2);
  assert.deepEqual(values['bot.groups'], ['AAA', 'BBB']);
});

test('Worker 全流程：上传 → 读取 → 保存 → 插件拉取', async () => {
  const env = { CONFIGS: memoryKv(), BASE_URL: 'https://webpanel.huhobot.dpdns.org/' };
  const uploaded = await call(new Request('http://localhost/api/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: configText, filename: 'config.yml' }),
  }), env);
  assert.equal(uploaded.status, 200);
  const upload = await uploaded.json();
  assert.match(upload.token, /^[a-z0-9]{10}$/);
  assert.equal(upload.url, 'https://webpanel.huhobot.dpdns.org/' + upload.token);
  assert.equal(upload.command, 'hb config ' + upload.token);

  const panelRes = await call(new Request('http://localhost/api/panel/' + upload.token), env);
  assert.equal(panelRes.status, 200);
  const panel = await panelRes.json();
  assert.ok(panel.schema.length > 20);
  assert.equal(panel.values['bot.name'], 'HuHoBot');

  const saveRes = await call(new Request('http://localhost/api/panel/' + upload.token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ changes: { 'bot.name': '测试服', 'server-notify.enabled': false } }),
  }), env);
  assert.equal(saveRes.status, 200);
  const saved = await saveRes.json();
  assert.equal(saved.command, 'hb config ' + upload.token);
  assert.equal(saved.applied, 2);

  const rawRes = await call(new Request('http://localhost/api/config/' + upload.token), env);
  assert.equal(rawRes.status, 200);
  const raw = await rawRes.text();
  const rawValues = flattenValues(parseConfig(raw));
  assert.equal(rawValues['bot.name'], '测试服');
  assert.equal(rawValues['server-notify.enabled'], false);

  const html = await call(new Request('http://localhost/' + upload.token), env);
  assert.equal(html.status, 200);
  assert.match(await html.text(), /id="config-form"/);

  const missing = await call(new Request('http://localhost/api/panel/zzzzzzzzzz'), env);
  assert.equal(missing.status, 404);
});

test('会话 5 分钟无访问后过期，链接立即失效并删除', async () => {
  const env = { CONFIGS: memoryKv() };
  const uploaded = await call(new Request('http://localhost/api/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: configText }),
  }), env);
  const { token } = await uploaded.json();
  const key = 'panel:' + token;
  const record = JSON.parse(env.CONFIGS.store.get(key));
  env.CONFIGS.store.set(key, JSON.stringify({ ...record, expiresAt: Date.now() - 1 }));

  const res = await call(new Request('http://localhost/api/panel/' + token), env);
  assert.equal(res.status, 410);
  assert.equal(env.CONFIGS.store.has(key), false);
  const raw = await call(new Request('http://localhost/api/config/' + token), env);
  assert.equal(raw.status, 404);
});

test('每次访问都会把会话再延长 5 分钟', async () => {
  const env = { CONFIGS: memoryKv() };
  const uploaded = await call(new Request('http://localhost/api/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: configText }),
  }), env);
  const { token } = await uploaded.json();
  const key = 'panel:' + token;
  const record = JSON.parse(env.CONFIGS.store.get(key));
  env.CONFIGS.store.set(key, JSON.stringify({ ...record, expiresAt: Date.now() + 1000 }));

  const res = await call(new Request('http://localhost/api/panel/' + token), env);
  assert.equal(res.status, 200);
  const after = JSON.parse(env.CONFIGS.store.get(key));
  assert.ok(after.expiresAt > Date.now() + 4 * 60 * 1000);
});

test('非法 YAML 不进入 KV', async () => {
  const env = { CONFIGS: memoryKv() };
  const res = await call(new Request('http://localhost/api/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: 'bot: [unclosed' }),
  }), env);
  assert.equal(res.status, 400);
  assert.equal(env.CONFIGS.store.size, 0);
});
