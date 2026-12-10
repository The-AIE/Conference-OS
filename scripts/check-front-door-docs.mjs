#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Front-door doc checker.
 *
 * Fails closed. A doc that cannot be read, a package.json that cannot be
 * parsed, a glob that cannot be evaluated, or a path that escapes the
 * repository is a violation. None of those is reported as a pass.
 *
 * Checks README.md, ARCHITECTURE.md, CONTRIBUTING.md, and Markdown under docs/:
 * - a relative link whose target is missing
 * - a backticked repo path that does not exist
 * - an `npm run <key>` whose key is not a script
 * - zero quickstart commands in README.md
 *
 * Known limits (each one has a test that locks the behavior):
 * - Fenced code is not scanned for Markdown links. A fence is not a link.
 *   The same broken target outside a fence is a violation.
 * - A fence that is still open at end of file is `unclosed-fence`. The tail
 *   was not scanned, so the run fails instead of treating that tail as clean.
 * - A site-absolute link (`/organizer`) is not a repository file.
 * - A backticked token is a repo path only when it is location-shaped:
 *   it contains `/` and its first segment is a top-level entry (or it
 *   starts with `./`, `../`, or `@/`), it starts with `.`, it is an
 *   exact top-level name, it ends with `.md` or `.json`, or it has at
 *   least two dots and a source extension (`vitest.config.ts`).
 *   `page.tsx`, `tools/list`, env keys, and symbols are not repo paths.
 * - `npm test` without `run` is not compared to package.json scripts.
 * - `npm run` whose key is not on the same line is `malformed-npm-run`,
 *   not a skip.
 */

import {
  globSync,
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { isAbsolute, join, relative, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  indentationColumns,
  listItemIndent,
  markdownAnalysis,
  markdownColumns,
  markdownLineRecords,
  normalizeAnchor,
  normalizeMarkdownLineEndings,
  referenceLineView,
} from './markdown-anchor-contracts.mjs';

import { checkLocalRestoreContract } from './lib/local-restore-contract.mjs';

export const FRONT_DOOR_FILES = ['README.md', 'ARCHITECTURE.md', 'CONTRIBUTING.md'];
const CITED_PATH_FILES = new Set(['DOCUMENTATION.md', 'docs/DEPLOYMENT.md', 'docs/api/inventory.md', 'docs/runbooks/ata-upgrade.md']);

export const README_LINE_LIMIT = 200;

const ALIAS_EXTENSIONS = ['.ts', '.tsx', '.mjs', '.js', '.mts'];

export function lineCount(text) {
  if (text.length === 0) return 0;
  const parts = text.split('\n');
  return text.endsWith('\n') ? parts.length - 1 : parts.length;
}

export function lineAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

export function countQuickstartCommands(text) {
  const patterns = [
    /\bnpm[ \t]+ci\b/g,
    /\bnpm[ \t]+run[ \t]+\S+/g,
    /\bcp[ \t]+\.env\.example[ \t]+\.env\b/g,
    /\bnpx[ \t]+prisma[ \t]+generate\b/g,
    /\bnpx[ \t]+prisma[ \t]+migrate[ \t]+deploy\b/g,
    /\bnode[ \t]+(?:--test[ \t]+)?scripts\/\S+/g,
  ];
  let count = 0;
  for (const pattern of patterns) {
    const found = text.match(pattern);
    if (found) count += found.length;
  }
  return count;
}

function violation(code, file, line, detail) {
  return { code, file, line, detail };
}

function loadScripts(root, violations) {
  let text;
  try {
    text = readFileSync(join(root, 'package.json'), 'utf8');
  } catch (error) {
    violations.push(
      violation(
        'unreadable-package-json',
        'package.json',
        1,
        `cannot read package.json: ${error.code || error.message}`
      )
    );
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    violations.push(
      violation(
        'unreadable-package-json',
        'package.json',
        1,
        `cannot parse package.json: ${error.message}`
      )
    );
    return null;
  }
  if (
    !parsed ||
    typeof parsed.scripts !== 'object' ||
    parsed.scripts === null ||
    Array.isArray(parsed.scripts)
  ) {
    violations.push(
      violation(
        'unreadable-package-json',
        'package.json',
        1,
        'package.json scripts is missing or not an object'
      )
    );
    return null;
  }
  return parsed.scripts;
}

function topLevelNames(root) {
  try {
    return new Set(readdirSync(root));
  } catch (error) {
    return { error };
  }
}

function insideRoot(root, abs) {
  const rootAbs = resolve(root);
  const rel = relative(rootAbs, abs);
  if (rel === '') return true;
  if (rel.startsWith('..') || isAbsolute(rel)) return false;
  return true;
}

function locateExact(root, relPosix) {
  const segments = relPosix.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.length === 0) return { ok: false, code: 'missing-target', detail: relPosix };
  if (segments.includes('..')) return { ok: false, code: 'path-escapes-repo', detail: relPosix };
  let current = resolve(root);
  for (const segment of segments) {
    let names;
    try {
      names = readdirSync(current);
    } catch (error) {
      return {
        ok: false,
        code: 'cannot-resolve',
        detail: `cannot list ${current}: ${error.code || error.message}`,
      };
    }
    if (!names.includes(segment)) return { ok: false, code: 'missing-target', detail: relPosix };
    current = join(current, segment);
  }
  try {
    statSync(current);
  } catch {
    return { ok: false, code: 'missing-target', detail: relPosix };
  }
  try {
    const realRoot = realpathSync(resolve(root));
    const realTarget = realpathSync(current);
    if (!insideRoot(realRoot, realTarget)) {
      return { ok: false, code: 'path-escapes-repo', detail: relPosix };
    }
  } catch (error) {
    return {
      ok: false,
      code: 'cannot-resolve',
      detail: `cannot resolve ${relPosix}: ${error.code || error.message}`,
    };
  }
  return { ok: true };
}

function existsExact(root, relPosix) {
  return locateExact(root, relPosix).ok;
}

function resolveRepoPath(root, fromDir, relPath) {
  const abs = resolve(fromDir, relPath);
  if (!insideRoot(root, abs)) {
    return { ok: false, code: 'path-escapes-repo', detail: relPath };
  }
  const rel = relative(resolve(root), abs).split('\\').join('/');
  return locateExact(root, rel);
}

