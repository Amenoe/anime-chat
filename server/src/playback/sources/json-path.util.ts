/**
 * 轻量零依赖 JSONPath 求值器（对齐 Animeko `utils/jsonpath` 能力子集）。
 *
 * 支持语法：
 * - `$` 根对象
 * - `$.a.b` 点号路径
 * - `$[*]` / `$.info.rows[*].vod_id` 数组或对象通配符
 * - `$[0]` 数组下标
 * - `$[*]['url', 'link']` / `$.list[*]['id']` 单键或多候选键括号访问
 */

type PathToken =
  | { type: 'wildcard' }
  | { type: 'index'; index: number }
  | { type: 'key'; key: string }
  | { type: 'multiKey'; keys: string[] };

function tokenizeJsonPath(expr: string): PathToken[] | null {
  const s = (expr || '').trim();
  if (!s.startsWith('$')) return null;

  const tokens: PathToken[] = [];
  let i = 1;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '.') {
      i++;
      // 跳过容错性的 '..'（暂按单层属性处理）
      if (s[i] === '.') i++;
      let key = '';
      while (i < s.length && s[i] !== '.' && s[i] !== '[') {
        key += s[i++];
      }
      if (key === '*') {
        tokens.push({ type: 'wildcard' });
      } else if (key) {
        tokens.push({ type: 'key', key });
      }
    } else if (ch === '[') {
      const end = s.indexOf(']', i);
      if (end < 0) return null;
      const inner = s.slice(i + 1, end).trim();
      i = end + 1;
      if (inner === '*') {
        tokens.push({ type: 'wildcard' });
      } else if (/^\d+$/.test(inner)) {
        tokens.push({ type: 'index', index: Number(inner) });
      } else {
        const keys = [...inner.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
        if (keys.length === 1) {
          tokens.push({ type: 'key', key: keys[0] });
        } else if (keys.length > 1) {
          tokens.push({ type: 'multiKey', keys });
        } else if (inner) {
          tokens.push({ type: 'key', key: inner });
        }
      }
    } else {
      i++;
    }
  }
  return tokens;
}

export function evalJsonPath(root: unknown, expr: string): unknown[] {
  const tokens = tokenizeJsonPath(expr);
  if (!tokens) return [];

  let nodes: unknown[] = [root];
  for (const tok of tokens) {
    const next: unknown[] = [];
    for (const node of nodes) {
      if (node == null || typeof node !== 'object') continue;
      if (tok.type === 'wildcard') {
        if (Array.isArray(node)) {
          next.push(...node);
        } else {
          next.push(...Object.values(node as Record<string, unknown>));
        }
      } else if (tok.type === 'index') {
        if (Array.isArray(node) && tok.index < node.length) {
          next.push(node[tok.index]);
        }
      } else if (tok.type === 'key') {
        if (!Array.isArray(node) && tok.key in node) {
          next.push((node as Record<string, unknown>)[tok.key]);
        }
      } else if (tok.type === 'multiKey') {
        if (!Array.isArray(node)) {
          const obj = node as Record<string, unknown>;
          for (const key of tok.keys) {
            if (key in obj && obj[key] != null && String(obj[key]).trim()) {
              next.push(obj[key]);
              break;
            }
          }
        }
      }
    }
    nodes = next;
    if (!nodes.length) break;
  }

  return nodes;
}

/** 提取 JSONPath 命中结果的单个字符串值（兼容嵌套单元素数组/对象） */
export function jsonValueToString(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === 'string') return value.trim() || null;
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value) && value.length > 0) {
    return jsonValueToString(value[0]);
  }
  if (typeof value === 'object') {
    const values = Object.values(value as Record<string, unknown>);
    if (values.length > 0) return jsonValueToString(values[0]);
  }
  return null;
}

export function evalJsonPathStrings(root: unknown, expr: string): string[] {
  const results: string[] = [];
  for (const item of evalJsonPath(root, expr)) {
    const str = jsonValueToString(item);
    if (str) results.push(str);
  }
  return results;
}

export function evalJsonPathFirstString(
  root: unknown,
  expr: string,
): string | null {
  for (const item of evalJsonPath(root, expr)) {
    const str = jsonValueToString(item);
    if (str) return str;
  }
  return null;
}
