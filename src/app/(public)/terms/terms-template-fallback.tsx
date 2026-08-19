/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Fragment, type ReactNode } from 'react';
import {
  TERMS_TEMPLATE_SECTIONS,
  type TermsTemplateBlock,
  type TermsTemplateInline,
} from '@/lib/terms-template-content';

export interface TermsTemplateFallbackProps {
  /**
   * Organization.legalEntityName when set. Empty/null keeps the bracketed
   * `[ORGANISATION NAME]` placeholder so organizers see an explicit "not
   * filled in yet" signal before go-live.
   */
  legalEntityName?: string | null;
}

/**
 * Resolve the display form of the seller-of-record name in the in-repo terms
 * template. Exported for unit tests — pure string logic, no DB.
 */
export function resolveOrganisationNameDisplay(
  legalEntityName?: string | null
): { kind: 'value'; value: string } | { kind: 'placeholder' } {
  const trimmed = legalEntityName?.trim() ?? '';
  if (trimmed.length > 0) {
    return { kind: 'value', value: trimmed };
  }
  return { kind: 'placeholder' };
}

function renderInline(
  part: TermsTemplateInline,
  orgNode: ReactNode,
  key: number
): ReactNode {
  if (typeof part === 'string') {
    return <Fragment key={key}>{part}</Fragment>;
  }
  switch (part.t) {
    case 'org':
      return <Fragment key={key}>{orgNode}</Fragment>;
    case 'code':
      return <code key={key}>{part.v}</code>;
    case 'em':
      return <em key={key}>{part.v}</em>;
    case 'strong':
      return <strong key={key}>{part.v}</strong>;
    case 'link':
      return (
        <a key={key} href={part.href}>
          {part.v}
        </a>
      );
  }
}

function renderBlock(block: TermsTemplateBlock, orgNode: ReactNode, key: number) {
  if (block.t === 'p') {
    return <p key={key}>{block.c.map((part, i) => renderInline(part, orgNode, i))}</p>;
  }
  return (
    <ul key={key}>
      {block.items.map((item, i) => (
        <li key={i}>{item.map((part, j) => renderInline(part, orgNode, j))}</li>
      ))}
    </ul>
  );
}

/** In-repo template only — never rendered when a published override exists. */
export function TermsTemplateFallback({
  legalEntityName,
}: TermsTemplateFallbackProps) {
  const orgName = resolveOrganisationNameDisplay(legalEntityName);
  const organisationNameNode =
    orgName.kind === 'value' ? (
      orgName.value
    ) : (
      <code>[ORGANISATION NAME]</code>
    );

  return (
    <>
      {TERMS_TEMPLATE_SECTIONS.map((section) => (
        <Fragment key={section.heading}>
          <h2>{section.heading}</h2>
          {section.blocks.map((block, i) =>
            renderBlock(block, organisationNameNode, i)
          )}
        </Fragment>
      ))}
    </>
  );
}