function stripColumns(line, columns) {
  let index = 0, used = 0;
  while (index < line.length && used < columns && /[ \t]/.test(line[index])) {
    used += line[index] === '\t' ? 4 - (used % 4) : 1;
    index += 1;
  }
  return used >= columns ? line.slice(index) : null;
}
function fenceMarker(line, base = 0) {
  const relative = stripColumns(line.replace(/\r$/, ''), base);
  if (relative == null) return null;
  const match = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(relative);
  return !match || (match[2][0] === '`' && match[3].includes('`')) ? null : { marker: match[2], base, indent: match[1].length, info: match[3].trim() };
}
function closesFence(line, fence) {
  const view = referenceLineView(line.replace(/\r$/, ''), fence.base, fence.quoteDepth);
  const relative = stripColumns(view.content, fence.base);
  if (relative == null) return false;
  const match = /^ {0,3}(`{3,}|~{3,})([ \t]*)$/.exec(relative);
  return Boolean(match && match[1][0] === fence.marker[0] && match[1].length >= fence.marker.length);
}
function frontMatterEnd(lines) {
  if (lines[0]?.replace(/\r$/, '') !== '---') return -1;
  let metadata = false;
  for (let index = 1; index < lines.length; index += 1) {
    const body = lines[index].replace(/\r$/, '');
    if (body === '---') return metadata ? index : -1;
    if (/^[A-Za-z0-9_-]+[ \t]*:/.test(body)) metadata = true;
  }
  return -1;
}
const HTML_BLOCK_TAGS = 'address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul';
const HTML_BLOCK_TAG = new RegExp(`^<\/?(?:${HTML_BLOCK_TAGS})(?:[ \t>]|/>|$)`, 'i');
const COMPLETE_HTML_TAG = /^ {0,3}<\/?[A-Za-z][A-Za-z0-9-]*(?:[ \t]+[A-Za-z_:][A-Za-z0-9_.:-]*(?:[ \t]*=[ \t]*(?:[^ "'=<>`\t]+|'[^']*'|"[^"]*"))?)*[ \t]*\/?>[ \t]*$/;
const BLANK_HTML_BLOCK_END = /^[ \t]*$/;
function htmlBlockEnd(line, paragraphOpen) {
  if (!/^ {0,3}</.test(line)) return null;
  const body = line.trimStart();
  const raw = /^<(script|pre|style|textarea)(?:[ \t>]|$)/i.exec(body);
  if (raw) return { end: new RegExp(`</${raw[1]}>`, 'i'), attributes: /^(?:pre|textarea)$/i.test(raw[1]) };
  if (body.startsWith('<!--')) return { end: /-->/, comment: true };
  if (body.startsWith('<?')) return { end: /\?>/ };
  if (/^<![A-Z]/.test(body)) return { end: />/ };
  if (body.startsWith('<![CDATA[')) return { end: /\]\]>/ };
  if (HTML_BLOCK_TAG.test(body)) return { end: BLANK_HTML_BLOCK_END, blank: true, attributes: true };
  return !paragraphOpen && COMPLETE_HTML_TAG.test(line) ? { end: BLANK_HTML_BLOCK_END, blank: true, attributes: true } : null;
}

function renderedHtmlTags(text, states) {
  const output = Array(text.length).fill('\0');
  let line = 0;
  for (let start = 0; start < text.length; start += 1) {
    if (text[start] === '\n') { line += 1; continue; }
    if (text[start] !== '<' || !states[line]?.htmlAttributes || !/[A-Za-z/]/.test(text[start + 1] ?? '')) continue;
    let quote, cursor = start + 1, tagLine = line, skipUntil = 0, visible = [start];
    for (; cursor < text.length; cursor += 1) {
      if (cursor < skipUntil) continue;
      const character = text[cursor];
      visible.push(cursor);
      if (character === '\n') { tagLine += 1; if (!states[tagLine]?.htmlAttributes) break; skipUntil = cursor + 1 + (states[tagLine].containerPrefix ?? 0); }
      else if (quote) { if (character === quote) quote = null; }
      else if (character === '"' || character === "'") quote = character;
      else if (character === '>') {
        for (const index of visible) output[index] = text[index];
        start = cursor;
        line = tagLine;
        break;
      }
    }
  }
  return output.join('');
}

