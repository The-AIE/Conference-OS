/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
const blank = (text) => text.replace(/[^\r\n]/g, " ");
export const markdownColumns = (indent = "") => [...indent].reduce((n, char) => char === "\t" ? n + 4 - n % 4 : n + 1, 0);
export const indentationColumns = (text) => markdownColumns(text.match(/^[ \t]*/)?.[0] ?? "");
export const listItemIndent = (line) => {
  const match = /^([ \t]*)(?:[-+*]|\d{1,9}[.)])([ \t]+)/.exec(line);
  return match ? { marker: indentationColumns(match[1]), content: markdownColumns(match[0]), index: match[0].length } : null;
};
export const containerContentIndex = (line, active, maxQuotes = Infinity) => { let body = line, index = 0, depth = 0, match; while (depth < maxQuotes && (match = body.match(/^([ \t]*)>[ \t]?/))) { const indent = markdownColumns(match[1]); if (indent > 3 && (active === undefined || indent < active || indent > active + 3)) break; index += match[0].length; body = body.slice(match[0].length); depth += 1; } return index; };
const containers = (line) => {
  let body = line, prefix = "", listed = false;
  while (true) {
    const quote = body.match(/^ {0,3}>[ \t]?/), list = body.match(/^ {0,3}(?:[-+*]|\d+[.)])[ \t]+/);
    if (quote) { prefix += quote[0]; body = body.slice(quote[0].length); continue; }
    if (list) { prefix += list[0]; body = body.slice(list[0].length); listed = true; continue; }
    break;
  } return { body, prefix, listed }; };
export const referenceLineView = (line, active, maxQuotes = Infinity) => { let body = line, prefix = "", quoteDepth = 0, match; while (quoteDepth < maxQuotes && (match = body.match(/^([ \t]*)>[ \t]?/))) { const indent = markdownColumns(match[1]); if (indent > 3 && (active === undefined || indent < active || indent > active + 3)) break; prefix += match[0].slice(match[1].length); body = match[1] + body.slice(match[0].length); quoteDepth += 1; } return { body, content: body, contentIndex: containerContentIndex(line, active, maxQuotes), prefix, prefixLength: prefix.length, quoteDepth }; };
const listContext = (line, active, previousBlank = false) => { const quoted = referenceLineView(line, active), indent = indentationColumns(quoted.body), match = quoted.body.match(/^([ \t]*)(?:[-+*]|\d+[.)])([ \t]+)/), marker = match && (indent <= 3 || active !== undefined && indent >= active && indent <= active + 3) ? match : undefined, structural = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|`{3,}|~{3,}|(?:[*_-][ \t]*){3,}[ \t]*$)/.test(quoted.body); if (marker) active = markdownColumns(marker[0]); else if (quoted.body.trim() && active !== undefined && indent < active && (previousBlank || structural)) active = undefined; return { active, indent, marker, quoted }; };
const tableDelimiter = (line) => /^(?=[^\r\n]*\|) {0,3}\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$/.test(line);
const atContentMargin = (body, active) => {
  const leading = body.match(/^[ \t]*/)?.[0] ?? "", indent = markdownColumns(leading);
  if (active === undefined ? indent > 3 : indent < active || indent > active + 3) return undefined;
  return body.slice(leading.length);
};
const lineContexts = (markdown, diagnostics) => {
  const lines = markdown.match(/[^\n]*(?:\n|$)/g).filter(Boolean);
  const records = [];
  let active, previousBlank = true, offset = 0;
  for (const rawLine of lines) {
    const line = rawLine.replace(/[\r\n]+$/, ""), priorActive = active, context = listContext(line, active, previousBlank), nested = containers(line), leading = nested.body.match(/^[ \t]*/)?.[0] ?? "", contentStart = offset + line.length - nested.body.length;
    active = context.active;
    previousBlank = !context.quoted.body.trim();
    records.push({ start: offset, end: offset + rawLine.length, priorActive, context, previousBlank, blockCommentStart: markdownColumns(leading) <= 3 ? contentStart + leading.length : -1 });
    offset += rawLine.length;
  }
  let nextStructural = markdown.length, deeper = [];
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const record = records[index], { priorActive, context } = record;
    const quotes = (context.quoted.prefix.match(/>/g) ?? []).length;
    const body = atContentMargin(context.quoted.body, priorActive), indent = context.indent, dedented = context.quoted.body.trimStart();
    const leftList = priorActive !== undefined && indent < priorActive;
    const nextContext = records[index + 1]?.context ?? listContext("", context.active, record.previousBlank);
    const nextBody = atContentMargin(nextContext.quoted.body, context.active);
    const table = (body ?? dedented).includes("|") && (nextBody !== undefined && tableDelimiter(nextBody) || leftList && tableDelimiter(nextContext.quoted.body.trimStart()));
    const structural = /^(?:#{1,6}(?:[ \t]|$)|`{3,}|~{3,}|[-+*][ \t]+|1[.)][ \t]+|>[ \t]?|(?:=+|(?:-[ \t]*)+|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})[ \t]*$|<(?:!--|\?|![A-Z]|!\[CDATA\[|\/?(?:script|pre|style|textarea)(?:[ \t>]|$)))/i.test(body ?? dedented) || table;
    const interrupt = !context.quoted.body.trim() || structural && (body !== undefined || leftList) || leftList && /^<[A-Za-z][\w-]*(?:[ \t>]|$)/.test(dedented);
    while (deeper.length && deeper.at(-1).quotes <= quotes) deeper.pop();
    record.inlineBoundary = Math.min(nextStructural, deeper.length ? deeper.at(-1).start - 1 : markdown.length);
    if (interrupt) nextStructural = record.start - 1;
    deeper.push({ quotes, start: record.start });
  }
  if (diagnostics) diagnostics.structureSteps = (diagnostics.structureSteps ?? 0) + records.length;
  return records;
};
const recordAt = (records, index) => {
  let low = 0, high = records.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1, record = records[middle];
    if (index < record.start) high = middle - 1;
    else if (index >= record.end) low = middle + 1;
    else return middle;
  }
  return Math.max(0, records.length - 1);
};
const inlineBoundary = (markdown, start, records, diagnostics) => {
  return records[recordAt(records, start)]?.inlineBoundary ?? markdown.length; };
