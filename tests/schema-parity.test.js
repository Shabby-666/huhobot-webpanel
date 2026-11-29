import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { SECTIONS } from '../src/schema.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const KOTLIN_SCHEMA = existsSync(path.join(here, 'fixtures/WebUiSchema.kt'))
  ? path.join(here, 'fixtures/WebUiSchema.kt')
  : path.resolve(here, '../../../common/Bot/src/main/kotlin/agent/web/WebUiSchema.kt');

test('JS schema 与 Kotlin WebUiSchema 字段路径一致', () => {
  const kt = readFileSync(KOTLIN_SCHEMA, 'utf8');
  const ktPaths = new Set();
  for (const match of kt.matchAll(/FieldSpec\(\s*"([^"]+)"/g)) ktPaths.add(match[1]);

  const jsPaths = new Set();
  const walk = (fields) => {
    for (const field of fields || []) {
      jsPaths.add(field.path);
      walk(field.fields);
    }
  };
  for (const section of SECTIONS) walk(section.fields);

  const missing = [...jsPaths].filter((p) => !ktPaths.has(p));
  const extra = [...ktPaths].filter((p) => !jsPaths.has(p));
  assert.deepEqual(missing, [], 'JS 里有 Kotlin 不存在的字段');
  assert.deepEqual(extra, [], 'Kotlin 里有 JS 未复刻的字段');
});
