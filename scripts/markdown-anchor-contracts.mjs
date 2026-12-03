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
const quoteContainer = (line, active) => { let body = line, prefix = "", match; while ((match = body.match(/^([ \t]*)>[ \t]?/))) { const indent = width(match[1]); if (indent > 3 && (active === undefined || indent < active || indent > active + 3)) break; prefix += match[0].slice(match[1].length); body = match[1] + body.slice(match[0].length); } return { body, prefix }; };
const listContext = (line, active, previousBlank = false) => { const quoted = quoteContainer(line, active), indent = width(quoted.body.match(/^[ \t]*/)?.[0]), match = quoted.body.match(/^([ \t]*)(?:[-+*]|\d+[.)])([ \t]+)/), marker = match && (indent <= 3 || active !== undefined && indent >= active && indent <= active + 3) ? match : undefined, structural = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|`{3,}|~{3,}|(?:[*_-][ \t]*){3,}[ \t]*$)/.test(quoted.body); if (marker) active = width(marker[0]); else if (quoted.body.trim() && active !== undefined && indent < active && (previousBlank || structural)) active = undefined; return { active, indent, marker, quoted }; };
const htmlBlock = (body) => {
  if (!/^ {0,3}</.test(body)) return null;
  const text = body.trimStart();
  const raw = /^<(script|pre|style|textarea)(?:[ \t>]|$)/i.exec(text);
  if (raw) return new RegExp(`</${raw[1]}>`, "i");
  if (text.startsWith("<?")) return /\?>/;
  if (/^<![A-Z]/.test(text)) return />/;
  return text.startsWith("<![CDATA[") ? /\]\]>/ : null; };
const tableDelimiter = (line) => /^(?=[^\r\n]*\|) {0,3}\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$/.test(line);
const atContentMargin = (body, active) => {
  const leading = body.match(/^[ \t]*/)?.[0] ?? "", indent = width(leading);
  if (active === undefined ? indent > 3 : indent < active || indent > active + 3) return undefined;
  return body.slice(leading.length);
};
const inlineBoundary = (markdown, start) => {
  const boundary = /^(?:#{1,6}(?:[ \t]|$)|`{3,}|~{3,}|[-+*][ \t]+|1[.)][ \t]+|(?:=+|(?:-[ \t]*)+|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})[ \t]*$|<(?:!--|\?|![A-Z]|!\[CDATA\[|\/?(?:script|pre|style|textarea)(?:[ \t>]|$)))/i;
  const lineStart = markdown.lastIndexOf("\n", start - 1) + 1;
  let active, previousBlank = true;
  const readContext = (line) => { const context = listContext(line, active, previousBlank); active = context.active; previousBlank = !context.quoted.body.trim(); return context; };
  for (const line of markdown.slice(0, lineStart).split("\n").slice(0, -1)) readContext(line.replace(/\r$/, ""));
  const opening = readContext(markdown.slice(lineStart, markdown.indexOf("\n", lineStart) < 0 ? markdown.length : markdown.indexOf("\n", lineStart)).replace(/\r$/, ""));
  const openingQuotes = (opening.quoted.prefix.match(/>/g) ?? []).length;
  for (let newline = markdown.indexOf("\n", start); newline !== -1; newline = markdown.indexOf("\n", newline + 1)) {
    const end = markdown.indexOf("\n", newline + 1), line = markdown.slice(newline + 1, end < 0 ? markdown.length : end).replace(/\r$/, "");
    const nextEnd = end < 0 ? -1 : markdown.indexOf("\n", end + 1), next = end < 0 ? "" : markdown.slice(end + 1, nextEnd < 0 ? markdown.length : nextEnd).replace(/\r$/, "");
    const priorActive = active, context = readContext(line), quotes = (context.quoted.prefix.match(/>/g) ?? []).length, body = atContentMargin(context.quoted.body, priorActive);
    const nextContext = listContext(next, active, previousBlank), nextBody = atContentMargin(nextContext.quoted.body, active);
    if (!context.quoted.body.trim() || quotes > openingQuotes || body !== undefined && (boundary.test(body) || body.includes("|") && nextBody !== undefined && tableDelimiter(nextBody))) return newline;
  } return markdown.length; };
