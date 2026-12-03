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
const tableDelimiter = (line) => /^(?=[^\r\n]*\|) {0,3}\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$/.test(line);
const atContentMargin = (body, active) => {
  const leading = body.match(/^[ \t]*/)?.[0] ?? "", indent = width(leading);
  if (active === undefined ? indent > 3 : indent < active || indent > active + 3) return undefined;
  return body.slice(leading.length);
};
const inlineBoundary = (markdown, start) => {
  const boundary = /^(?:#{1,6}(?:[ \t]|$)|`{3,}|~{3,}|[-+*][ \t]+|1[.)][ \t]+|>[ \t]?|(?:=+|(?:-[ \t]*)+|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})[ \t]*$|<(?:!--|\?|![A-Z]|!\[CDATA\[|\/?(?:script|pre|style|textarea)(?:[ \t>]|$)))/i;
  const lineStart = markdown.lastIndexOf("\n", start - 1) + 1;
  let active, previousBlank = true;
  const readContext = (line) => { const context = listContext(line, active, previousBlank); active = context.active; previousBlank = !context.quoted.body.trim(); return context; };
  for (const line of markdown.slice(0, lineStart).split("\n").slice(0, -1)) readContext(line.replace(/\r$/, ""));
  const opening = readContext(markdown.slice(lineStart, markdown.indexOf("\n", lineStart) < 0 ? markdown.length : markdown.indexOf("\n", lineStart)).replace(/\r$/, ""));
  const openingQuotes = (opening.quoted.prefix.match(/>/g) ?? []).length;
  for (let newline = markdown.indexOf("\n", start); newline !== -1; newline = markdown.indexOf("\n", newline + 1)) {
    const end = markdown.indexOf("\n", newline + 1), line = markdown.slice(newline + 1, end < 0 ? markdown.length : end).replace(/\r$/, "");
    const nextEnd = end < 0 ? -1 : markdown.indexOf("\n", end + 1), next = end < 0 ? "" : markdown.slice(end + 1, nextEnd < 0 ? markdown.length : nextEnd).replace(/\r$/, "");
    const priorActive = active, context = readContext(line), quotes = (context.quoted.prefix.match(/>/g) ?? []).length, body = atContentMargin(context.quoted.body, priorActive), indent = context.indent, dedented = context.quoted.body.trimStart();
    const leftList = priorActive !== undefined && indent < priorActive;
    const nextContext = listContext(next, active, previousBlank), nextBody = atContentMargin(nextContext.quoted.body, active);
    const table = (body ?? dedented).includes("|") && (nextBody !== undefined && tableDelimiter(nextBody) || leftList && tableDelimiter(nextContext.quoted.body.trimStart()));
    const structural = boundary.test(body ?? dedented) || table;
    const dedentedHtml = leftList && /^<[A-Za-z][\w-]*(?:[ \t>]|$)/.test(dedented);
    if (!context.quoted.body.trim() || quotes > openingQuotes || structural && (body !== undefined || leftList) || dedentedHtml) return newline;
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
const maskInline = (markdown) => {
  let output = "", cursor = 0;
  while (cursor < markdown.length) {
    if (markdown[cursor] === "`" && !escapedBacktick(markdown, cursor)) {
      const end = codeEnd(markdown, cursor);
      if (end !== undefined) { output += blank(markdown.slice(cursor, end)); cursor = end; continue; }
    }
    if (markdown.startsWith("<!--", cursor) && !escapedBacktick(markdown, cursor)) {
      const end = markdown.indexOf("-->", cursor + 4), boundary = inlineBoundary(markdown, cursor);
      if (end >= 0 && end < boundary) { output += blank(markdown.slice(cursor, end + 3)); cursor = end + 3; continue; }
    }
    output += markdown[cursor]; cursor += 1;
  } return output; };
const headingLabel = (text) => text.replace(/[ \t]+#+[ \t]*$/, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/!?\[([^\]]*)\]\[[^\]]*\]/g, "$1").replace(/<[^>]*>/g, "");
export function githubSlug(raw) {
  const protectedCode = headingLabel(raw).replace(/(`+)([\s\S]*?)\1/g, (_, ticks, code) => code.replace(/_/g, "\uE000"));
  const emphasis = protectedCode.replace(/(^|[^\p{L}\p{N}])__([^\s][\s\S]*?[^\s]|\S)__(?=$|[^\p{L}\p{N}])/gu, "$1$2")
    .replace(/(^|[^\p{L}\p{N}])_([^\s][\s\S]*?[^\s]|\S)_(?=$|[^\p{L}\p{N}])/gu, "$1$2");
  return emphasis.trim().toLowerCase().replace(/[`*~]/g, "").replace(/[^\p{L}\p{N}_\uE000 \t-]/gu, "").replace(/\uE000/g, "_").replace(/[ \t]/g, "-"); }
export const normalizeAnchor = (anchor) => anchor.trim().toLowerCase();
const htmlTags = function* (text) {
  for (let start = text.indexOf("<"); start >= 0; start = text.indexOf("<", start + 1)) {
    if (!/[A-Za-z/]/.test(text[start + 1] ?? "")) continue;
    let quote, end = start + 1;
    for (; end < text.length; end += 1) {
      const character = text[end];
      if (quote) { if (character === quote) quote = undefined; continue; }
      if (character === '"' || character === "'") quote = character;
      else if (character === ">") break;
      else if (character === "\n") break;
    }
    if (text[end] === ">") yield { text: text.slice(start, end + 1), index: start };
  }
};
const headingSlugsFromRendered = (rendered, explicit = rendered) => {
  const lines = rendered.split(/\r?\n/), headings = [], seen = new Map(), slugs = new Set();
  let candidate = [], candidateQuotes, candidateOutsideList = false, listIndent, previousBlank = true;
  for (const raw of lines) {
    const priorListIndent = listIndent, nested = containers(raw), context = listContext(raw, listIndent, previousBlank), indent = context.indent, list = context.marker; listIndent = context.active; previousBlank = !nested.body.trim();
    const quotes = (nested.prefix.match(/>/g) ?? []).length;
    const relative = listIndent !== undefined && indent >= listIndent ? nested.body.slice(listIndent) : nested.body, body = nested.listed ? nested.body : relative;
    const atx = body.match(/^ {0,3}#{1,6}[ \t]+(.+)$/);
    if (atx) { headings.push({ label: headingLabel(atx[1]), level: body.match(/^ {0,3}(#+)/)[1].length }); candidate = []; candidateQuotes = undefined; candidateOutsideList = false; continue; }
    const underline = /^ {0,3}(?:=+|-+)[ \t]*$/.test(body);
    const belowListMargin = priorListIndent !== undefined && indent < priorListIndent;
    if (underline) { if ((!belowListMargin || candidateOutsideList) && candidate.length && quotes === candidateQuotes) headings.push({ label: candidate.join(" "), level: body.trimStart()[0] === "=" ? 1 : 2 }); candidate = []; candidateQuotes = undefined; candidateOutsideList = false; continue; }
    const reference = /^ {0,3}\[[^\]]+\]:/.test(body);
    const structural = !body.trim() || nested.listed || list || /^ {0,3}(?:#{1,6}(?:[ \t]|$)|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})[ \t]*$/.test(body);
    if (structural || reference || tableDelimiter(body)) { candidate = []; candidateQuotes = undefined; candidateOutsideList = false; }
    else { const leavesList = priorListIndent !== undefined && indent < priorListIndent; if (candidate.length && (quotes !== candidateQuotes || leavesList && !candidateOutsideList)) candidate = []; candidate.push(headingLabel(body.replace(/^ {0,3}/, ""))); candidateQuotes = quotes; candidateOutsideList ||= leavesList; }
  }
  for (const heading of headings) {
    const base = githubSlug(heading.label); let count = seen.get(base) ?? 0, slug = count ? `${base}-${count}` : base;
    while (slugs.has(slug)) { count += 1; slug = `${base}-${count}`; }
    seen.set(base, count + 1); slugs.add(slug);
  }
  for (const tag of htmlTags(explicit)) {
    const tagName = /^<\/?([A-Za-z][\w:-]*)/.exec(tag.text)?.[1].toLowerCase();
    for (const attribute of tag.text.matchAll(/\b(id|name)[ \t]*=[ \t]*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)) if (attribute[1].toLowerCase() === "id" || tagName === "a") slugs.add(normalizeAnchor(attribute[2] ?? attribute[3] ?? attribute[4]));
  }
  return { headings, slugs };
};
const linkTargetsFromRendered = (visible, diagnostics) => {
  const targets = [];
  const add = (match, target) => targets.push({ target: target.replace(/^<|>$/g, ""), index: match.index });
  for (const match of visible.matchAll(/\[!?\[[^\]]*\]\([^)]*\)\]\((<[^>]*>|[^)\s]*)(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\)/g)) add(match, match[1]);
  for (const match of visible.matchAll(/!?\[[^\]]*\]\((<[^>]*>|[^)\s]*)(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\)/g)) add(match, match[1]);
  const lines = visible.match(/[^\n]*(?:\n|$)/g).filter(Boolean); let offset = 0, listIndent, previousBlank = true; for (let index = 0; index < lines.length; index += 1) { const raw = lines[index], content = raw.replace(/[\r\n]+$/, ""), context = listContext(content, listIndent, previousBlank), markerWidth = context.marker?.[0].length ?? 0, definitionBody = context.marker ? context.quoted.body.slice(markerWidth) : context.quoted.body, definition = definitionBody.match(/^([ \t]*)\[[^\]]+\]:[ \t]*(<[^>]*>|\S+)?/), indent = definition && width(definition[1]); listIndent = context.active; previousBlank = !context.quoted.body.trim(); if (definition && (context.marker || indent <= 3 || listIndent !== undefined && indent >= listIndent && indent <= listIndent + 3)) { let target = definition[2], targetIndex = offset + context.quoted.prefix.length + markerWidth + definition.index; if (!target && lines[index + 1]) { const next = lines[index + 1].replace(/[\r\n]+$/, ""), quoted = quoteContainer(next, listIndent), first = quoted.body.search(/\S|$/), continued = /^(<[^>]*>|\S+)/.exec(quoted.body.slice(first)); target = continued?.[1]; targetIndex = offset + raw.length + quoted.prefix.length + first; } if (target) add({ index: targetIndex }, target); } offset += raw.length; }
  for (const match of visible.matchAll(/<([^>\s]+)>/g)) if (/^(?:\.\.?\/|#)|\//.test(match[1])) add(match, match[1]);
  for (const tag of htmlTags(visible)) for (const attribute of tag.text.matchAll(/\b(?:href|src)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)) add({ index: tag.index + attribute.index }, attribute[1] ?? attribute[2] ?? attribute[3]);
  const starts = [0]; for (let index = 0; index < visible.length; index += 1) if (visible[index] === "\n") starts.push(index + 1);
  let line = 0, lineLookupSteps = 0; for (const target of [...targets].sort((left, right) => left.index - right.index)) { while (line + 1 < starts.length && starts[line + 1] <= target.index) { line += 1; lineLookupSteps += 1; } target.line = line + 1; lineLookupSteps += 1; }
  if (diagnostics) { diagnostics.lineStartBuildSteps = visible.length; diagnostics.lineLookupSteps = lineLookupSteps; }
  return targets;
};
export function markdownAnalysis(rendered, diagnostics) {
  const visible = maskInline(rendered);
  const headings = headingSlugsFromRendered(rendered, visible);
  const sections = new Set(headings.headings.filter(({ level }) => level === 2).map(({ label }) => /^(\d+)(?:\.|[ \t])/.exec(label)?.[1]).filter(Boolean));
  return { slugs: headings.slugs, sections, links: linkTargetsFromRendered(visible, diagnostics) };
}
