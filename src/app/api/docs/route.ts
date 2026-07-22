/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { HELP_GUIDES, readHelpGuide } from '@/lib/help-content';
import { extractHelpSection, getContextualHelpByFeature } from '@/lib/contextual-help';
import { getMcpCapabilityManifest } from '@/lib/mcp-server';

function publicMetadata(guide: (typeof HELP_GUIDES)[number]) {
  return {
    slug: guide.slug,
    title: guide.title,
    audience: guide.audience,
    summary: guide.summary,
  };
}

export async function GET(request: NextRequest) {
  const feature = request.nextUrl.searchParams.get('feature');
  const slug = request.nextUrl.searchParams.get('guide');
  const manifest = request.nextUrl.searchParams.get('manifest');

  // Agent-consumable MCP capability manifest (issue #278 / F-25).
  if (manifest === 'mcp') {
    return NextResponse.json(getMcpCapabilityManifest(), {
      headers: {
        'Cache-Control': 'public, max-age=60',
      },
    });
  }

  if (feature) {
    const context = getContextualHelpByFeature(feature);
    if (!context) {
      return NextResponse.json({ error: 'Help feature not found' }, { status: 404 });
    }

    const guide = await readHelpGuide(context.guide);
    const content = guide ? extractHelpSection(guide.content, context.section) : null;
    if (!guide || !content) {
      return NextResponse.json({ error: 'Help section not found' }, { status: 404 });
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
    return NextResponse.json({ error: 'Guide not found' }, { status: 404 });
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
}