function parseMarkdown(text, diagnostics) {
  text = normalizeMarkdownLineEndings(text);
  const lines = text.split('\n'), records = markdownLineRecords(text), states = [], stack = [], fences = [];
  const metadataEnd = frontMatterEnd(lines);
  let previousBlank = true, paragraphOpen = false, paragraphQuotes = 0, fence = null, htmlEnd = null, openedAt = 0;
  let containerLimitLine = 0;
  for (const [lineIndex, source] of lines.entries()) {
    const raw = records[lineIndex]?.line ?? source.replace(/\r$/, '');
    if (lineIndex <= metadataEnd) {
      states.push({ code: false, fenced: false, metadata: true, listContent: 0 });
      continue;
    }
    if (fence) {
      const fenceView = referenceLineView(raw.replace(/\r$/, ''), fence.base);
      const contained = fence.quoteDepth ? fenceView.quoteDepth >= fence.quoteDepth && stripColumns(fenceView.content, fence.base) != null : raw.trim() === '' || stripColumns(fenceView.content, fence.base) != null;
      if (contained) {
        states.push({ code: false, fenced: true, listContent: fence.base });
        if (closesFence(raw, fence)) { fence.block.closed = true; fence = null; }
        else {
          const body = referenceLineView(raw, fence.base, fence.quoteDepth).content;
          const relative = stripColumns(body, fence.base) ?? '';
          // CommonMark removes up to the opener's own indentation as well
          // as the containing list/quote margin, preserving any excess.
          let content = relative, removed = 0;
          while (removed < fence.indent && /^[ \t]/.test(content)) {
            removed += content[0] === '\t' ? 4 - removed % 4 : 1;
            content = content.slice(1);
          }
          fence.block.lines.push(' '.repeat(Math.max(0, removed - fence.indent)) + content);
        }
        paragraphOpen = false;
        previousBlank = false;
        continue;
      }
      fence = null;
    }
    if (htmlEnd) {
      const htmlView = referenceLineView(raw.replace(/\r$/, ''), htmlEnd.base, htmlEnd.quoteDepth), body = htmlView.content, contained = htmlView.quoteDepth >= htmlEnd.quoteDepth && (!body.trim() || htmlEnd.base === 0 || indentationColumns(body) >= htmlEnd.base);
      if (!contained || htmlEnd.blank && !body.trim()) htmlEnd = null;
      else {
        const commentClose = htmlEnd.comment ? body.indexOf('-->') : -1;
        states.push({ code: false, fenced: false, html: true, htmlAttributes: htmlEnd.attributes, containerPrefix: htmlView.contentIndex, commentSuffix: commentClose < 0 ? null : body.slice(commentClose + 3), listContent: htmlEnd.base });
        if (htmlEnd.end.test(body)) htmlEnd = null;
        paragraphOpen = false;
        previousBlank = !body.trim();
        continue;
      }
    }
    // A quote outside the current list closes that list before quote stripping
    // adds its content indentation to the line view.
    while (stack.length) {
      const parent = stack.at(-1);
      const boundary = referenceLineView(raw, parent.content, parent.quoteDepth).content;
      if (!/^[ \t]*>/.test(boundary) || indentationColumns(boundary) >= parent.content) break;
      stack.pop();
    }
    let base = stack.at(-1)?.content ?? 0;
    let view = records[lineIndex]?.priorActive === base ? records[lineIndex].context.quoted : referenceLineView(raw, base), line = view.content;
    // A new quote starts a block even without a blank line. Indented code
    // cannot interrupt a paragraph in the same container, but can follow any
    // completed block (including headings and closed fences).
    if (view.quoteDepth > paragraphQuotes) paragraphOpen = false;
    if (line.trim() === '') {
      states.push({ code: false, fenced: false, listContent: base });
      paragraphOpen = false;
      previousBlank = true;
      continue;
    }
    let indent = indentationColumns(line);
    // Indented code is classified before block HTML so sample openers cannot
    // hide rendered links that follow the sample.
    if (indent >= base + 4 && !paragraphOpen) {
      states.push({ code: true, fenced: false, listContent: base });
      paragraphOpen = false;
      previousBlank = false;
      continue;
    }
    let boundaryBody = stripColumns(line, base) ?? line;
    let thematicBoundary = /^ {0,3}([*_-])(?:[ \t]*\1){2,}[ \t]*$/.test(boundaryBody);
    const atxBoundary = /^ {0,3}#{1,6}(?:[ \t]|$)/.test(boundaryBody);
    if ((atxBoundary || thematicBoundary) && indent < base) {
      while (stack.length && indent < stack.at(-1).content) stack.pop();
      base = stack.at(-1)?.content ?? 0;
      view = referenceLineView(raw.replace(/\r$/, ''), base);
      line = view.content;
      indent = indentationColumns(line);
      boundaryBody = stripColumns(line, base) ?? line;
      thematicBoundary = /^ {0,3}([*_-])(?:[ \t]*\1){2,}[ \t]*$/.test(boundaryBody);
    }
    let item = thematicBoundary ? null : records[lineIndex]?.priorActive === base ? records[lineIndex].context.marker : listItemIndent(line);
    let listed = false, itemPrefix = 0, projectedPrefix = 0, markerSteps = 0;
    while (item) {
      // Each projection copies the line. Cap work per line independently of
      // input depth and report a static failure instead of accepting the tail.
      if (markerSteps === 64) { containerLimitLine ||= lineIndex + 1; break; }
      markerSteps += 1;
      if (diagnostics) diagnostics.listMarkerSteps = (diagnostics.listMarkerSteps ?? 0) + 1;
      listed = true;
      // CommonMark permits 1–4 columns of list padding. With more padding,
      // only one space belongs to the marker; the rest can start code.
      const contentIndent = item.content, contentIndex = item.index;
      const marker = item.raw.replace(/[ \t]+$/, '');
      if (item.content - markdownColumns(marker) > 4) item = listItemIndent(`${marker} `);
      while (stack.length && item.marker < stack.at(-1).content) stack.pop();
      stack.push({ ...item, quoteDepth: view.quoteDepth });
      base = item.content;
      indent = contentIndent;
      // Preserve absolute columns while exposing the next same-line marker.
      // Keep source offsets separately because tabs need not occupy one column.
      itemPrefix += contentIndex - projectedPrefix;
      line = ' '.repeat(contentIndent) + line.slice(contentIndex);
      projectedPrefix = contentIndent;
      if (indent >= base + 4) break;
      item = listItemIndent(line);
    }
    if (item && markerSteps === 64) {
      states.push({ code: true, fenced: false, listContent: base });
      paragraphOpen = false;
      previousBlank = false;
      continue;
    }
    if (listed && !line.trim()) {
      states.push({ code: false, fenced: false, listContent: base });
      paragraphOpen = false;
      previousBlank = true;
      continue;
    }
    if (listed && indent >= base + 4) {
      states.push({ code: true, fenced: false, listContent: base });
      paragraphOpen = false;
      previousBlank = false;
      continue;
    }
    let htmlLine = stripColumns(line, base) ?? line, blockEnd = htmlBlockEnd(htmlLine, paragraphOpen);
    if (blockEnd && !listed && indent < base) { while (stack.length && indent < stack.at(-1).content) stack.pop(); base = stack.at(-1)?.content ?? 0; view = referenceLineView(raw.replace(/\r$/, ''), base); line = view.content; htmlLine = stripColumns(line, base) ?? line; blockEnd = htmlBlockEnd(htmlLine, paragraphOpen); }
    if (blockEnd) {
      const commentClose = blockEnd.comment ? htmlLine.indexOf('-->') : -1;
      states.push({ code: false, fenced: false, html: true, htmlAttributes: blockEnd.attributes, containerPrefix: view.contentIndex + itemPrefix, commentSuffix: commentClose < 0 ? null : htmlLine.slice(commentClose + 3), listContent: base });
      if (!blockEnd.end.test(htmlLine.slice(htmlLine.indexOf('<') + 1))) htmlEnd = { ...blockEnd, base, quoteDepth: view.quoteDepth };
      paragraphOpen = false;
      previousBlank = false;
      continue;
    }
    // A fence can interrupt a deeper list at an ancestor's content margin.
    // Find that margin without rescanning every ancestor on repeated lazy
    // continuation lines; list content columns increase down the stack.
    let low = 0, high = stack.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (stack[middle].content <= indent) low = middle + 1;
      else high = middle;
    }
    const fenceBase = stack[low - 1]?.content ?? 0;
    if (!listed && (previousBlank || fenceMarker(line, fenceBase))) {
      while (stack.length && indent < stack.at(-1).content) stack.pop();
      base = stack.at(-1)?.content ?? 0;
      view = referenceLineView(raw.replace(/\r$/, ''), base);
      line = view.content;
      indent = indentationColumns(line);
    }
    base = stack.at(-1)?.content ?? 0;
    const open = fenceMarker(line, base);
    const code = !open && indent >= base + 4 && !paragraphOpen;
    states.push({ code, fenced: Boolean(open), listContent: base });
    if (open) {
      const block = { line: lineIndex + 1, info: open.info, lines: [], closed: false };
      fences.push(block);
      fence = { ...open, quoteDepth: view.quoteDepth, block };
      openedAt = states.length;
    }
    const body = stripColumns(line, base) ?? line;
    const setext = paragraphOpen && /^ {0,3}(?:=+|-+)[ \t]*$/.test(body);
    const thematic = /^ {0,3}([*_-])(?:[ \t]*\1){2,}[ \t]*$/.test(body);
    paragraphOpen = !open && !code && !setext && !thematic && !/^ {0,3}#{1,6}(?:[ \t]|$)/.test(body);
    paragraphQuotes = paragraphOpen ? Math.max(paragraphQuotes, view.quoteDepth) : view.quoteDepth;
    previousBlank = false;
  }
  const masked = lines.map((line, index) => states[index].commentSuffix != null ? ' '.repeat(line.length - states[index].commentSuffix.length) + states[index].commentSuffix : states[index].html && states[index].containerPrefix ? line.slice(0, states[index].containerPrefix) + '\0'.repeat(line.length - states[index].containerPrefix) : states[index].code || states[index].fenced || states[index].html || states[index].metadata ? ' '.repeat(line.length) : line).join('\n');
  return { lines, records, states, fences, containerLimitLine, unclosedFence: fence ? openedAt : 0, masked, html: renderedHtmlTags(text, states) };
}

function classifyUrl(raw) {
  let url = raw.trim();
  if (url.startsWith('<') && url.endsWith('>')) url = url.slice(1, -1).trim();
  if (url === '') return { kind: 'broken', detail: 'empty link target' };
  let decoded;
  try {
    decoded = decodeURIComponent(url);
  } catch (error) {
    return { kind: 'broken', detail: `undecodable link target: ${error.message}` };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(decoded) || decoded.startsWith('//')) {
    return { kind: 'external' };
  }
  if (decoded.startsWith('/')) return { kind: 'site' };
  if (decoded.startsWith('#')) return { kind: 'anchor', anchor: decoded.slice(1) };
  const hash = decoded.indexOf('#');
  const query = decoded.indexOf('?');
  let cut = decoded.length;
  if (hash >= 0) cut = Math.min(cut, hash);
  if (query >= 0) cut = Math.min(cut, query);
  const filePart = decoded.slice(0, cut);
  if (filePart === '') return { kind: 'anchor', anchor: decoded.slice(hash + 1) };
  return { kind: 'file', file: filePart, anchor: hash >= 0 ? decoded.slice(hash + 1) : null };
}