const codeEnd = (markdown, start, records, diagnostics) => {
  let open = start; while (markdown[open] === "`") open += 1;
  const length = open - start, boundary = inlineBoundary(markdown, open, records, diagnostics);
  for (let cursor = open; cursor < boundary;) {
    if (diagnostics) diagnostics.inlineSteps = (diagnostics.inlineSteps ?? 0) + 1;
    const begin = markdown.indexOf("`", cursor); if (begin < 0 || begin >= boundary) return undefined;
    let end = begin; while (markdown[end] === "`") end += 1;
    if (end - begin === length) return end; cursor = end;
  } };
const escapedBacktick = (markdown, cursor) => {
  let backslashes = 0;
  while (markdown[cursor - backslashes - 1] === "\\") backslashes += 1;
  return backslashes % 2 === 1;
};
const commentEnds = (markdown, diagnostics) => {
  const ends = new Map();
  let nextEnd;
  for (let cursor = markdown.length - 1; cursor >= 0; cursor -= 1) {
    if (diagnostics) diagnostics.inlineSteps = (diagnostics.inlineSteps ?? 0) + 1;
    if (markdown.startsWith("-->", cursor)) nextEnd = cursor + 3;
    if (markdown.startsWith("<!--", cursor)) {
      if (markdown.startsWith("<!-->", cursor)) ends.set(cursor, cursor + 5);
      else if (markdown.startsWith("<!--->", cursor)) ends.set(cursor, cursor + 6);
      else ends.set(cursor, nextEnd);
    }
  }
  return ends;
};
const maskInline = (markdown, diagnostics) => {
  const records = lineContexts(markdown, diagnostics), comments = commentEnds(markdown, diagnostics);
  let output = "", headingOutput = "", cursor = 0;
  while (cursor < markdown.length) {
    if (diagnostics) diagnostics.inlineSteps = (diagnostics.inlineSteps ?? 0) + 1;
    if (markdown[cursor] === "`" && !escapedBacktick(markdown, cursor)) {
      const end = codeEnd(markdown, cursor, records, diagnostics);
      if (end !== undefined) { const source = markdown.slice(cursor, end); output += blank(source); headingOutput += source; cursor = end; continue; }
    }
    if (markdown.startsWith("<!--", cursor) && !escapedBacktick(markdown, cursor)) {
      const end = comments.get(cursor), record = records[recordAt(records, cursor)], block = cursor === record.blockCommentStart, boundary = block ? markdown.length : inlineBoundary(markdown, cursor, records, diagnostics);
      if (end !== undefined && end <= boundary + 1) { const hidden = blank(markdown.slice(cursor, end)); output += hidden; headingOutput += hidden; cursor = end; continue; }
      if (block && end === undefined) { const hidden = blank(markdown.slice(cursor)); output += hidden; headingOutput += hidden; break; }
    }
    output += markdown[cursor]; headingOutput += markdown[cursor]; cursor += 1;
  } return { visible: output, headings: headingOutput, records }; };
