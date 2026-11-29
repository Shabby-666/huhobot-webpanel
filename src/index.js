/**
 * HuHoBot WebPanel · Cloudflare Worker
 *
 * 流程：
 *   1. GET  /                        上传 config.yml 的页面
 *   2. POST /api/upload              上传配置，返回面板链接（含随机 token）
 *   3. GET  /<token>                 配置面板页面
 *   4. GET  /api/panel/<token>       读取 schema + 配置值
 *   5. POST /api/panel/<token>       保存修改，返回游戏内命令 hb config <token>
 *   6. GET  /api/config/<token>      插件端读取最终 config.yml（hb config 使用）
 */

import indexHtml from './ui/index.html';
import styleCss from './ui/style.client.txt';
import appJs from './ui/app.client.txt';
import { SECTIONS } from './schema.js';
import {
  MAX_CONFIG_BYTES,
  parseConfig,
  flattenValues,
  applyChanges,
  stringifyConfig,
} from './yaml-utils.js';

const KEY_PREFIX = 'panel:';
const TOKEN_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const TOKEN_LENGTH = 10;
const MAX_BODY_BYTES = 512 * 1024;
const SESSION_TTL_MS = 5 * 60 * 1000;
const NO_STORE = 'no-store';

const jsonHeaders = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': NO_STORE };

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: jsonHeaders });
}

function fail(message, status = 400) {
  return json({ error: message }, status);
}

function rawText(text, contentType, extraHeaders = {}) {
  return new Response(text, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': NO_STORE,
      ...extraHeaders,
    },
  });
}

function normalizeBaseUrl(request, env) {
  const configured = (env.BASE_URL || '').trim();
  const fallback = new URL(request.url).origin + '/';
  const base = configured || fallback;
  return base.endsWith('/') ? base : base + '/';
}

function makeToken() {
  const bytes = new Uint8Array(TOKEN_LENGTH);
  crypto.getRandomValues(bytes);
  let token = '';
  for (const byte of bytes) token += TOKEN_ALPHABET[byte % TOKEN_ALPHABET.length];
  return token;
}

async function newUniqueToken(env) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const token = makeToken();
    if (!(await env.CONFIGS.get(KEY_PREFIX + token))) return token;
  }
  throw new Error('无法生成唯一面板 ID，请稍后重试');
}

/**
 * 读取仍然有效的会话。超过 5 分钟没有任何访问就删除并拒绝使用。
 * @returns {Promise<{record?: object, error?: Response}>}
 */
async function liveRecord(env, token) {
  const record = await readRecord(env, token);
  if (!record) return { error: fail('面板不存在', 404) };
  if (!record.expiresAt || record.expiresAt <= Date.now()) {
    await env.CONFIGS.delete(KEY_PREFIX + token).catch(() => {});
    return { error: fail('链接已过期（5 分钟无访问），请重新上传 config.yml', 410) };
  }
  return { record };
}

/** 每次有效访问都往后顺延 5 分钟。 */
async function touch(env, token, record) {
  await writeRecord(env, token, { ...record, expiresAt: Date.now() + SESSION_TTL_MS })
    .catch(() => {});
  return { ...record, expiresAt: Date.now() + SESSION_TTL_MS };
}

/** @param {{ content: string, filename?: string, createdAt: number, updatedAt: number, expiresAt: number }} record */
async function readRecord(env, token) {
  const raw = await env.CONFIGS.get(KEY_PREFIX + token);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

async function writeRecord(env, token, record) {
  await env.CONFIGS.put(KEY_PREFIX + token, JSON.stringify(record));
}

function safeFilename(name) {
  const clean = String(name || 'config.yml').split(/[\\/]/).pop().trim();
  return /^[A-Za-z0-9._-]{1,80}$/.test(clean) ? clean : 'config.yml';
}

function tokenFromPath(pathname) {
  const match = /^\/([a-z0-9]{10})\/?$/.exec(pathname);
  return match ? match[1] : null;
}

async function readJsonBody(request) {
  const length = Number(request.headers.get('content-length') || 0);
  if (length > MAX_BODY_BYTES) throw new Error('请求体过大');
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) throw new Error('请求体过大');
  try {
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('请求体必须是 JSON 对象');
    return data;
  } catch (error) {
    throw new Error(error.message || '请求体不是合法 JSON');
  }
}

