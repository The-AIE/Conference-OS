/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isNextControlFlowError, parseQuery } from '@/lib/api-validation';
import { errorResponse, errorResponseFromUnknown } from '@/lib/errors';
import { HELP_GUIDES, readHelpGuide } from '@/lib/help-content';
import { extractHelpSection, getContextualHelpByFeature } from '@/lib/contextual-help';
import { getMcpCapabilityManifest } from '@/lib/mcp-server';
import { getApiSurfaceManifest } from '@/lib/api-surface';
import { buildOpenApiDocument } from '@/lib/openapi';

function publicMetadata(guide: (typeof HELP_GUIDES)[number]) {
  return {
    slug: guide.slug,
    title: guide.title,
    audience: guide.audience,
    summary: guide.summary,
  };
}

const docsQuerySchema = z.object({
  feature: z.string().optional(),
  guide: z.string().optional(),
  manifest: z.string().optional(),
});

export async function GET(request: NextRequest) {
  try {
    const parsed = parseQuery(docsQuerySchema, request);
    if (parsed instanceof Response) return parsed;
    const feature = parsed.feature;
    const slug = parsed.guide;
    const manifest = parsed.manifest;

  // Agent-consumable MCP capability manifest (issue #278 / F-25).
  if (manifest === 'mcp') {
    return NextResponse.json(getMcpCapabilityManifest(), {
      headers: {
        'Cache-Control': 'public, max-age=60',
      },
    });
  }

  // Developer OpenAPI 3.1 document (issue #724) — from live route inventory.
  if (manifest === 'openapi') {
    return NextResponse.json(buildOpenApiDocument(), {
      headers: {
        'Cache-Control': 'public, max-age=60',
        'Content-Type': 'application/json; charset=utf-8',
      },
    });
  }

  // Full HTTP surface inventory (every src/app/api route).
  if (manifest === 'api') {
    return NextResponse.json(getApiSurfaceManifest(), {
      headers: {
        'Cache-Control': 'public, max-age=60',
      },
    });
  }

  if (feature) {
    const context = getContextualHelpByFeature(feature);
    if (!context) {
      return errorResponse('ERR_API_002', { message: 'Help feature not found' });
    }

    const guide = await readHelpGuide(context.guide);
    const content = guide ? extractHelpSection(guide.content, context.section) : null;
    if (!guide || !content) {
      return errorResponse('ERR_API_002', { message: 'Help section not found' });
    }

    return NextResponse.json({
      help: {
        feature: context.feature,
        title: context.title,
        guide: context.guide,
        section: context.section,
        href: `/help/${context.guide}#${context.section}`,
        content,
      },
    });
  }

  if (!slug) {
    return NextResponse.json({
      guides: HELP_GUIDES.map((guide) => ({
        ...publicMetadata(guide),
        href: `/help/${guide.slug}`,
        apiHref: `/api/docs?guide=${guide.slug}`,
      })),
      developerApi: {
        docs: 'docs/api/README.md',
        openapiHref: '/api/docs?manifest=openapi',
        surfaceHref: '/api/docs?manifest=api',
        description:
          'Machine REST, webhooks, and HTTP inventory generated from src/lib/api-surface.ts (issue #724).',
      },
      mcpCapabilities: {
        href: '/organizer/docs',
        apiHref: '/api/docs?manifest=mcp',
        description:
          'MCP tool capability manifest generated from the live server registry.',
      },
    });
  }

  const guide = await readHelpGuide(slug);
    if (!guide) {
      return errorResponse('ERR_API_002', { message: 'Guide not found' });
    }

    return NextResponse.json({
      guide: {
        slug: guide.slug,
        title: guide.title,
        audience: guide.audience,
        summary: guide.summary,
        content: guide.content,
      },
    });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