const codeEnd = (markdown, start) => {
  let open = start; while (markdown[open] === "`") open += 1;
  const length = open - start, boundary = inlineBoundary(markdown, open);
  for (let cursor = open; cursor < boundary;) {
    const begin = markdown.indexOf("`", cursor); if (begin < 0 || begin >= boundary) return undefined;
    let end = begin; while (markdown[end] === "`") end += 1;
    if (end - begin === length) return end; cursor = end;
  } };
const escapedBacktick = (markdown, cursor) => {
  let backslashes = 0;
  while (markdown[cursor - backslashes - 1] === "\\") backslashes += 1;
  return backslashes % 2 === 1;
};
const maskInline = (markdown, maskCode = true) => {
  let output = "", cursor = 0;
  while (cursor < markdown.length) {
    if (markdown[cursor] === "`" && !escapedBacktick(markdown, cursor)) {
      const end = codeEnd(markdown, cursor);
      if (end !== undefined) { output += maskCode ? blank(markdown.slice(cursor, end)) : markdown.slice(cursor, end); cursor = end; continue; }
    }
    if (markdown.startsWith("<!--", cursor) && markdown[cursor - 1] !== "\\") {
      const end = markdown.indexOf("-->", cursor + 4), boundary = inlineBoundary(markdown, cursor);
      if (end >= 0 && end < boundary) { output += blank(markdown.slice(cursor, end + 3)); cursor = end + 3; continue; }
    }
    output += markdown[cursor]; cursor += 1;
  } return output; };
const frontMatterEnd = (lines) => {
  if (lines[0]?.replace(/[\r\n]+$/, "") !== "---") return -1;
  let metadata = false;
  for (let index = 1; index < lines.length; index += 1) {
    const body = lines[index].replace(/[\r\n]+$/, "");
    if (body === "---") return metadata ? index : -1;
    if (/^[A-Za-z0-9_-]+[ \t]*:/.test(body)) metadata = true;
    if (!body.trim()) return -1;
  }
  return -1;
};
const renderBlocks = (markdown) => {
  const lines = markdown.match(/[^\n]*(?:\n|$)/g).filter(Boolean);
  const frontMatter = frontMatterEnd(lines);
  let output = "", fence, htmlEnd, comment = false, paragraph = false, previousBlank = true, listIndent, reference = false;
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index], content = raw.endsWith("\n") ? raw.slice(0, -1).replace(/\r$/, "") : raw.replace(/\r$/, ""), ending = raw.slice(content.length), nested = containers(content), body = nested.body, context = listContext(content, listIndent, previousBlank), continuedReference = reference; reference = false;
    if (index <= frontMatter) { output += blank(raw); continue; }
    if (fence) {
      const quotes = (nested.prefix.match(/>/g) ?? []).length, close = body.match(/^[ \t]*(`+|~+)[ \t]*$/);
      if (quotes >= fence.quotes) { output += blank(raw); if (quotes === fence.quotes && close && close[1][0] === fence.marker[0] && close[1].length >= fence.marker.length) fence = undefined; continue; }
      fence = undefined;
    }
    if (htmlEnd || comment) {
      output += blank(raw); if ((htmlEnd ?? /-->/).test(body)) { htmlEnd = undefined; comment = false; paragraph = false; }
      continue;
    }
    const indent = context.indent, list = context.marker; listIndent = context.active;
    const relativeIndent = listIndent === undefined ? indent : Math.max(0, indent - listIndent), opening = body.match(/^[ \t]*(`{3,}|~{3,})(.*)$/);
    if (opening && relativeIndent <= 3 && (opening[1][0] === "~" || !opening[2].includes("`"))) { fence = { marker: opening[1], quotes: (nested.prefix.match(/>/g) ?? []).length }; output += blank(raw); paragraph = false; previousBlank = false; continue; }
    const empty = !body.trim(), listContinuation = listIndent !== undefined && indent >= listIndent && indent < listIndent + 4;
    if (!empty && !list && !continuedReference && indent >= 4 && !listContinuation && (!paragraph || previousBlank || indent >= (listIndent ?? Infinity) + 4)) { output += blank(raw); paragraph = false; previousBlank = false; continue; }
    if (empty) { output += raw; paragraph = false; previousBlank = true; continue; }
    if (/^ {0,3}<!--/.test(body)) {
      output += /-->/.test(body) ? nested.prefix + body + ending : blank(raw); comment = !/-->/.test(body);
      paragraph = false; previousBlank = false; continue;
    }
    const blockEnd = htmlBlock(body);
    if (blockEnd) { output += blank(raw); paragraph = false; previousBlank = false; if (!blockEnd.test(body.slice(body.indexOf("<") + 1))) htmlEnd = blockEnd; continue; }
    output += nested.prefix + body + ending;
    const structural = /^ {0,3}(?:#{1,6}(?:[ \t]+|$)|(?:=+|(?:-[ \t]*)+|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})[ \t]*$)/.test(body);
    paragraph = !structural; reference = /^\s*\[[^\]]+\]:\s*$/.test(context.quoted.body); previousBlank = false;
  } return output; };
