/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
const blank = (text) => text.replace(/[^\r\n]/g, " ");
const width = (indent = "") => [...indent].reduce((n, char) => char === "\t" ? n + 4 - n % 4 : n + 1, 0);
const containers = (line) => {
  let body = line, prefix = "", listed = false;
  while (true) {
    const quote = body.match(/^ {0,3}>[ \t]?/), list = body.match(/^ {0,3}(?:[-+*]|\d+[.)])[ \t]+/);
    if (quote) { prefix += quote[0]; body = body.slice(quote[0].length); continue; }
    if (list) { prefix += list[0]; body = body.slice(list[0].length); listed = true; continue; }
    break;
  } return { body, prefix, listed }; };
const quoteContainer = (line) => { let body = line, prefix = "", match; while ((match = body.match(/^ {0,3}>[ \t]?/))) { prefix += match[0]; body = body.slice(match[0].length); } return { body, prefix }; };
const listContext = (line, active) => { const quoted = quoteContainer(line), indent = width(quoted.body.match(/^[ \t]*/)?.[0]), match = quoted.body.match(/^([ \t]*)(?:[-+*]|\d+[.)])([ \t]+)/), marker = match && (indent <= 3 || active !== undefined && indent >= active && indent <= active + 3) ? match : undefined; if (marker) active = width(marker[0]); else if (quoted.body.trim() && active !== undefined && indent < active) active = undefined; return { active, indent, marker, quoted }; };
const htmlBlock = (body) => {
  if (!/^ {0,3}</.test(body)) return null;
  const text = body.trimStart();
  if (/^<(script|pre|style|textarea)(?:[ \t>]|$)/i.test(text)) return new RegExp(`</${RegExp.$1}>`, "i");
  if (text.startsWith("<?")) return /\?>/;
  if (/^<![A-Z]/.test(text)) return />/;
  return text.startsWith("<![CDATA[") ? /\]\]>/ : null; };
const tableDelimiter = (line) => /^(?=[^\r\n]*\|) {0,3}\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$/.test(line);
const inlineBoundary = (markdown, start) => {
  const boundary = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|`{3,}|~{3,}|>|(?:[-+*]|\d+[.)])[ \t]+|(?:=+|(?:-[ \t]*)+|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})[ \t]*$|<(?:!--|\?|![A-Z]|!\[CDATA\[|\/?(?:script|pre|style|textarea)(?:[ \t>]|$)))/i;
  const rawBoundary = /^ {0,3}(?:>|[-+*][ \t]+|1[.)][ \t]+)/;
  for (let newline = markdown.indexOf("\n", start); newline !== -1; newline = markdown.indexOf("\n", newline + 1)) {
    const end = markdown.indexOf("\n", newline + 1), line = markdown.slice(newline + 1, end < 0 ? markdown.length : end).replace(/\r$/, "");
    const nextEnd = end < 0 ? -1 : markdown.indexOf("\n", end + 1), next = end < 0 ? "" : markdown.slice(end + 1, nextEnd < 0 ? markdown.length : nextEnd).replace(/\r$/, "");
    if (!line.trim() || rawBoundary.test(line) || boundary.test(containers(line).body) || line.includes("|") && tableDelimiter(containers(next).body)) return newline;
  } return markdown.length; };
const codeEnd = (markdown, start) => {
  let open = start; while (markdown[open] === "`") open += 1;
  const length = open - start, boundary = inlineBoundary(markdown, open);
  for (let cursor = open; cursor < boundary;) {
    const begin = markdown.indexOf("`", cursor); if (begin < 0 || begin >= boundary) return undefined;
    let end = begin; while (markdown[end] === "`") end += 1;
    if (end - begin === length) return end; cursor = end;
  } };