function checkLinks(root, file, text, markdown, readMarkdown) {
  const violations = [];
  const analysis = markdown.anchorAnalysis ?? markdownAnalysis(markdown.masked ?? text);
  const slugs = markdown.slugs ?? analysis.slugs;
  const fromDir = join(root, dirname(file));
  const targets = analysis.links.map(({ target, index, line }) => ({ url: target, index, line }));

  for (const target of targets) {
    const line = target.line;
    const classified = classifyUrl(target.url);
    if (classified.kind === 'external' || classified.kind === 'site') continue;
    if (classified.kind === 'broken') {
      violations.push(violation('broken-relative-link', file, line, classified.detail));
      continue;
    }
    if (classified.kind === 'anchor') {
      if (!classified.anchor || !slugs.has(normalizeAnchor(classified.anchor))) {
        violations.push(
          violation(
            'broken-relative-link',
            file,
            line,
            `missing heading #${classified.anchor}`
          )
        );
      }
      continue;
    }
    const resolved = resolveRepoPath(root, fromDir, classified.file);
    if (!resolved.ok) {
      const code = resolved.code === 'missing-target' ? 'broken-relative-link' : resolved.code;
      violations.push(
        violation(code, file, line, `${classified.file} (${resolved.detail})`)
      );
      continue;
    }
    if (classified.anchor && classified.file.endsWith('.md')) { const targetFile = relative(root, resolve(fromDir, classified.file)).split('\\').join('/'), targetMarkdown = readMarkdown(targetFile);
      if (targetMarkdown == null) continue;
      const slug = normalizeAnchor(classified.anchor); if (!slug || !targetMarkdown.slugs.has(slug)) violations.push(violation('missing-doc-section', file, line, `${classified.file} is missing heading #${classified.anchor}`));
    }
  }
  return violations;
}

function filesUnder(root, rel = '', pattern = /\.md$/, violations = [], options = {}) {
  const files = [];
  let entries;
  try {
    entries = (options.readDirectory ?? readdirSync)(join(root, rel), { withFileTypes: true });
  } catch (error) {
    violations.push(violation('cannot-resolve', rel || '.', 1, `cannot list ${rel || '.'}: ${error.code || error.message}`));
    return files;
  }
  for (const entry of entries) {
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory() && !options.excludedPaths?.has(child))
      files.push(...filesUnder(root, child, pattern, violations, options));
    else if (entry.isFile() && pattern.test(entry.name))
      files.push(child);
  }
  return files;
}

function safeReader(root, violations, readFile = readFileSync) {
  const cache = new Map();
  return (file) => {
    if (cache.has(file)) return cache.get(file);
    const abs = resolve(root, file);
    let text = null;
    if (!insideRoot(root, abs)) {
      violations.push(violation('path-escapes-repo', file, 1, 'read target escapes repository'));
    } else {
      try { text = readFile(abs, 'utf8'); }
      catch (error) { violations.push(violation('missing-doc', file, 1, `cannot read ${file}: ${error.code || error.message}`)); }
    }
    cache.set(file, text);
    return text;
  };
}

export function markdownReader(readText, diagnostics) {
  const cache = new Map();
  return (file) => {
    if (!cache.has(file)) {
      const text = readText(file);
      const markdown = text == null ? null : parseMarkdown(text, diagnostics);
      if (markdown) {
        let analysis;
        Object.defineProperty(markdown, 'anchorAnalysis', { get: () => analysis ??= markdownAnalysis(markdown.masked, diagnostics, markdown.html, markdown.records, markdown.states) });
        Object.defineProperty(markdown, 'slugs', { get: () => markdown.anchorAnalysis.slugs });
        Object.defineProperty(markdown, 'sections', { get: () => markdown.anchorAnalysis.sections });
      }
      cache.set(file, markdown);
    }
    return cache.get(file);
  };
}

export function publicMarkdownFiles(root, violations = [], options = {}) {
  let rootEntries = [];
  try { rootEntries = (options.readDirectory ?? readdirSync)(root, { withFileTypes: true }); }
  catch (error) { violations.push(violation('cannot-resolve', '.', 1, `cannot list repository: ${error.code || error.message}`)); }
  const files = rootEntries.filter((entry) => entry.isFile() && entry.name.endsWith('.md')).map((entry) => entry.name);
  for (const directory of ['docs', 'plugins', '.agents/skills']) if (existsSync(join(root, directory))) {
    files.push(...filesUnder(root, directory, /\.md$/, violations, options));
  }
  return [...new Set(files)].sort();
}

export function checkRepositoryMarkdownLinks(root, options = {}) {
  const violations = [], readText = options.readText ?? safeReader(root, violations, options.readFile), readMarkdown = options.readMarkdown ?? markdownReader(readText, options.diagnostics);
  for (const file of publicMarkdownFiles(root, violations, options).filter((file) => !FRONT_DOOR_FILES.includes(file))) {
    const text = readText(file), markdown = readMarkdown(file);
    if (text == null || markdown == null) continue;
    if (markdown.containerLimitLine)
      violations.push(violation('markdown-container-limit', file, markdown.containerLimitLine, 'Markdown container limit exceeded'));
    if (markdown.unclosedFence)
      violations.push(violation('unclosed-fence', file, markdown.unclosedFence, 'a code fence is still open at end of file; links after it were not evaluated'));
    violations.push(...checkLinks(root, file, text, markdown, readMarkdown));
    if (CITED_PATH_FILES.has(file))
      violations.push(...checkExactRepoCitations(root, file, text, markdown));
  }
  violations.push(...checkSourceRunbookCitations(root, readMarkdown, violations, options.readFile));
  return { ok: violations.length === 0, violations };
}

export function checkOperationalDocContracts(root, options = {}) {
  const violations = [], readText = options.readText ?? safeReader(root, violations, options.readFile);
  violations.push(...scanOperationalDocContracts(root, readText));
  const localGuide = 'docs/user/self-hosting.md';
  const readMarkdown = options.readMarkdown ?? markdownReader(readText, options.diagnostics);
  const markdown = readMarkdown(localGuide);
  const failure = markdown == null
    ? violations.some(({ code, file }) => code === 'missing-doc' && file === localGuide)
      ? null
      : { line: 1, detail: 'local restore command contract: required guide is missing' }
    : checkLocalRestoreContract(markdown);
  if (failure) violations.push(violation('local-restore-command-contract', localGuide, failure.line, failure.detail));
  return { ok: violations.length === 0, violations };
}

