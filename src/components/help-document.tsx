/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { Fragment, type ReactNode } from 'react';
import { helpHeadingId } from '@/lib/contextual-help';

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).filter(Boolean).map((part, index) => {
    const key = `${keyPrefix}-${index}`;
    if (part.startsWith('`') && part.endsWith('`')) {
      return <code key={key} className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground">{part.slice(1, -1)}</code>;
    }
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={key} className="font-semibold text-foreground">{part.slice(2, -2)}</strong>;
    }
    return <Fragment key={key}>{part}</Fragment>;
  });
}

export function HelpDocument({ content }: { content: string }) {
  const lines = content.trim().split('\n');
  const blocks: ReactNode[] = [];

  for (let index = 0; index < lines.length;) {
    const line = lines[index].trim();
    if (!line) {
      index += 1;
      continue;
    }

    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) {
      const children = renderInline(heading[2], `heading-${index}`);
      const id = helpHeadingId(heading[2]);
      blocks.push(
        heading[1].length === 1 ? (
          <h1 id={id} key={index} className="font-heading text-3xl font-bold tracking-tight">{children}</h1>
        ) : heading[1].length === 2 ? (
          <h2 id={id} key={index} className="scroll-mt-6 font-heading pt-5 text-xl font-semibold">{children}</h2>
        ) : (
          <h3 id={id} key={index} className="scroll-mt-6 pt-3 text-base font-semibold">{children}</h3>
        )
      );
      index += 1;
      continue;
    }

    if (/^-\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*-\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*-\s+/, '').trim());
        index += 1;
      }
      blocks.push(
        <ul key={`ul-${index}`} className="list-disc space-y-2 pl-6 text-muted-foreground">
          {items.map((item, itemIndex) => <li key={itemIndex} className="pl-1">{renderInline(item, `ul-${index}-${itemIndex}`)}</li>)}
        </ul>
      );
      continue;
    }

    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\d+\.\s+/.test(lines[index].trim())) {
        items.push(lines[index].trim().replace(/^\d+\.\s+/, ''));
        index += 1;
      }
      blocks.push(
        <ol key={`ol-${index}`} className="list-decimal space-y-2 pl-6 text-muted-foreground">
          {items.map((item, itemIndex) => <li key={itemIndex} className="pl-1">{renderInline(item, `ol-${index}-${itemIndex}`)}</li>)}
        </ol>
      );
      continue;
    }

    if (line.startsWith('>')) {
      const quote: string[] = [];
      while (index < lines.length && lines[index].trim().startsWith('>')) {
        quote.push(lines[index].trim().replace(/^>\s?/, ''));
        index += 1;
      }
      blocks.push(
        <blockquote key={`quote-${index}`} className="border-l-4 border-primary/40 bg-muted/40 px-4 py-3 text-muted-foreground">
          {renderInline(quote.join(' '), `quote-${index}`)}
        </blockquote>
      );
      continue;
    }

    const paragraph: string[] = [];
    while (
      index < lines.length &&
      lines[index].trim() &&
      !/^(#{1,3})\s+/.test(lines[index].trim()) &&
      !/^\s*-\s+/.test(lines[index]) &&
      !/^\d+\.\s+/.test(lines[index].trim()) &&
      !lines[index].trim().startsWith('>')
    ) {
      paragraph.push(lines[index].trim());
      index += 1;
    }
    blocks.push(
      <p key={`p-${index}`} className="text-muted-foreground">
        {renderInline(paragraph.join(' '), `p-${index}`)}
      </p>
    );
  }

  return (
    <article className="space-y-5 text-sm leading-7 text-foreground">
      {blocks}
    </article>
  );
}
