/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import Image from "next/image";
import { Fragment, type ReactNode } from "react";
import { helpHeadingId } from "@/lib/contextual-help";

const inlineTokenPattern =
  /(`[^`]+`|!\[[^\]]*\]\([^)]+\)|\[[^\]]+\]\([^)]+\)|\*\*[^*]+\*\*|(?<![A-Za-z0-9])_[^_\n]+_(?![A-Za-z0-9]))/g;

const inAppHelpFiles = new Map([
  ["readme", "handbook"],
  ["organizer", "organizer"],
  ["event-setup-how-to", "event-setup"],
  ["program-how-to", "program-operations"],
  ["audience-operations-how-to", "audience-operations"],
  ["crm-partners-support-how-to", "crm-partners-support"],
  ["outreach-reporting-how-to", "outreach-reporting"],
  ["operations-admin-how-to", "operations-admin"],
  ["attendee", "attendee"],
  ["speaker", "speaker"],
  ["past-event-records", "past-event-records"],
  ["sponsor", "sponsor"],
  ["reviewer", "reviewer"],
  ["promoter", "promoter"],
  ["staff", "staff"],
  ["volunteer", "volunteer"],
  ["self-hosting", "self-hosting"],
  ["using-agents", "using-agents"],
  ["users-and-roles", "users-and-roles"],
]);

function helpHref(target: string): string | null {
  const normalized = target.trim().replaceAll("\\", "/");
  if (normalized.startsWith("//")) {
    return null;
  }
  if (/^(?:https?:|mailto:|tel:|#|\/)/i.test(normalized)) {
    return normalized;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(normalized)) {
    return null;
  }

  const markdownTarget = /(?:^|\/)([^/]+)\.md(#[a-z0-9-]+)?$/i.exec(normalized);
  if (markdownTarget) {
    const slug = inAppHelpFiles.get(markdownTarget[1].toLowerCase());
    if (slug && !normalized.includes("../")) {
      return `/help/${slug}${markdownTarget[2] ?? ""}`;
    }
    return null;
  }

  const publicIndex = normalized.indexOf("public/");
  if (publicIndex >= 0) {
    return `/${normalized.slice(publicIndex + "public/".length)}`;
  }

  return null;
}

function helpImageSrc(target: string): string {
  const resolved = helpHref(target);
  if (!resolved) return "/";
  return resolved.startsWith("/")
    ? resolved
    : `/${resolved.replace(/^\.\//, "")}`;
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  return text
    .split(inlineTokenPattern)
    .filter(Boolean)
    .map((part, index) => {
      const key = `${keyPrefix}-${index}`;
      if (part.startsWith("`") && part.endsWith("`")) {
        return (
          <code
            key={key}
            className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground"
          >
            {part.slice(1, -1)}
          </code>
        );
      }
      if (part.startsWith("**") && part.endsWith("**")) {
        return (
          <strong key={key} className="font-semibold text-foreground">
            {renderInline(part.slice(2, -2), `${key}-strong`)}
          </strong>
        );
      }
      if (part.startsWith("_") && part.endsWith("_")) {
        return (
          <em key={key}>
            {renderInline(part.slice(1, -1), `${key}-emphasis`)}
          </em>
        );
      }

      const image = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(part);
      if (image) {
        return (
          <Image
            key={key}
            src={helpImageSrc(image[2])}
            alt={image[1]}
            width={1265}
            height={712}
            className="h-auto w-full rounded-lg border border-border"
          />
        );
      }

      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
      if (link) {
        const href = helpHref(link[2]);
        if (!href) {
          return (
            <Fragment key={key}>
              {renderInline(link[1], `${key}-label`)}
            </Fragment>
          );
        }
        return (
          <a
            key={key}
            href={href}
            className="font-medium text-primary underline-offset-4 hover:underline"
          >
            {renderInline(link[1], `${key}-label`)}
          </a>
        );
      }

      return <Fragment key={key}>{part}</Fragment>;
    });
}

function tableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function isTableStart(lines: string[], index: number): boolean {
  if (!lines[index]?.trim().startsWith("|")) return false;
  return /^\|(?:\s*:?-+:?\s*\|)+$/.test(lines[index + 1]?.trim() ?? "");
}

function isBlockStart(lines: string[], index: number): boolean {
  const line = lines[index]?.trim() ?? "";
  return (
    /^(?:#{1,3})\s+/.test(line) ||
    /^-\s+/.test(line) ||
    /^\d+\.\s+/.test(line) ||
    line.startsWith(">") ||
    codeFenceMatch(line) !== null ||
    /^!\[[^\]]*\]\([^)]+\)$/.test(line) ||
    isTableStart(lines, index)
  );
}

function codeFenceMatch(line: string): RegExpExecArray | null {
  return /^```(?:\s*([^`]*))?$/.exec(line.trim());
}

function collectListItems(
  lines: string[],
  start: number,
  marker: RegExp,
): { items: string[]; nextIndex: number } {
  const items: string[] = [];
  let index = start;

  while (index < lines.length && marker.test(lines[index].trim())) {
    const parts = [lines[index].trim().replace(marker, "")];
    index += 1;

    while (index < lines.length) {
      const continuation = lines[index].trim();
      if (
        !continuation ||
        marker.test(continuation) ||
        isBlockStart(lines, index)
      ) {
        break;
      }
      parts.push(continuation);
      index += 1;
    }

    items.push(parts.join(" "));
  }

  return { items, nextIndex: index };
}