// Preserve filename and abbreviation dots, but stop at actual sentence/paragraph ends.
function sentences(text) {
  const rendered = text.replace(/\r\n?/g, '\n').replace(/(?<!\n)\n(?![ \t]*\n)/g, ' ');
  const result = []; let start = 0, index = 0;
  const endAt = (end) => { result.push(rendered.slice(start, end)); start = end; };
  while (index < rendered.length) {
    if (rendered[index] === '\n') { endAt(index + 1); index += 1; continue; }
    if (rendered[index] === '?' || rendered[index] === '!') { endAt(index + 1); index += 1; continue; }
    if (!['.', '…', '．'].includes(rendered[index])) { index += 1; continue; }
    let runEnd = index + 1; while (rendered[index] === '.' && rendered[runEnd] === '.') runEnd += 1;
    const ellipsis = rendered[index] === '…' || runEnd - index > 1; if (!ellipsis && /[\p{L}\p{N}]/u.test(rendered[runEnd] ?? '')) { index = runEnd; continue; }
    const punctuation = rendered.slice(runEnd).match(/^[^\p{L}\p{N}\s]*/u)?.[0] ?? '', after = runEnd + punctuation.length, whitespace = rendered.slice(after).match(/^\s*/u)?.[0] ?? '', next = rendered[after + whitespace.length] ?? '', paragraphEnd = /\n[^\S\r\n]*\n/u.test(whitespace), abbreviation = /\b(?:e\.g|i\.e|etc|cf|vs)\.$/i.test(rendered.slice(start, runEnd));
    const continues = !paragraphEnd && /\p{Ll}/u.test(next) && (ellipsis || abbreviation);
    if (!continues) endAt(after);
    index = after + whitespace.length;
  }
  result.push(rendered.slice(start)); return result;
}