async function handleUpload(request, env) {
  const body = await readJsonBody(request);
  const content = body.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error('请上传非空的 config.yml 内容');
  if (new TextEncoder().encode(content).length > MAX_CONFIG_BYTES) {
    throw new Error('config.yml 超过 ' + Math.round(MAX_CONFIG_BYTES / 1024) + ' KB 限制');
  }
  // 先在内存里验一遍，坏文件不进 KV。
  parseConfig(content);

  const token = await newUniqueToken(env);
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  await writeRecord(env, token, {
    content,
    filename: safeFilename(body.filename),
    createdAt: now,
    updatedAt: now,
    expiresAt,
  });

  const base = normalizeBaseUrl(request, env);
  return json({
    token,
    url: base + token,
    command: 'hb config ' + token,
    createdAt: now,
    expiresAt,
  });
}

async function handlePanelGet(env, token) {
  const { record, error } = await liveRecord(env, token);
  if (error) return error;
  const current = await touch(env, token, record);
  let doc;
  try {
    doc = parseConfig(current.content);
  } catch (error) {
    return fail('已保存的配置无法解析：' + error.message, 500);
  }
  return json({
    token,
    schema: SECTIONS,
    values: flattenValues(doc),
    filename: current.filename || 'config.yml',
    createdAt: current.createdAt,
    updatedAt: current.updatedAt,
    expiresAt: current.expiresAt,
  });
}

async function handlePanelSave(request, env, token) {
  const { record, error } = await liveRecord(env, token);
  if (error) return error;
  const current = await touch(env, token, record);
  const body = await readJsonBody(request);
  const changes = body.changes;
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
    return fail('changes 必须是对象');
  }

  const doc = parseConfig(record.content);
  const applied = applyChanges(doc, changes);
  if (applied === 0) return fail('没有可保存的修改');

  const content = stringifyConfig(doc);
  const updatedAt = Date.now();
  await writeRecord(env, token, {
    ...current,
    content,
    updatedAt,
  });
  return json({
    ok: true,
    token,
    command: 'hb config ' + token,
    updatedAt,
    expiresAt: current.expiresAt,
    applied,
    values: flattenValues(doc),
  });
}

async function handleRawConfig(env, token, download = false) {
  const { record, error } = await liveRecord(env, token);
  if (error) return error;
  await touch(env, token, record);
  // 确保交给插件的一定是合法 YAML。
  parseConfig(record.content);
  const headers = download
    ? { 'Content-Disposition': 'attachment; filename="config.yml"' }
    : {};
  return rawText(record.content, 'text/plain; charset=utf-8', headers);
}

export default {
  /** @param {Request} request @param {{ CONFIGS: KVNamespace, BASE_URL?: string }} env */
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      const path = url.pathname;
      const method = request.method.toUpperCase();

      if (path === '/api/health') {
        return json({ ok: true, service: 'huhobot-webpanel', tokenLength: TOKEN_LENGTH });
      }

      if (path === '/api/upload') {
        if (method !== 'POST') return fail('仅支持 POST', 405);
        return await handleUpload(request, env);
      }

      let match = /^\/api\/panel\/([a-z0-9]{10})\/?$/.exec(path);
      if (match) {
        if (method === 'GET') return await handlePanelGet(env, match[1]);
        if (method === 'POST') return await handlePanelSave(request, env, match[1]);
        return fail('仅支持 GET / POST', 405);
      }

      match = /^\/api\/(?:config|download)\/([a-z0-9]{10})\/?$/.exec(path);
      if (match) {
        if (method !== 'GET') return fail('仅支持 GET', 405);
        return await handleRawConfig(env, match[1], path.includes('/download/'));
      }

      if (path === '/style.css') return rawText(styleCss, 'text/css; charset=utf-8');
      if (path === '/app.js') return rawText(appJs, 'application/javascript; charset=utf-8');

      if (path === '/') return rawText(indexHtml, 'text/html; charset=utf-8');

      const token = tokenFromPath(path);
      if (token) {
        const { record, error } = await liveRecord(env, token);
        if (error) return error;
        await touch(env, token, record);
        return rawText(indexHtml, 'text/html; charset=utf-8');
      }

      return fail('页面不存在', 404);
    } catch (error) {
      const message = error && error.message ? error.message : '服务器内部错误';
      console.error('WebPanel error:', error);
      return fail(message, 400);
    }
  },
};
