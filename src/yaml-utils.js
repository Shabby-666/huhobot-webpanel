import { parseDocument, isMap, Scalar, YAMLMap, YAMLSeq } from 'yaml';

export const MAX_CONFIG_BYTES = 2 * 1024 * 1024;

/**
 * 解析 config.yml。返回 yaml Document，保留注释与原有排版。
 * @param {string} text
 */
export function parseConfig(text) {
  const doc = parseDocument(text, { prettyErrors: false, uniqueKeys: true });
  if (doc.errors.length) {
    throw new Error('config.yml 解析失败：' + doc.errors[0].message.split('\n')[0]);
  }
  const root = doc.toJS({ maxAliasCount: 100 });
  if (!root || typeof root !== 'object' || Array.isArray(root)) {
    throw new Error('config.yml 的顶层必须是键值映射');
  }
  return doc;
}

/** 读取当前配置，摊平成前端需要的 dotted-path 形式（等价于 Bukkit getValues(true)）。 */
export function flattenValues(doc) {
  const out = {};
  const walk = (value, prefix) => {
    for (const [rawKey, child] of Object.entries(value)) {
      const key = String(rawKey);
      const path = prefix ? prefix + '.' + key : key;
      if (child && typeof child === 'object' && !Array.isArray(child)) {
        walk(child, path);
      } else if (Array.isArray(child)) {
        out[path] = child.map((item) => normalizeJsValue(item));
      } else {
        out[path] = normalizeJsValue(child);
      }
    }
  };
  walk(doc.toJS({ maxAliasCount: 100 }) || {}, '');
  return out;
}

function normalizeJsValue(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map(normalizeJsValue);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[String(k)] = normalizeJsValue(v);
    return out;
  }
  return value;
}

/**
 * 把前端提交的 dotted-path 变更写回 Document。
 * @param {import('yaml').Document.Parsed} doc
 * @param {Record<string, any>} changes
 */
export function applyChanges(doc, changes) {
  let count = 0;
  for (const [rawPath, rawValue] of Object.entries(changes || {})) {
    const path = String(rawPath).trim();
    if (!path || path.includes('__proto__') || path.includes('constructor')) continue;
    const parts = path.split('.');
    let value = normalizeChangeValue(rawValue);
    // 保持已有条目的类型语义：数值/布尔控件的字符串输入由前端已转好，这里再做一次兜底。
    const previous = getIn(doc, parts);
    if (previous instanceof Scalar && value !== null && typeof value !== 'object') {
      if (typeof previous.value === 'boolean') value = value === true || value === 'true' || value === 1;
      else if (typeof previous.value === 'number') {
        const n = Number(value);
        value = Number.isFinite(n) ? n : 0;
      }
    }
    doc.setIn(parts, toYamlValue(value));
    count += 1;
  }
  return count;
}

function getIn(doc, parts) {
  let node = doc.contents;
  for (const part of parts) {
    if (!isMap(node)) return null;
    node = node.get(part, true);
    if (node === undefined) return null;
  }
  return node;
}

function normalizeChangeValue(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map(normalizeChangeValue);
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[String(k)] = normalizeChangeValue(v);
    return out;
  }
  return value;
}

/** 把普通 JS 值变成 yaml 节点；空字符串保持为空字符串而不是 null。 */
function toYamlValue(value) {
  if (Array.isArray(value)) {
    const seq = new YAMLSeq();
    for (const item of value) seq.add(toYamlValue(item));
    return seq;
  }
  if (value && typeof value === 'object') {
    const map = new YAMLMap();
    for (const [k, v] of Object.entries(value)) map.set(k, toYamlValue(v));
    return map;
  }
  return new Scalar(value === undefined ? null : value);
}

export function stringifyConfig(doc) {
  const text = doc.toString({ lineWidth: 0 });
  if (new TextEncoder().encode(text).length > MAX_CONFIG_BYTES) {
    throw new Error('生成的 config.yml 超过 ' + Math.round(MAX_CONFIG_BYTES / 1024) + ' KB 限制');
  }
  // 生成后再验一次，确保写回 KV 的一定是合法 YAML。
  const check = parseDocument(text, { uniqueKeys: true });
  if (check.errors.length) throw new Error('保存后的 YAML 校验失败：' + check.errors[0].message.split('\n')[0]);
  return text;
}

/** 生成给人看的字段数量摘要，调试用。 */
export function countLeaves(doc) {
  return Object.keys(flattenValues(doc)).length;
}
