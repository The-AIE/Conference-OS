import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import { requireAdmin } from '@/lib/auth';
import CfpManagementClient from './cfp-management-client';

interface CfpManagementPageProps {
  params: Promise<{
    slug: string;
  }>;
}

export default async function CfpManagementPage({
  params,
}: CfpManagementPageProps) {
  const { slug } = await params;
  await requireAdmin();

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, name: true },
  });

  if (!event) {
    notFound();
  }

  const submissions = await prisma.cfpSubmission.findMany({
    where: { eventId: event.id },
    include: {
      scores: {
        select: {
          id: true,
          relevance: true,
          clarity: true,
          speakerCred: true,
          overall: true,
        },
      },
    },
    orderBy: { createdAt: 'desc' },
  });

  return <CfpManagementClient slug={slug} submissions={submissions} />;
}
