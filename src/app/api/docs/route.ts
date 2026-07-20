/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { HELP_GUIDES, readHelpGuide } from '@/lib/help-content';

function publicMetadata(guide: (typeof HELP_GUIDES)[number]) {
  return {
    slug: guide.slug,
    title: guide.title,
    audience: guide.audience,
    summary: guide.summary,
  };
}

export async function GET(request: NextRequest) {
  const slug = request.nextUrl.searchParams.get('guide');

  if (!slug) {
    return NextResponse.json({
      guides: HELP_GUIDES.map((guide) => ({
        ...publicMetadata(guide),
        href: `/help/${guide.slug}`,
        apiHref: `/api/docs?guide=${guide.slug}`,
      })),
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