export function renderedMarkdown(markdown, mask = true) { return maskInline(renderBlocks(markdown), mask); }
const headingLabel = (text) => text.replace(/[ \t]+#+[ \t]*$/, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/!?\[([^\]]*)\]\[[^\]]*\]/g, "$1").replace(/<[^>]*>/g, "");
export function githubSlug(raw) {
  const protectedCode = headingLabel(raw).replace(/(`+)([\s\S]*?)\1/g, (_, ticks, code) => code.replace(/_/g, "\uE000"));
  const emphasis = protectedCode.replace(/(^|[^\p{L}\p{N}])__([^\s][\s\S]*?[^\s]|\S)__(?=$|[^\p{L}\p{N}])/gu, "$1$2")
    .replace(/(^|[^\p{L}\p{N}])_([^\s][\s\S]*?[^\s]|\S)_(?=$|[^\p{L}\p{N}])/gu, "$1$2");
  return emphasis.trim().toLowerCase().replace(/[`*~]/g, "").replace(/[^\p{L}\p{N}_\uE000 \t-]/gu, "").replace(/\uE000/g, "_").replace(/[ \t]/g, "-"); }
export const normalizeAnchor = (anchor) => anchor.trim().toLowerCase().replace(/[^\p{L}\p{N}_ \t-]/gu, "").replace(/[ \t]/g, "-");
const headingSlugsFromRendered = (rendered, explicit = rendered) => {
  const lines = rendered.split(/\r?\n/), headings = [], seen = new Map(), slugs = new Set();
  let candidate = [], candidateQuotes, listIndent, previousBlank = true;
  for (const raw of lines) {
    const nested = containers(raw), context = listContext(raw, listIndent, previousBlank), indent = context.indent, list = context.marker; listIndent = context.active; previousBlank = !nested.body.trim();
    const quotes = (nested.prefix.match(/>/g) ?? []).length;
    const relative = listIndent !== undefined && indent >= listIndent ? nested.body.slice(listIndent) : nested.body, body = nested.listed ? nested.body : relative;
    const atx = body.match(/^ {0,3}#{1,6}[ \t]+(.+)$/);
    if (atx) { headings.push(headingLabel(atx[1])); candidate = []; candidateQuotes = undefined; continue; }
    if (/^ {0,3}(?:=+|-+)[ \t]*$/.test(body)) { if (candidate.length && quotes === candidateQuotes) headings.push(candidate.join(" ")); candidate = []; candidateQuotes = undefined; continue; }
    const structural = !body.trim() || nested.listed || list || /^ {0,3}(?:#{1,6}(?:[ \t]|$)|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})[ \t]*$/.test(body);
    if (structural || tableDelimiter(body)) { candidate = []; candidateQuotes = undefined; }
    else { if (candidate.length && quotes !== candidateQuotes) candidate = []; candidate.push(headingLabel(body.replace(/^ {0,3}/, ""))); candidateQuotes = quotes; }
  }
  for (const heading of headings) {
    const base = githubSlug(heading); let count = seen.get(base) ?? 0, slug = count ? `${base}-${count}` : base;
    while (slugs.has(slug)) { count += 1; slug = `${base}-${count}`; }
    seen.set(base, count + 1); slugs.add(slug);
  }
  for (const tag of explicit.matchAll(/<([A-Za-z][\w:-]*)\b[^>]*>/g)) {
    const tagName = tag[1].toLowerCase();
    for (const attribute of tag[0].matchAll(/\b(id|name)[ \t]*=[ \t]*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)) if (attribute[1].toLowerCase() === "id" || tagName === "a") slugs.add(normalizeAnchor(attribute[2] ?? attribute[3] ?? attribute[4]));
  }
  return slugs;
};
export function headingSlugs(markdown) { const rendered = renderBlocks(markdown); return headingSlugsFromRendered(rendered, maskInline(rendered)); }
const linkTargetsFromRendered = (visible, diagnostics) => {
  const targets = [];
  const add = (match, target) => targets.push({ target: target.replace(/^<|>$/g, ""), index: match.index });
  for (const match of visible.matchAll(/\[!?\[[^\]]*\]\([^)]*\)\]\((<[^>]*>|[^)\s]*)(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\)/g)) add(match, match[1]);
  for (const match of visible.matchAll(/!?\[[^\]]*\]\((<[^>]*>|[^)\s]*)(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\)/g)) add(match, match[1]);
  const lines = visible.match(/[^\n]*(?:\n|$)/g).filter(Boolean); let offset = 0, listIndent, previousBlank = true; for (let index = 0; index < lines.length; index += 1) { const raw = lines[index], content = raw.replace(/[\r\n]+$/, ""), context = listContext(content, listIndent, previousBlank), markerWidth = context.marker?.[0].length ?? 0, definitionBody = context.marker ? context.quoted.body.slice(markerWidth) : context.quoted.body, definition = definitionBody.match(/^([ \t]*)\[[^\]]+\]:[ \t]*(<[^>]*>|\S+)?/), indent = definition && width(definition[1]); listIndent = context.active; previousBlank = !context.quoted.body.trim(); if (definition && (context.marker || indent <= 3 || listIndent !== undefined && indent >= listIndent && indent <= listIndent + 3)) { let target = definition[2], targetIndex = offset + context.quoted.prefix.length + markerWidth + definition.index; if (!target && lines[index + 1]) { const next = lines[index + 1].replace(/[\r\n]+$/, ""), quoted = quoteContainer(next, listIndent), first = quoted.body.search(/\S|$/), continued = /^(<[^>]*>|\S+)/.exec(quoted.body.slice(first)); target = continued?.[1]; targetIndex = offset + raw.length + quoted.prefix.length + first; } if (target) add({ index: targetIndex }, target); } offset += raw.length; }
  for (const match of visible.matchAll(/<([^>\s]+)>/g)) if (/^(?:\.\.?\/|#)|\//.test(match[1])) add(match, match[1]);
  for (const match of visible.matchAll(/\b(?:href|src)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/g)) add(match, match[1] ?? match[2] ?? match[3]);
  const starts = [0]; for (let index = 0; index < visible.length; index += 1) if (visible[index] === "\n") starts.push(index + 1);
  let line = 0, lineLookupSteps = 0; for (const target of [...targets].sort((left, right) => left.index - right.index)) { while (line + 1 < starts.length && starts[line + 1] <= target.index) { line += 1; lineLookupSteps += 1; } target.line = line + 1; lineLookupSteps += 1; }
  if (diagnostics) { diagnostics.lineStartBuildSteps = visible.length; diagnostics.lineLookupSteps = lineLookupSteps; }
  return targets;
};
export function markdownLinkTargets(markdown, diagnostics) { return linkTargetsFromRendered(maskInline(renderBlocks(markdown)), diagnostics); }
export function markdownAnalysis(markdown, diagnostics) { const rendered = renderBlocks(markdown), visible = maskInline(rendered); return { slugs: headingSlugsFromRendered(rendered, visible), links: linkTargetsFromRendered(visible, diagnostics) }; }
export function sameFileAnchorErrors(markdown) {
  const analysis = markdownAnalysis(markdown), anchors = analysis.slugs, errors = [];
  for (const link of analysis.links) if (link.target.startsWith("#")) {
    let anchor; try { anchor = decodeURIComponent(link.target.slice(1)); } catch { anchor = link.target.slice(1); }
    if (!anchors.has(normalizeAnchor(anchor))) errors.push({ ...link, anchor });
  } return errors; }