function scanOperationalDocContracts(root, readRaw) {
  const violations = [], normalize = (text) => text.replace(/^[ \t]*>[ \t]?/gm, '').replace(/\s+/g, ' '), contractFiles = ['docs/DEPLOYMENT.md', 'GETTING_STARTED.md', 'docs/README.md', 'AGENTS.md', 'DOCUMENTATION.md', 'docs/runbooks/query-indexes.md', 'docs/release-architecture/staged-promotion-pipeline.md', 'docs/runbooks/demo-refresh.md', 'scripts/seed-ai-space-jam.ts', 'docs/runbooks/ata-upgrade.md'];
  if (!contractFiles.some((file) => existsSync(join(root, file)))) return violations;
  const report = (code, file, detail) => violations.push(violation(code, file, 1, detail));
  const optional = new Set(['vercel.json', 'docs/runbooks/ata-upgrade.md', 'docs/runbooks/demo-refresh.md', 'scripts/seed-ai-space-jam.ts', 'scripts/bootstrap.ts', 'docs/runbooks/query-indexes.md', 'docs/release-architecture/staged-promotion-pipeline.md']);
  const readText = (file) => {
    if (optional.has(file) && !existsSync(join(root, file))) return null;
    const text = readRaw(file);
    return file.endsWith('.md') ? text?.replace(/<!--[\s\S]*?(?:-->|$)/g, (comment) => comment.replace(/[^\n]/g, ' ')) : text;
  };
  const prose = new Map();
  const readProse = (file) => {
    if (prose.has(file)) return prose.get(file);
    const text = readText(file);
    if (text == null || !file.endsWith('.md')) return text;
    const { lines, states } = parseMarkdown(text);
    prose.set(file, lines.map((line, i) => states[i].code || states[i].fenced ? '' : line).join('\n'));
    return prose.get(file);
  };
  const get = (file) => normalize(readProse(file) ?? '');
  const requireFacts = (file, facts, code) => {
    if (readProse(file) != null && facts.some((fact) => !sentences(get(file)).some((sentence) => [fact].flat().every((pattern) => pattern.test(sentence))))) {
      violations.push(violation(code, file, 1, 'required operational facts are incomplete'));
    }
  };
  requireFacts('docs/DEPLOYMENT.md', [/Vercel Preview.{0,100}(?:refuses to start.{0,60}signing|requires signing material)/i, /VERCEL_ENV=development.{0,100}NEXT_PUBLIC_APP_ENV=production/, /Production.{0,60}SECRETS_ENCRYPTION_KEY/], 'missing-deployment-runtime-contract');
  requireFacts('docs/DEPLOYMENT.md', [/prisma migrate deploy.{0,100}nonproduction.{0,100}production-migrate/i], 'missing-deployment-migration-boundary');
  requireFacts('GETTING_STARTED.md', [/scripts\/build\.mjs.{0,100}nonproduction Vercel builds/i, /(?:Install-map production databases.{0,60}not migrated|Vercel builds never migrate install-map production databases)/i, /production migration workflow/i, /missing migration file.{0,60}does not fail/i], 'missing-build-migration-refusal');
  const inaccurateMigrationPolicy = (sentence) => { const has = (...patterns) => patterns.every((pattern) => pattern.test(sentence)); return has(/scripts\/build\.mjs/i, /(?:production (?:schema )?apply|production applies migrations|the production build applies (?:pending )?migrations|deployed environments? apply)/i) || has(/scripts\/build\.mjs/i, /every deployed environment/i, /(?:migrate deploy|appl(?:y|ies)(?: pending)? migrations?)/i) || has(/npx prisma migrate deploy/i, /(?:during )?the build step|build command override/i) || /(?:protected )?production build[^\n]{0,160}fails?[^\n]{0,100}(?:database differs|missing (?:pending )?migration|schema\.prisma)/i.test(sentence) || /schema change without a committed migration file[^\n]{0,80}fails (?:the )?(?:protected production )?build/i.test(sentence); };
  const gettingStarted = readText('GETTING_STARTED.md') ?? '';
  if (sentences(gettingStarted).some(inaccurateMigrationPolicy)) report('inaccurate-build-migration-policy', 'GETTING_STARTED.md', 'protected production builds do not apply migrations and do not fail solely because a migration file is absent');
  const migrationPolicyFiles = ['docs/README.md', 'AGENTS.md', 'DOCUMENTATION.md', 'docs/runbooks/query-indexes.md', 'docs/release-architecture/staged-promotion-pipeline.md'];
  const migrationPolicy = [[/install-map/i, /canonical/i, /production databases/i, /never migrat|not migrated/i], [/nonproduction builds/i, /host is not protected|unprotected hosts/i], [/Missing pending migration/i, /does not fail|do not cause build failure/i], [/Non-additive drift/i, /destructive SQL/i, /fail/i], [/Preview/i, /Development/i, /protected host/i, /refuses/i], [/Production apply/i, /production-migrate/i]];
  for (const file of migrationPolicyFiles) {
    requireFacts(file, migrationPolicy, 'missing-build-migration-refusal');
    const source = readText(file), parts = source == null ? [] : sentences(source);
    if (parts.some(inaccurateMigrationPolicy)) report('inaccurate-build-migration-policy', file, 'production migration apply is workflow-only and protected builds do not fail solely for pending migration drift');
  }
  requireFacts('DOCUMENTATION.md', [/Event workspaces.{0,100}global admins.{0,60}demo visitors.{0,60}active event members/i], 'inaccurate-organizer-access');
  requireFacts('DOCUMENTATION.md', [/MondayAdapter.{0,100}Monday\.com GraphQL API/i, /Historical per-event configuration/i, /mondayBoardId.{0,40}mondayApiKey.{0,80}not current/i], 'inaccurate-monday-documentation');
  requireFacts('DOCUMENTATION.md', [/subdomain rewrite.{0,80}historical example.{0,80}not current/i], 'inaccurate-historical-documentation');
  {
    const text = readText('DOCUMENTATION.md');
    if (text != null) {
      const section = text.match(/^## 5\. Public Pages\n([\s\S]*?)(?=^## 6\.)/m)?.[1] ?? '';
      if (text.includes('Monday.com credentials (`mondayBoardId`, `mondayApiKey`) are stored per-event') || /Configured in `next\.config\.ts`:\s*```javascript\s*async rewrites\(\)/.test(text)) report('inaccurate-historical-documentation', 'DOCUMENTATION.md', 'historical design is presented as current behavior');
      const retiredRoutes = ['/api/comms/schedule', '/api/reports/daily', '/api/comms/ticklers'], negation = /(?:\b(?:not|never|no|cannot|neither|nor|without)\b|n['’]t\b)/i, contrast = /\b(?:but|yet|still|however)\b/gi, hasDisclaimer = (sentence) => [...sentence.matchAll(/\b(?:removed|retired|unavailable|historical)\b/gi)].some((match) => { const before = sentence[match.index - 1] ?? '', after = sentence.slice(match.index + match[0].length); if (before === '-' || after[0] === '-' || /^\.[\p{L}\p{N}]/u.test(after)) return false; const clause = sentence.slice(Math.max(0, sentence.slice(0, match.index).search(/[^,;—–]*$/)), match.index); let reset = 0; for (const marker of clause.matchAll(contrast)) reset = marker.index + marker[0].length; return !negation.test(clause.slice(reset)) && !/^\s*:\s*(?:not|never|no)\b/i.test(after); });
      if (sentences(text).some((sentence) => retiredRoutes.some((route) => sentence.includes(route)) && (!hasDisclaimer(sentence) || /\b(?:use|configure|hit|schedule)\b/i.test(retiredRoutes.reduce((value, route) => value.replaceAll(route, ''), sentence))))) report('inaccurate-current-route', 'DOCUMENTATION.md', 'removed cron-style route is presented as current');
      for (const match of section.matchAll(/^\|[^|]+\|\s*`(\/[^`]+)`\s*\|/gm))
        if (!existsSync(join(root, 'src/app/(public)', match[1], 'page.tsx')))
          violations.push(violation('inaccurate-public-route', 'DOCUMENTATION.md', lineAt(text, text.indexOf(match[0])), `${match[1]} has no matching public page`));
    }
  }
  for (const file of ['docs/DEPLOYMENT.md', 'docs/runbooks/demo-refresh.md', 'scripts/seed-ai-space-jam.ts']) {
    requireFacts(file, [[/neon\.production\.endpointFingerprint/, /config\/install-database-map\.json/]], 'inconsistent-demo-marker-source');
    const text = get(file);
    if (text?.includes('operator-supplied private install map')) report('inconsistent-demo-marker-source', file, 'unsupported install-map source wording');
  }
  const ataFile = 'docs/runbooks/ata-upgrade.md';
  {
    const text = readText(ataFile);
    if (text != null) {
      const start = text.search(/^## 3\./m), tail = start < 0 ? '' : text.slice(start), end = tail.slice(1).search(/^## /m);
      const section = end < 0 ? tail : tail.slice(0, end + 1), required = [/set -eu/, /git worktree add <worktree-path> <git-branch>/, /cd <worktree-path>/, /test "\$\(git rev-parse HEAD\)" = "\$\(git rev-parse <target-sha>\)"/, /expected_host="\$\(node scripts\/resolve-deployment-database-url\.mjs --project <vercel-project> --branch <git-branch> --target preview --host-only\)"/, /test -n "\$expected_host"/, /vercel link --yes --project <vercel-project> --scope <team-scope>/, /deployment_url="\$\(vercel deploy --yes --scope <team-scope>\)"/, /actual_host="\$\(node scripts\/resolve-deployment-database-url\.mjs "\$deployment_url" --host-only\)"/, /test -n "\$actual_host"/, /test "\$actual_host" = "\$expected_host"/];
      if (required.some((pattern) => !pattern.test(section)) || /--target production|--allow-protected/.test(section)) report('incomplete-ata-fallback-procedure', ataFile, 'section 3 lacks the branch-attached Preview verification flow or requests Production credentials');
      if (/vercel deploy[^\n]*(?:\s-p(?:[\s=]|$)|--public(?:[\s=]|$)|--project(?:[\s=]|$))/im.test(text)) report('unsafe-vercel-deploy-argv', ataFile, 'deploy argv must omit project and public flags');
      if (/deploy\s+`-p`\s+means\s+`--public`|`vercel deploy`\s+(?:does not accept|lacks)\s+`--project`|deploy\s+lacks\s+`--project`/i.test(section)) report('inaccurate-vercel-cli-claim', ataFile, 'unversioned CLI semantics are not a stable safety contract');
    }
  }
  const docs = readProse('DOCUMENTATION.md'), vercelText = readText('vercel.json');
  if (docs != null && vercelText != null) {
    try {
      const config = JSON.parse(vercelText), cronPaths = Array.isArray(config.crons) ? config.crons.map((cron) => cron?.path).filter((path) => typeof path === 'string') : [], operatorFiles = ['GETTING_STARTED.md', 'docs/README.md', 'DOCUMENTATION.md'], absenceClaim = /(?:vercel\.json.{0,100}(?:no|without)\s+`?crons`?(?:\s+key)?|vercel\.json.{0,100}(?:has|contains)\s+only.{0,50}buildCommand|scheduled work.{0,80}(?:runs|uses).{0,40}not Vercel cron|Inngest owns scheduled job invocation|Scheduled work\s*(?:--|—).{0,40}Inngest invokes registered functions through the Inngest route|Configure Inngest for scheduled and background work)/i;
      for (const route of cronPaths) {
        const routeFile = `src/app${route}/route.ts`, source = readText(routeFile);
        if (!source?.includes('verifyCronSecret') || !source.includes('process.env.CRON_SECRET')) report('inaccurate-vercel-cron-documentation', routeFile, `${route} must be authenticated with CRON_SECRET`);
        for (const file of operatorFiles) {
          const text = readProse(file);
          if (text != null && !text.includes(`\`${route}\``)) report('inaccurate-vercel-cron-documentation', file, `${route} must be documented as a live Vercel cron route`);
        }
      }
      if (cronPaths.length > 0) {
        for (const file of operatorFiles) {
          const text = get(file);
          if (text != null && absenceClaim.test(text)) report('inaccurate-vercel-cron-documentation', file, 'vercel.json configures live cron routes; Vercel cron cannot be described as absent or owned only by Inngest');
        }
        const sections = ['Authentication Flow', 'Vercel Deployment Steps', 'Security Model Summary'].map((heading) => docs.match(new RegExp(`^### ${heading}\\n([\\s\\S]*?)(?=^### |^---$)`, 'm'))?.[1] ?? '');
        if (sections.some((section) => !cronPaths.every((route) => section.includes(`\`${route}\``)) || !section.includes('CRON_SECRET') || !/Inngest.{0,80}(?:remaining|other)/is.test(section))) report('inaccurate-vercel-cron-documentation', 'DOCUMENTATION.md', 'authentication, deployment, and security sections must distinguish CRON_SECRET-authenticated Vercel jobs from remaining Inngest work');
      }
      if (!docs.includes('Inngest') || !['/api/comms/schedule', '/api/reports/daily', '/api/comms/ticklers'].every((route) => docs.includes(route))) report('inaccurate-vercel-cron-documentation', 'DOCUMENTATION.md', 'removed routes and Inngest ownership must remain documented');
    }
    catch (error) {
      report('inaccurate-vercel-cron-documentation', 'vercel.json', `cannot parse cron configuration: ${error.message}`);
    }
  }
  const ataText = get('docs/runbooks/ata-upgrade.md'), bootstrapText = readText('scripts/bootstrap.ts');
  requireFacts(ataFile, [[/operator-reviewed/i, /install-specific bootstrap/i], /private operator inventory/i, /do not run demo seed commands/i, /IMAGE_REMOTE_HOSTS/], 'incomplete-ata-promotion-prerequisites');
  if (ataText.includes('npm run seed:org -- --apply') || (bootstrapText != null && !bootstrapText.includes("key: 'IMAGE_REMOTE_HOSTS'"))) report('incomplete-ata-promotion-prerequisites', ataFile, 'promotion must use operator-controlled tenant bootstrap, reject demo seeding, and pin IMAGE_REMOTE_HOSTS');
  if (!readText('AGENTS.md')?.includes('npm run docs:check')) report('missing-docs-gate', 'AGENTS.md', 'required docs check is not documented');
  return violations;
}

function checkExactRepoCitations(root, file, text, markdown) {
  const violations = [], topLevel = topLevelNames(root);
  if (topLevel.error) return violations;
  for (const span of inlineCodeSpans(markdown)) {
    const path = span.content.trim().replace(/:\d+(?::\d+)?$/, '').replace(/\/$/, ''), resolved = resolveRepoPath(root, root, path);
    if (path.includes('/') && topLevel.has(path.split('/')[0]) && !/[<>{}*?…]/.test(path) && !resolved.ok)
      violations.push(violation('missing-repo-path', file, lineAt(text, span.index), `${path} (${resolved.detail})`));
  }
  return violations;
}

function checkSourceRunbookCitations(root, readMarkdown, sharedViolations, readFile = readFileSync) {
  const violations = [], readSource = safeReader(root, sharedViolations, readFile);
  const files = ['src', 'scripts'].flatMap((dir) => existsSync(join(root, dir)) ? filesUnder(root, dir, /^(?!.*\.test\.).*\.(?:ts|tsx|mjs|js)$/, sharedViolations) : []);
  for (const file of files.filter((file) => !file.startsWith('src/generated/'))) {
    const source = readSource(file);
    if (!source || (!source.includes('runbook') && !source.includes('§'))) continue;
    for (const [index, line] of source.split('\n').entries()) {
      const citations = [...line.matchAll(/\brunbook\s*:\s*["'](docs\/[^"'#]+\.md)(?:#([^"']+))?["']/g)].map((match) => ({ path: match[1], anchor: match[2] }));
      citations.push(...[...line.matchAll(/((?:docs\/(?:[\w.-]+\/)*)?[\w-]+\.md)\s+§(\d+)/g)].map((match) => ({ path: match[1], section: match[2] })));
      for (const citation of citations) {
        const candidates = citation.path.startsWith('docs/') ? [citation.path] : [`docs/runbooks/${citation.path}`, `docs/${citation.path}`, citation.path];
        const path = candidates.find((candidate) => resolveRepoPath(root, root, candidate).ok) ?? candidates[0];
        if (!resolveRepoPath(root, root, path).ok) {
          violations.push(violation('missing-repo-path', file, index + 1, path));
          continue;
        }
        const target = readMarkdown(path);
        if (target == null) continue;
        if (citation.section) {
          if (!target.sections.has(citation.section)) {
            violations.push(violation('missing-doc-section', file, index + 1, `${path} is missing heading §${citation.section}`));
          }
        } else if (citation.anchor) {
          try {
            if (!target.slugs.has(normalizeAnchor(decodeURIComponent(citation.anchor)))) violations.push(violation('missing-doc-section', file, index + 1, `${path} is missing heading #${citation.anchor}`));
          } catch (error) { violations.push(violation('missing-doc-section', file, index + 1, `invalid heading #${citation.anchor}: ${error.message}`)); }
        }
      }
    }
  }
  return violations;
}

/**
 * A backticked token is a repository path only when it names a location.
 * Returns null when the token is not a path.
 */
export function repoPathFromToken(token, topLevel) {
  const raw = token.trim();
  if (
    raw === '' ||
    /\s/.test(raw) ||
    raw.includes('=') ||
    raw.includes('://') ||
    raw.includes('$') ||
    raw.includes('|')
  ) {
    return null;
  }
  let body = raw.replace(/:\d+(?::\d+)?$/, '');
  if (body.endsWith('/')) body = body.slice(0, -1);
  if (body === '') return null;
  if (body.startsWith('@/')) return { kind: 'alias', spec: body };
  if (body.startsWith('./') || body.startsWith('../')) return { kind: 'path', path: body };
  if (body.includes('/')) {
    const first = body.split('/')[0];
    if (topLevel.has(first)) return { kind: 'path', path: body };
    // `tools/list` has no extension and is not a file. A token that names
    // an extension under a directory that is not in the repo is a missing
    // path, not a symbol (`scritps/foo.ts`).
    const base = body.split('/').pop();
    const extension = base.includes('.') ? base.split('.').pop() : '';
    const known = new Set([
      'ts', 'tsx', 'mjs', 'js', 'jsx', 'cjs', 'json', 'md', 'yml', 'yaml',
      'prisma', 'sh', 'css', 'txt', 'svg', 'jpg', 'png', 'webp',
    ]);
    if (known.has(extension)) return { kind: 'path', path: body };
    return null;
  }
  if (body.startsWith('.')) {
    // Local-only env files are created by the operator and are not in git.
    // Any other dotfile token is a repo path and must exist (.env.example,
    // .github, .githooks). A typo of those names fails.
    const localOnly = new Set([
      '.env',
      '.env.local',
      '.env.development',
      '.env.production',
      '.env.test',
    ]);
    if (localOnly.has(body)) return null;
    return { kind: 'path', path: body };
  }
  if (/\.(?:md|json)$/i.test(body)) return { kind: 'path', path: body };
  if (/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+\.(?:ts|tsx|mjs|js|yml|yaml)$/.test(body)) {
    return { kind: 'path', path: body };
  }
  if (topLevel.has(body)) return { kind: 'path', path: body };
  return null;
}

function inlineCodeSpans(markdown) {
  const spans = [];
  const { lines, states } = markdown;
  let offset = 0;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    const newline = lineIndex === lines.length - 1 ? 0 : 1;
    if (states[lineIndex].fenced || states[lineIndex].code) {
      offset += line.length + newline;
      continue;
    }
    let index = 0;
    while (index < line.length) {
      if (line[index] !== '`') {
        index += 1;
        continue;
      }
      let ticks = 0;
      while (line[index + ticks] === '`') ticks += 1;
      const marker = '`'.repeat(ticks);
      const close = line.indexOf(marker, index + ticks);
      if (close === -1) break;
      spans.push({
        content: line.slice(index + ticks, close),
        index: offset + index,
      });
      index = close + ticks;
    }
    offset += line.length + newline;
  }
  return spans;
}

function aliasCandidates(spec) {
  const rest = spec.slice(2);
  const candidates = [`src/${rest}`];
  for (const ext of ALIAS_EXTENSIONS) candidates.push(`src/${rest}${ext}`);
  for (const ext of ALIAS_EXTENSIONS) candidates.push(`src/${rest}/index${ext}`);
  return candidates;
}

function globInside(root, pattern) {
  if (pattern.includes('..')) {
    return { ok: false, code: 'path-escapes-repo', detail: pattern };
  }
  let matches;
  try {
    const result = globSync(pattern, { cwd: root });
    if (result == null) {
      return { ok: false, code: 'cannot-resolve', detail: `glob returned nothing for ${pattern}` };
    }
    matches = Array.from(result);
  } catch (error) {
    return {
      ok: false,
      code: 'cannot-resolve',
      detail: `glob failed for ${pattern}: ${error.message}`,
    };
  }
  const inside = matches.filter((match) => {
    const abs = resolve(root, match);
    return insideRoot(root, abs) && existsExact(root, match.split('\\').join('/'));
  });
  if (inside.length === 0) {
    return { ok: false, code: 'missing-target', detail: pattern };
  }
  return { ok: true };
}

function checkRepoPaths(root, file, text, markdown, topLevel) {
  const violations = [];
  if (topLevel.error) {
    violations.push(
      violation(
        'cannot-resolve',
        file,
        1,
        `cannot list ${root}: ${topLevel.error.code || topLevel.error.message}`
      )
    );
    return violations;
  }
  const fromDir = join(root, dirname(file));
  for (const span of inlineCodeSpans(markdown)) {
    const classified = repoPathFromToken(span.content, topLevel);
    if (!classified) continue;
    const line = lineAt(text, span.index);
    if (classified.kind === 'alias') {
      const candidates = aliasCandidates(classified.spec);
      const found = candidates.some((candidate) => {
        if (candidate.includes('*') || candidate.includes('?')) return false;
        return existsExact(root, candidate);
      });
      if (!found) {
        violations.push(
          violation(
            'missing-repo-path',
            file,
            line,
            `${classified.spec} did not resolve under src/`
          )
        );
      }
      continue;
    }
    const path = classified.path;
    if (path.includes('*') || path.includes('?')) {
      const globbed = globInside(root, path.replace(/^\.\//, ''));
      if (!globbed.ok) {
        const code = globbed.code === 'missing-target' ? 'missing-repo-path' : globbed.code;
        violations.push(violation(code, file, line, globbed.detail));
      }
      continue;
    }
    const resolved = resolveRepoPath(root, path.startsWith('.') ? fromDir : root, path);
    if (!resolved.ok) {
      const code = resolved.code === 'missing-target' ? 'missing-repo-path' : resolved.code;
      violations.push(violation(code, file, line, `${path} (${resolved.detail})`));
    }
  }
  return violations;
}

function checkNpmRun(file, text, scripts) {
  const violations = [];
  const re = /npm[ \t]+run\b/g;
  let match;
  while ((match = re.exec(text))) {
    const line = lineAt(text, match.index);
    const rest = text.slice(match.index + match[0].length);
    const sameLine = rest.split('\n')[0];
    const trimmed = sameLine.trim();
    if (trimmed === '' || trimmed.startsWith('\\')) {
      violations.push(
        violation('malformed-npm-run', file, line, 'npm run has no script key on the same line')
      );
      continue;
    }
    const keyMatch = /^(?:"([^"]+)"|'([^']+)'|([^\s;&|`'",.)]+))/.exec(trimmed);
    if (!keyMatch) {
      violations.push(
        violation('malformed-npm-run', file, line, 'npm run key could not be read')
      );
      continue;
    }
    const key = keyMatch[1] || keyMatch[2] || keyMatch[3];
    if (scripts == null) continue;
    if (!Object.prototype.hasOwnProperty.call(scripts, key)) {
      violations.push(
        violation('unknown-npm-script', file, line, `npm run ${key} is not in package.json scripts`)
      );
    }
  }
  return violations;
}

