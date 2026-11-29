// 让 Node 测试像 Wrangler 一样把 src/ui/* 当作纯文本模块导入。
import { readFile } from 'node:fs/promises';

export async function load(url, context, nextLoad) {
  if (/\/src\/ui\/[^/]+\.(?:html|css|txt)$/.test(url)) {
    const source = await readFile(new URL(url), 'utf8');
    return {
      format: 'module',
      shortCircuit: true,
      source: 'export default ' + JSON.stringify(source) + ';',
    };
  }
  return nextLoad(url, context);
}
