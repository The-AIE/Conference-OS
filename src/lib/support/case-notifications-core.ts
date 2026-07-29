/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { escapeHtml } from '@/lib/safe-html';

/**
 * Parse @mentions that reference known member emails or clerk ids.
 * Supported tokens: @user_xxx (clerk id) or @email@domain (email).
 */
export function resolveMentionedClerkIds(
  body: string,
  members: Array<{ userId: string | null; email: string }>,
): string[] {
  const byEmail = new Map<string, string>();
  const byId = new Set<string>();
  for (const m of members) {
    if (!m.userId) continue;
    byId.add(m.userId);
    byEmail.set(m.email.trim().toLowerCase(), m.userId);
  }

  const found = new Set<string>();
  for (const m of body.matchAll(/@(user_[A-Za-z0-9]+)/g)) {
    const id = m[1];
    if (byId.has(id)) found.add(id);
  }
  for (const m of body.matchAll(
    /@([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/gi,
  )) {
    const email = m[1].toLowerCase();
    const id = byEmail.get(email);
    if (id) found.add(id);
  }
  return [...found];
}

/** Markdown-lite → safe HTML (escape first, then bold/italic/code/links). */
export function renderNoteMarkdownLite(raw: string): string {
  let s = escapeHtml(raw);
  s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  s = s.replace(
    /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
    '<a href="$2" rel="noopener noreferrer">$1</a>',
  );
  s = s.replace(/\n/g, '<br />');
  return s;
}