function stripCommandTail(token) {
  return token.replace(/[),;:]+$/g, '');
}

function checkNodeScripts(root, file, text) {
  const violations = [];
  const re = /\bnode[ \t]+(?:--test[ \t]+)?scripts\/([^\s"'`]+)/g;
  let match;
  while ((match = re.exec(text))) {
    const token = stripCommandTail(match[1]);
    const line = lineAt(text, match.index);
    const rel = `scripts/${token}`;
    if (rel.includes('..')) {
      violations.push(violation('path-escapes-repo', file, line, rel));
      continue;
    }
    if (token.includes('*') || token.includes('?')) {
      const globbed = globInside(root, rel);
      if (!globbed.ok) {
        const code = globbed.code === 'missing-target' ? 'missing-script-file' : globbed.code;
        violations.push(violation(code, file, line, globbed.detail));
      }
      continue;
    }
    if (!existsExact(root, rel)) {
      violations.push(
        violation('missing-script-file', file, line, `${rel} does not exist`)
      );
    }
  }
  const copies = /\bcp[ \t]+\.env\.example[ \t]+\.env\b/g;
  if (copies.test(text) && !existsExact(root, '.env.example')) {
    violations.push(
      violation('missing-quickstart-source', file, 1, '.env.example does not exist')
    );
  }
  return violations;
}

export function checkFrontDoorDocs(root, options = {}) {
  const violations = [];
  const readText = options.readText ?? safeReader(root, violations, options.readFile);
  const readMarkdown = options.readMarkdown ?? markdownReader(readText);
  const docs = new Map(FRONT_DOOR_FILES.map((file) => [file, readText(file)]).filter(([, text]) => text != null));

  const scripts = loadScripts(root, violations);
  const readme = docs.get('README.md');
  if (readme != null) {
    const lines = lineCount(readme);
    if (lines > README_LINE_LIMIT) {
      violations.push(
        violation(
          'readme-too-long',
          'README.md',
          lines,
          `README.md is ${lines} lines; limit is ${README_LINE_LIMIT}`
        )
      );
    }
    if (countQuickstartCommands(readme) === 0) {
      violations.push(
        violation(
          'no-quickstart-command',
          'README.md',
          1,
          'README.md has no quickstart command (npm ci, npm run <key>, cp .env.example .env, npx prisma generate, npx prisma migrate deploy, node scripts/<file>)'
        )
      );
    }
  }

  const listed = topLevelNames(root);
  for (const [name, text] of docs) {
    const markdown = readMarkdown(name);
    if (markdown.containerLimitLine)
      violations.push(violation('markdown-container-limit', name, markdown.containerLimitLine, 'Markdown container limit exceeded'));
    if (markdown.unclosedFence !== 0) {
      violations.push(
        violation(
          'unclosed-fence',
          name,
          markdown.unclosedFence,
          'a code fence is still open at end of file; links and paths after it were not evaluated'
        )
      );
    }
    violations.push(...checkNpmRun(name, text, scripts));
    violations.push(...checkNodeScripts(root, name, text));
    violations.push(...checkLinks(root, name, text, markdown, readMarkdown));
    violations.push(...checkRepoPaths(root, name, text, markdown, listed));
  }

  return { ok: violations.length === 0, violations };
}

function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(entry).href;
}

export function checkDocumentation(root, options = {}) {
  const violations = [];
  const readText = safeReader(root, violations, options.readFile);
  const shared = { ...options, readText, readMarkdown: markdownReader(readText) };
  for (const check of [checkFrontDoorDocs, checkRepositoryMarkdownLinks, checkOperationalDocContracts]) {
    violations.push(...check(root, shared).violations);
  }
  return { ok: violations.length === 0, violations };
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const result = checkDocumentation(root);
  if (result.ok) {
    console.log('[front-door] OK');
    return;
  }
  console.error(`[front-door] ${result.violations.length} violation(s):`);
  for (const item of result.violations) {
    console.error(`  ${item.file}:${item.line}  [${item.code}]  ${item.detail}`);
  }
  process.exit(1);
}

if (isDirectRun()) main();