export function HelpDocument({ content }: { content: string }) {
  const lines = content.trim().split("\n");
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
          <h1
            id={id}
            key={index}
            className="font-heading text-3xl font-bold tracking-tight"
          >
            {children}
          </h1>
        ) : heading[1].length === 2 ? (
          <h2
            id={id}
            key={index}
            className="scroll-mt-6 font-heading pt-5 text-xl font-semibold"
          >
            {children}
          </h2>
        ) : (
          <h3
            id={id}
            key={index}
            className="scroll-mt-6 pt-3 text-base font-semibold"
          >
            {children}
          </h3>
        ),
      );
      index += 1;
      continue;
    }

    const codeFence = codeFenceMatch(line);
    if (codeFence) {
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && lines[index].trim() !== "```") {
        codeLines.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push(
        <pre
          key={`code-${index}`}
          className="overflow-x-auto rounded-lg bg-muted p-4 text-xs leading-6 text-foreground"
        >
          <code data-language={codeFence[1]?.trim() || undefined}>
            {codeLines.join("\n")}
          </code>
        </pre>,
      );
      continue;
    }

    const standaloneImage = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(line);
    if (standaloneImage) {
      blocks.push(
        <figure key={`image-${index}`} className="overflow-hidden rounded-lg">
          <Image
            src={helpImageSrc(standaloneImage[2])}
            alt={standaloneImage[1]}
            width={1265}
            height={712}
            className="h-auto w-full rounded-lg border border-border"
          />
        </figure>,
      );
      index += 1;
      continue;
    }

    if (isTableStart(lines, index)) {
      const header = tableCells(lines[index]);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && lines[index].trim().startsWith("|")) {
        rows.push(tableCells(lines[index]));
        index += 1;
      }
      blocks.push(
        <div
          key={`table-${index}`}
          className="overflow-x-auto rounded-lg border border-border"
        >
          <table className="w-full min-w-[36rem] border-collapse text-left text-sm">
            <thead className="bg-muted/60 text-foreground">
              <tr>
                {header.map((cell, cellIndex) => (
                  <th
                    key={cellIndex}
                    className="border-b border-border px-3 py-2 font-semibold"
                  >
                    {renderInline(cell, `table-${index}-head-${cellIndex}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr
                  key={rowIndex}
                  className="border-b border-border/70 last:border-b-0"
                >
                  {row.map((cell, cellIndex) => (
                    <td
                      key={cellIndex}
                      className="align-top px-3 py-2 text-muted-foreground"
                    >
                      {renderInline(
                        cell,
                        `table-${index}-${rowIndex}-${cellIndex}`,
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    if (/^-\s+/.test(line)) {
      const { items, nextIndex } = collectListItems(lines, index, /^-\s+/);
      index = nextIndex;
      blocks.push(
        <ul
          key={`ul-${index}`}
          className="list-disc space-y-2 pl-6 text-muted-foreground"
        >
          {items.map((item, itemIndex) => (
            <li key={itemIndex} className="pl-1">
              {renderInline(item, `ul-${index}-${itemIndex}`)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\d+\.\s+/.test(line)) {
      const start = Number(/^(\d+)\./.exec(line)?.[1] ?? "1");
      const { items, nextIndex } = collectListItems(lines, index, /^\d+\.\s+/);
      index = nextIndex;
      blocks.push(
        <ol
          key={`ol-${index}`}
          start={start === 1 ? undefined : start}
          className="list-decimal space-y-2 pl-6 text-muted-foreground"
        >
          {items.map((item, itemIndex) => (
            <li key={itemIndex} className="pl-1">
              {renderInline(item, `ol-${index}-${itemIndex}`)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    if (line.startsWith(">")) {
      const quote: string[] = [];
      while (index < lines.length && lines[index].trim().startsWith(">")) {
        quote.push(lines[index].trim().replace(/^>\s?/, ""));
        index += 1;
      }
      blocks.push(
        <blockquote
          key={`quote-${index}`}
          className="space-y-2 border-l-4 border-primary/40 bg-muted/40 px-4 py-3 text-muted-foreground"
        >
          {quote.map((quoteLine, quoteIndex) => (
            <p key={quoteIndex}>
              {renderInline(quoteLine, `quote-${index}-${quoteIndex}`)}
            </p>
          ))}
        </blockquote>,
      );
      continue;
    }

    const paragraph: string[] = [];
    while (
      index < lines.length &&
      lines[index].trim() &&
      !isBlockStart(lines, index)
    ) {
      paragraph.push(lines[index].trim());
      index += 1;
    }
    blocks.push(
      <p key={`p-${index}`} className="text-muted-foreground">
        {renderInline(paragraph.join(" "), `p-${index}`)}
      </p>,
    );
  }

  return (
    <article className="space-y-5 text-sm leading-7 text-foreground">
      {blocks}
    </article>
  );
}