const maskInline = (markdown, maskCode = true) => {
  let output = "", cursor = 0;
  while (cursor < markdown.length) {
    if (markdown[cursor] === "`") {
      const end = codeEnd(markdown, cursor);
      if (end !== undefined) { output += maskCode ? markdown.slice(cursor, end).replace(/[\[\]()#<!]/g, " ") : markdown.slice(cursor, end); cursor = end; continue; }
    }
    if (markdown.startsWith("<!--", cursor) && markdown[cursor - 1] !== "\\") {
      const end = markdown.indexOf("-->", cursor + 4), boundary = inlineBoundary(markdown, cursor);
      if (end >= 0 && end < boundary) { output += blank(markdown.slice(cursor, end + 3)); cursor = end + 3; continue; }
    }
    output += markdown[cursor]; cursor += 1;
  } return output; };
export function renderedMarkdown(markdown, mask = true) {
  const lines = markdown.match(/[^\n]*(?:\n|$)/g).filter(Boolean);
  let output = "", fence, htmlEnd, comment = false, frontMatter = false, paragraph = false, previousBlank = true, listIndent;
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index], content = raw.endsWith("\n") ? raw.slice(0, -1).replace(/\r$/, "") : raw.replace(/\r$/, ""), ending = raw.slice(content.length), nested = containers(content), body = nested.body, context = listContext(content, listIndent);
    if (index === 0 && body === "---" && lines.slice(1).some((line) => line.replace(/[\r\n]+$/, "") === "---")) { frontMatter = true; output += blank(raw); continue; }
    if (frontMatter) { output += blank(raw); if (body === "---" && index > 0) frontMatter = false; continue; }
    if (fence) {
      const close = body.match(/^[ \t]*(`+|~+)[ \t]*$/); output += blank(raw);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = undefined;
      continue;
    }
    if (htmlEnd || comment) {
      output += blank(raw); if ((htmlEnd ?? /-->/).test(body)) { htmlEnd = undefined; comment = false; paragraph = false; }
      continue;
    }
    const indent = context.indent, list = context.marker; listIndent = context.active;
    const relativeIndent = listIndent === undefined ? indent : Math.max(0, indent - listIndent), opening = body.match(/^[ \t]*(`{3,}|~{3,})(.*)$/);
    if (opening && relativeIndent <= 3 && (opening[1][0] === "~" || !opening[2].includes("`"))) { fence = opening[1]; output += blank(raw); paragraph = false; previousBlank = false; continue; }
    const empty = !body.trim(), listContinuation = listIndent !== undefined && indent >= listIndent && indent < listIndent + 4;
    if (!empty && indent >= 4 && !listContinuation && (!paragraph || previousBlank || indent >= (listIndent ?? Infinity) + 4)) { output += blank(raw); paragraph = false; previousBlank = false; continue; }
    if (empty) { output += raw; paragraph = false; previousBlank = true; continue; }
    if (/^ {0,3}<!--/.test(body)) {
      output += /-->/.test(body) ? nested.prefix + body + ending : blank(raw); comment = !/-->/.test(body);
      paragraph = false; previousBlank = false; continue;
    }
    const blockEnd = htmlBlock(body);
    if (blockEnd) { output += blank(raw); paragraph = false; previousBlank = false; if (!blockEnd.test(body.slice(body.indexOf("<") + 1))) htmlEnd = blockEnd; continue; }
    output += nested.prefix + body + ending;
    const structural = /^ {0,3}(?:#{1,6}(?:[ \t]+|$)|(?:=+|(?:-[ \t]*)+|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})[ \t]*$)/.test(body);
    paragraph = !structural; previousBlank = false;
  } return maskInline(output, mask); }
const headingLabel = (text) => text.replace(/[ \t]+#+[ \t]*$/, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/!?\[([^\]]*)\]\[[^\]]*\]/g, "$1");
export function githubSlug(raw) {
  const protectedCode = headingLabel(raw).replace(/(`+)([\s\S]*?)\1/g, (_, ticks, code) => code.replace(/_/g, "\uE000"));
  const emphasis = protectedCode.replace(/(^|[^\p{L}\p{N}])__([^\s][\s\S]*?[^\s]|\S)__(?=$|[^\p{L}\p{N}])/gu, "$1$2")
    .replace(/(^|[^\p{L}\p{N}])_([^\s][\s\S]*?[^\s]|\S)_(?=$|[^\p{L}\p{N}])/gu, "$1$2");
  return emphasis.trim().toLowerCase().replace(/[`*~]/g, "").replace(/[^\p{L}\p{N}_\uE000 \t-]/gu, "").replace(/\uE000/g, "_").replace(/[ \t]/g, "-"); }
export function headingSlugs(markdown) {
  const lines = renderedMarkdown(markdown, false).split(/\r?\n/), headings = [], seen = new Map(), slugs = new Set();
  let candidate, listIndent;
  for (const raw of lines) {
    const nested = containers(raw), context = listContext(raw, listIndent), indent = context.indent, list = context.marker; listIndent = context.active;
    const relative = listIndent !== undefined && indent >= listIndent ? nested.body.slice(listIndent) : nested.body, body = nested.listed ? nested.body : relative;
    const atx = body.match(/^ {0,3}#{1,6}[ \t]+(.+)$/);
    if (atx) { headings.push(headingLabel(atx[1])); candidate = undefined; continue; }
    if (/^ {0,3}(?:=+|-+)[ \t]*$/.test(body)) { if (candidate) headings.push(candidate); candidate = undefined; continue; }
    const structural = !body.trim() || nested.listed || list || /^ {0,3}(?:#{1,6}(?:[ \t]|$)|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})[ \t]*$/.test(body);
    candidate = structural ? undefined : headingLabel(body.replace(/^ {0,3}/, ""));
  }
  for (const heading of headings) {
    const base = githubSlug(heading); let count = seen.get(base) ?? 0, slug = count ? `${base}-${count}` : base;
    while (slugs.has(slug)) { count += 1; slug = `${base}-${count}`; }
    seen.set(base, count + 1); slugs.add(slug);
  } return slugs; }
export function markdownLinkTargets(markdown) {
  const visible = renderedMarkdown(markdown), targets = [];
  const add = (match, target) => targets.push({ target: target.replace(/^<|>$/g, ""), index: match.index, line: visible.slice(0, match.index).split("\n").length });
  for (const match of visible.matchAll(/!?\[[^\]]*\]\((<[^>]*>|[^)\s]*)(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\)/g)) add(match, match[1]);
  let offset = 0, listIndent; for (const raw of visible.match(/[^\n]*(?:\n|$)/g).filter(Boolean)) { const content = raw.replace(/[\r\n]+$/, ""), context = listContext(content, listIndent), definition = context.quoted.body.match(/^([ \t]*)\[[^\]]+\]:[ \t]*(<[^>]*>|\S+)/), indent = definition && width(definition[1]); listIndent = context.active; if (definition && (indent <= 3 || listIndent !== undefined && indent >= listIndent && indent <= listIndent + 3)) add({ index: offset + context.quoted.prefix.length + definition.index }, definition[2]); offset += raw.length; }
  for (const match of visible.matchAll(/<([^>\s]+)>/g)) if (/^(?:\.\.?\/|#)|\//.test(match[1])) add(match, match[1]);
  for (const match of visible.matchAll(/\b(?:href|src)\s*=\s*(?:"([^"]+)"|'([^']+)')/g)) add(match, match[1] ?? match[2]);
  return targets; }
export function sameFileAnchorErrors(markdown) {
  const anchors = headingSlugs(markdown), errors = [];
  for (const link of markdownLinkTargets(markdown)) if (link.target.startsWith("#")) {
    let anchor; try { anchor = decodeURIComponent(link.target.slice(1)); } catch { anchor = link.target.slice(1); }
    if (!anchors.has(anchor)) errors.push({ ...link, anchor });
  } return errors; }
