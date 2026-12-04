import { parse } from 'yaml';

export interface MatterResult {
  data: Record<string, any>;
  content: string;
}

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Recursively strips prototype-pollution keys (`__proto__`, `constructor`, `prototype`)
 * from parsed YAML objects and arrays in place (CWE-1321).
 */
function sanitizeYamlValue(value: unknown, seen = new Set<object>()): unknown {
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) return value;
  seen.add(value);

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      value[i] = sanitizeYamlValue(value[i], seen);
    }
    return value;
  }

  const obj = value as Record<string, unknown>;
  const safe: Record<string, unknown> = {};
  for (const key of Object.keys(obj)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    safe[key] = sanitizeYamlValue(obj[key], seen);
  }
  return safe;
}

/**
 * Find the end of an opening `---` line (`---` followed by optional spaces/tabs and `\n` or `\r\n`).
 * Returns -1 if `str` does not begin with a valid YAML frontmatter fence.
 */
function matchOpeningFence(str: string, offset: number): number {
  if (
    str.charCodeAt(offset) !== 45 ||
    str.charCodeAt(offset + 1) !== 45 ||
    str.charCodeAt(offset + 2) !== 45
  ) {
    return -1;
  }

  let i = offset + 3;
  while (i < str.length) {
    const code = str.charCodeAt(i);
    if (code === 32 || code === 9) {
      i++;
      continue;
    }
    if (code === 10) return i + 1; // \n
    if (code === 13 && str.charCodeAt(i + 1) === 10) return i + 2; // \r\n
    return -1;
  }
  return -1;
}

/**
 * Check if `str` at `lineStart` is a closing `---` delimiter (`---[ \t]*(\r?\n|$)`).
 * Returns the index immediately after the closing line (including one trailing line break), or -1.
 */
function matchClosingFence(str: string, lineStart: number): number {
  if (
    str.charCodeAt(lineStart) !== 45 ||
    str.charCodeAt(lineStart + 1) !== 45 ||
    str.charCodeAt(lineStart + 2) !== 45
  ) {
    return -1;
  }

  let i = lineStart + 3;
  while (i < str.length) {
    const code = str.charCodeAt(i);
    if (code === 32 || code === 9) {
      i++;
      continue;
    }
    if (code === 10) return i + 1;
    if (code === 13 && str.charCodeAt(i + 1) === 10) return i + 2;
    return -1;
  }
  return i; // EOF immediately after `---`
}

/**
 * Extracts and parses YAML frontmatter from a string.
 * Mimics the API of `gray-matter` with zero-regex O(1) fast-path and prototype-pollution hardening.
 */
export function matter(str: string): MatterResult {
  if (typeof str !== 'string' || str.length < 6) {
    return { data: {}, content: typeof str === 'string' ? str : '' };
  }

  // Strip optional UTF-8 BOM at index 0
  const startOffset = str.charCodeAt(0) === 0xfeff ? 1 : 0;
  const openEnd = matchOpeningFence(str, startOffset);
  if (openEnd === -1) {
    return { data: {}, content: str };
  }

  // Handle immediate empty frontmatter: `---\n---\n`
  const immediateClose = matchClosingFence(str, openEnd);
  if (immediateClose !== -1) {
    return { data: {}, content: str.slice(immediateClose) };
  }

  // Fast native indexOf scan for `\n---` closing delimiter
  let searchFrom = openEnd;
  let yamlEnd = -1;
  let closeEnd = -1;

  while (searchFrom < str.length) {
    const nlIdx = str.indexOf('\n---', searchFrom);
    if (nlIdx === -1) break;

    const candidateCloseEnd = matchClosingFence(str, nlIdx + 1);
    if (candidateCloseEnd !== -1) {
      // Trim preceding `\r` if CRLF
      yamlEnd = nlIdx > openEnd && str.charCodeAt(nlIdx - 1) === 13 ? nlIdx - 1 : nlIdx;
      closeEnd = candidateCloseEnd;
      break;
    }
    searchFrom = nlIdx + 4;
  }

  if (closeEnd === -1) {
    return { data: {}, content: str };
  }

  const yamlStr = str.slice(openEnd, yamlEnd);
  if (!yamlStr.trim()) {
    return { data: {}, content: str.slice(closeEnd) };
  }

  const content = str.slice(closeEnd);

  try {
    // Limit alias expansion (`maxAliasCount: 32`) to defeat Billion Laughs YAML bombs
    const parsed = parse(yamlStr, { maxAliasCount: 32 });
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { data: {}, content };
    }
    const safeData = sanitizeYamlValue(parsed) as Record<string, any>;
    return { data: safeData, content };
  } catch {
    // Return empty data while preserving body if YAML syntax is malformed
    return { data: {}, content };
  }
}

export default matter;