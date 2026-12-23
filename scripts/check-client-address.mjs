#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { isMainModule } from './lib/is-main.mjs';

const ADDRESS_HEADERS = new Set([
  'x-forwarded-for',
  'x-vercel-forwarded-for',
  'x-real-ip',
  'cf-connecting-ip',
  'forwarded',
  'true-client-ip',
]);
const ALLOWED_FILE = 'src/lib/client-address.ts';

function literal(node) {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = literal(node.left), right = literal(node.right);
    if (left !== undefined && right !== undefined) return left + right;
  }
  return undefined;
}

/** Address header names belong only to the resolver, even through aliases. */
export function addressReadViolations(file, source) {
  if (file === ALLOWED_FILE) return [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const violations = [];
  function visit(node) {
    const value = literal(node);
    const header = value !== undefined && ADDRESS_HEADERS.has(value.toLowerCase());
    // NextRequest.ip was removed in Next 15; do not reintroduce a parallel resolver.
    const requestIp = (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
      && /^(req|request|nextRequest)$/i.test(node.expression.getText(tree))
      && (ts.isPropertyAccessExpression(node) ? node.name.text : literal(node.argumentExpression)) === 'ip';
    if (header || requestIp) {
      violations.push(`${file}:${tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1}`);
      return;
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return violations;
}

export function scanClientAddressReads(root = process.cwd()) {
  const violations = [];
  function walk(dir) {
    for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const file = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(file);
      else if (/\.[cm]?[jt]sx?$/.test(file)) violations.push(...addressReadViolations(file, readFileSync(path.join(root, file), 'utf8')));
    }
  }
  walk('src');
  return violations;
}

if (isMainModule(import.meta.url)) {
  const violations = scanClientAddressReads();
  if (violations.length) {
    console.error(`Use the trusted client-address resolver:\n${violations.join('\n')}`);
    process.exitCode = 1;
  }
}