const stripCompleteTags = (text) => {
  let output = "", emit = 0, opening = -1;
  for (let cursor = 0; cursor < text.length; cursor += 1) {
    if (text[cursor] === "<" && opening < 0) opening = cursor;
    else if (text[cursor] === ">" && opening >= 0) {
      output += text.slice(emit, opening);
      emit = cursor + 1;
      opening = -1;
    }
  }
  return output + text.slice(emit);
};
const headingLabel = (text) => stripCompleteTags(text.replace(/[ \t]+#+[ \t]*$/, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/!?\[([^\]]*)\]\[[^\]]*\]/g, "$1"));
export function githubSlug(raw) {
  const protectedCode = headingLabel(raw).replace(/(`+)([\s\S]*?)\1/g, (_, ticks, code) => code.replace(/_/g, "\uE000"));
  const emphasis = protectedCode.replace(/(^|[^\p{L}\p{N}])__([^\s][\s\S]*?[^\s]|\S)__(?=$|[^\p{L}\p{N}])/gu, "$1$2")
    .replace(/(^|[^\p{L}\p{N}])_([^\s][\s\S]*?[^\s]|\S)_(?=$|[^\p{L}\p{N}])/gu, "$1$2");
  return emphasis.trim().toLowerCase().replace(/[`*~]/g, "").replace(/[^\p{L}\p{N}_\uE000 \t-]/gu, "").replace(/\uE000/g, "_").replace(/[ \t]/g, "-"); }
export const normalizeAnchor = (anchor) => anchor.trim().toLowerCase();
const htmlTags = function* (text, records) {
let raw;
for (let start = text.indexOf("<"); start >= 0;) {
if (!/[A-Za-z/]/.test(text[start + 1] ?? "")) { start = text.indexOf("<", start + 1); continue; }
let quote, end = start + 1, skipUntil = 0, opensRaw = /^<(pre|textarea)(?:[\s>]|$)/i.exec(text.slice(start))?.[1], quoteDepth = records?.[recordAt(records, start)]?.context.quoted.quoteDepth ?? 0;
for (; end < text.length; end += 1) {
if (end < skipUntil) continue;
const character = text[end];
if (!raw && !opensRaw && character === "\n" && /^\n[ \t]*\r?\n/.test(text.slice(end))) break;
if (character === "\n" && quoteDepth) { const record = records?.[recordAt(records, end + 1)]; if (!record || record.context.quoted.quoteDepth < quoteDepth) break; const lineEnd = text.indexOf("\n", end + 1), line = text.slice(end + 1, lineEnd < 0 ? text.length : lineEnd); skipUntil = end + 1 + referenceLineView(line, record.priorActive, quoteDepth).contentIndex; }
      if (quote) { if (character === quote) quote = undefined; continue; }
      if (character === '"' || character === "'") quote = character;
      else if (character === ">") break;
    }
if (text[end] === ">") {
let tag = text[start]; for (let cursor = start + 1; cursor <= end;) { if (text[cursor] === "\n" && quoteDepth) { tag += text[cursor]; const record = records?.[recordAt(records, cursor + 1)], lineEnd = text.indexOf("\n", cursor + 1), line = text.slice(cursor + 1, lineEnd < 0 ? text.length : lineEnd); cursor += 1 + (record ? referenceLineView(line, record.priorActive, quoteDepth).contentIndex : 0); } else tag += text[cursor++]; } yield { text: tag, index: start };
if (opensRaw && !/^<\//.test(tag)) raw = opensRaw;
else if (raw && new RegExp(`^<\\/${raw}(?:[\\s>]|$)`, "i").test(tag)) raw = undefined;
      start = text.indexOf("<", end + 1);
    } else if (end < text.length) start = text.indexOf("<", end + 1);
    else break;
  }
};
const headingSlugsFromRendered = (rendered, explicit = rendered, records) => {
  const lines = rendered.split(/\r?\n/), headings = [], seen = new Map(), slugs = new Set();
  let candidate = [], candidateQuotes, candidateOutsideList = false, listIndent, previousBlank = true;
  for (const [index, raw] of lines.entries()) {
    const nested = containers(raw), context = records?.[index]?.context ?? listContext(raw, listIndent, previousBlank), priorListIndent = records?.[index]?.priorActive ?? listIndent, indent = context.indent, list = context.marker, headingView = referenceLineView(raw, priorListIndent, context.quoted.quoteDepth); listIndent = context.active; previousBlank = records?.[index]?.previousBlank ?? !headingView.body.trim();
    const quotes = context.quoted.quoteDepth, leavesList = priorListIndent !== undefined && indent < priorListIndent, relative = atContentMargin(headingView.body, priorListIndent), body = list ? headingView.body.slice(list[0].length) : relative ?? (leavesList ? headingView.body.trimStart() : headingView.body);
    const atx = body.match(/^ {0,3}#{1,6}[ \t]+(.+)$/);
    if (atx) { headings.push({ label: headingLabel(atx[1]), level: body.match(/^ {0,3}(#+)/)[1].length }); candidate = []; candidateQuotes = undefined; candidateOutsideList = false; continue; }
    const underline = /^ {0,3}(?:=+|-+)[ \t]*$/.test(body);
    const belowListMargin = priorListIndent !== undefined && indent < priorListIndent;
    if (underline) { if ((!belowListMargin || candidateOutsideList) && candidate.length && quotes === candidateQuotes) headings.push({ label: candidate.join(" "), level: body.trimStart()[0] === "=" ? 1 : 2 }); candidate = []; candidateQuotes = undefined; candidateOutsideList = false; continue; }
    const reference = /^ {0,3}\[[^\]]+\]:/.test(body);
    const structural = !body.trim() || nested.listed || list || /^ {0,3}(?:#{1,6}(?:[ \t]|$)|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})[ \t]*$/.test(body);
    if (structural || reference || tableDelimiter(body)) { candidate = []; candidateQuotes = undefined; candidateOutsideList = false; }
    else { if (candidate.length && (quotes !== candidateQuotes || leavesList && !candidateOutsideList)) candidate = []; candidate.push(headingLabel(body.replace(/^ {0,3}/, ""))); candidateQuotes = quotes; candidateOutsideList ||= leavesList; }
  }
  for (const heading of headings) {
    const base = githubSlug(heading.label); let count = seen.get(base) ?? 0, slug = count ? `${base}-${count}` : base;
    while (slugs.has(slug)) { count += 1; slug = `${base}-${count}`; }
    seen.set(base, count + 1); slugs.add(slug);
  }
for (const tag of htmlTags(explicit, records)) {
    const tagName = /^<\/?([A-Za-z][\w:-]*)/.exec(tag.text)?.[1].toLowerCase();
    for (const attribute of tag.text.matchAll(/\b(id|name)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)) if (attribute[1].toLowerCase() === "id" || tagName === "a") slugs.add(normalizeAnchor(attribute[2] ?? attribute[3] ?? attribute[4]));
  }
  return { headings, slugs };
};
const linkTargetsFromRendered = (visible, diagnostics, records, explicit = visible) => {
  const targets = [];
  const add = (match, target) => targets.push({ target: target.replace(/^<|>$/g, ""), index: match.index });
  for (const match of visible.matchAll(/\[!?\[[^\]]*\]\([^)]*\)\]\((<[^>]*>|[^)\s]*)(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\)/g)) add(match, match[1]);
  for (const match of visible.matchAll(/!?\[[^\]]*\]\((<[^>]*>|[^)\s]*)(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\)/g)) add(match, match[1]);
  const lines = visible.match(/[^\n]*(?:\n|$)/g).filter(Boolean); let offset = 0, listIndent, previousBlank = true; for (let index = 0; index < lines.length; index += 1) { const raw = lines[index], content = raw.replace(/[\r\n]+$/, ""), context = records?.[index]?.context ?? listContext(content, listIndent, previousBlank), markerWidth = context.marker?.[0].length ?? 0, definitionBody = context.marker ? context.quoted.body.slice(markerWidth) : context.quoted.body, definition = definitionBody.match(/^([ \t]*)\[[^\]]+\]:[ \t]*(<[^>]*>|\S+)?/), indent = definition && markdownColumns(definition[1]); listIndent = context.active; previousBlank = records?.[index]?.previousBlank ?? !context.quoted.body.trim(); if (definition && (context.marker || indent <= 3 || listIndent !== undefined && indent >= listIndent && indent <= listIndent + 3)) { let target = definition[2], targetIndex = offset + context.quoted.prefix.length + markerWidth + definition.index; if (!target && lines[index + 1]) { const next = lines[index + 1].replace(/[\r\n]+$/, ""), quoted = records?.[index + 1]?.context.quoted ?? referenceLineView(next, listIndent), first = quoted.body.search(/\S|$/), continued = /^(<[^>]*>|\S+)/.exec(quoted.body.slice(first)); target = continued?.[1]; targetIndex = offset + raw.length + quoted.prefix.length + first; } if (target) add({ index: targetIndex }, target); } offset += raw.length; }
  for (const match of visible.matchAll(/<([^>\s]+)>/g)) if (/^(?:\.\.?\/|#)|\//.test(match[1])) add(match, match[1]);
for (const tag of htmlTags(explicit, records)) for (const attribute of tag.text.matchAll(/\b(?:href|src)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)) add({ index: tag.index + attribute.index }, attribute[1] ?? attribute[2] ?? attribute[3]);
  const starts = [0]; for (let index = 0; index < visible.length; index += 1) if (visible[index] === "\n") starts.push(index + 1);
  let line = 0, lineLookupSteps = 0; for (const target of [...targets].sort((left, right) => left.index - right.index)) { while (line + 1 < starts.length && starts[line + 1] <= target.index) { line += 1; lineLookupSteps += 1; } target.line = line + 1; lineLookupSteps += 1; }
  if (diagnostics) { diagnostics.lineStartBuildSteps = visible.length; diagnostics.lineLookupSteps = lineLookupSteps; }
  return targets;
};
export function markdownAnalysis(rendered, diagnostics, explicit = rendered) {
  const inline = maskInline(rendered, diagnostics), visible = inline.visible;
  if (explicit !== rendered) explicit = [...visible].map((character, index) => explicit[index] === '\0' ? character : explicit[index]).join("");
  const headings = headingSlugsFromRendered(inline.headings, explicit, inline.records);
  const sections = new Set(headings.headings.filter(({ level }) => level === 2).map(({ label }) => /^(\d+)(?:\.|[ \t])/.exec(label)?.[1]).filter(Boolean));
  return { slugs: headings.slugs, sections, links: linkTargetsFromRendered(visible, diagnostics, inline.records, explicit) };
}
