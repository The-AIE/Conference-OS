import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  console.log('🌱 Seeding All Things AI 2026 conference...');

  // Clean up in reverse dependency order
  await prisma.supportMessage.deleteMany();
  await prisma.supportChat.deleteMany();
  await prisma.faqItem.deleteMany();
  await prisma.virtualRegistration.deleteMany();
  await prisma.virtualSession.deleteMany();
  await prisma.espSync.deleteMany();
  await prisma.promoterReport.deleteMany();
  await prisma.cfpScore.deleteMany();
  await prisma.speakerComm.deleteMany();
  await prisma.cfpSubmission.deleteMany();
  await prisma.registration.deleteMany();
  await prisma.discountCode.deleteMany();
  await prisma.scholarshipApplication.deleteMany();
  await prisma.eventSponsor.deleteMany();
  await prisma.sponsor.deleteMany();
  await prisma.sponsorTier.deleteMany();
  await prisma.session.deleteMany();
  await prisma.ticketType.deleteMany();
  await prisma.track.deleteMany();
  await prisma.apiKey.deleteMany();
  await prisma.eventPolicy.deleteMany();
  await prisma.event.deleteMany();
  await prisma.room.deleteMany();
  await prisma.venue.deleteMany();

  // ─── VENUE ──────────────────────────────────────────────
  const venue = await prisma.venue.create({
    data: {
      name: 'Austin Convention Center',
      address: '500 E Cesar Chavez St',
      city: 'Austin',
      state: 'TX',
      zip: '78701',
      country: 'US',
      website: 'https://austinconventioncenter.com',
      mapUrl: 'https://maps.google.com/?q=Austin+Convention+Center',
      parkingInfo: 'Garage parking available at $20/day. Enter from 2nd Street. EV charging stations available on Level 2.',
      accessibilityInfo: 'Fully wheelchair accessible. Elevators on every floor. ASL interpreters available on request. Service animals welcome.',
      wifiNetwork: 'AllThingsAI-2026',
      wifiPassword: 'AI@Austin2026!',
      emergencyContact: 'Security: (512) 555-0911',
    },
  });

  // ─── ROOMS ──────────────────────────────────────────────
  const mainHall = await prisma.room.create({
    data: {
      venueId: venue.id,
      name: 'Main Hall',
      capacity: 500,
      softCapacity: 450,
      roomType: 'MAIN_STAGE',
      floor: '1',
      building: 'Convention Center',
      avEquipment: { projector: true, microphone: true, livestream: true, stageMonitors: true },
      accessibleEntrance: true,
      notes: 'Full stage with LED backdrop. Green room access via backstage door.',
    },
  });

  const breakoutA = await prisma.room.create({
    data: {
      venueId: venue.id,
      name: 'Breakout A - Zilker Room',
      capacity: 80,
      softCapacity: 70,
      roomType: 'BREAKOUT',
      floor: '2',
      avEquipment: { projector: true, microphone: true, whiteboard: true },
      accessibleEntrance: true,
    },
  });

  const breakoutB = await prisma.room.create({
    data: {
      venueId: venue.id,
      name: 'Breakout B - Barton Room',
      capacity: 80,
      softCapacity: 70,
      roomType: 'BREAKOUT',
      floor: '2',
      avEquipment: { projector: true, microphone: true, whiteboard: true },
      accessibleEntrance: true,
    },
  });

  const workshopLab = await prisma.room.create({
    data: {
      venueId: venue.id,
      name: 'Workshop Lab',
      capacity: 40,
      softCapacity: 35,
      roomType: 'WORKSHOP',
      floor: '3',
      avEquipment: { projector: true, microphone: true, laptopStations: true, powerStrips: true },
      accessibleEntrance: true,
      notes: 'Tables arranged in pairs. Power at every seat.',
    },
  });

  const expoHall = await prisma.room.create({
    data: {
      venueId: venue.id,
      name: 'Expo Hall',
      capacity: 200,
      roomType: 'EXPO',
      floor: '1',
      avEquipment: { speakers: true, boothPower: true },
      accessibleEntrance: true,
      notes: 'Open floor plan. 30 booth spaces available.',
    },
  });

  // ─── EVENT ──────────────────────────────────────────────
  const event = await prisma.event.create({
    data: {
      name: 'All Things AI 2026',
      slug: 'all-things-ai-2026',
      description: 'The premier conference for AI practitioners, business leaders, and builders. Two days of keynotes, deep-dive sessions, hands-on workshops, and community.',
      startDate: new Date('2026-09-15T08:00:00-05:00'),
      endDate: new Date('2026-09-16T18:00:00-05:00'),
      venueId: venue.id,
      status: 'PUBLISHED',
      totalCapacity: 500,
      hashtag: '#AllThingsAI2026',
      websiteUrl: 'https://allthingsai.org',
      xHandle: '@AllThingsAI_',
      linkedinUrl: 'https://linkedin.com/company/allthingsai',
      cfpOpen: true,
      cfpCloseDate: new Date('2026-07-31T23:59:59-05:00'),
      scholarshipOpen: true,
      ticketSaleOpen: true,
      agentEnabled: true,
      agentName: 'Aiden',
      agentContext: 'All Things AI 2026 is held Sept 15-16 in Austin, TX at the Austin Convention Center. It features keynotes, breakout sessions, hands-on workshops, and an expo hall. Meals (breakfast + lunch) are included. The event is organized by The AIE Network. Contact info@allthingsai.org for help.',
      eventFormat: 'IN_PERSON',
      codeOfConduct: 'We are dedicated to providing a harassment-free conference experience for everyone. We do not tolerate harassment of conference participants in any form.',
      refundPolicy: 'Full refund up to 30 days before the event. 50% refund 15-30 days before. No refunds within 14 days.',
      privacyPolicy: 'Your personal data is used solely for event management and communication. We do not sell your information.',
      espProvider: 'BEEHIIV',
      espEnabled: true,
      espListId: 'pub_allthingsai',
    },
  });

  // ─── TRACKS ─────────────────────────────────────────────
  const trackEng = await prisma.track.create({
    data: {
      eventId: event.id,
      roomId: mainHall.id,
      name: 'AI Engineering',
      description: 'Technical deep dives into AI infrastructure, models, and deployment',
      color: '#3B82F6',
    },
  });

  const trackBiz = await prisma.track.create({
    data: {
      eventId: event.id,
      roomId: breakoutA.id,
      name: 'AI for Business',
      description: 'Strategy, ROI, adoption, and organizational transformation',
      color: '#10B981',
    },
  });

  const trackWorkshop = await prisma.track.create({
    data: {
      eventId: event.id,
      roomId: workshopLab.id,
      name: 'Hands-On Workshops',
      description: 'Interactive coding sessions and hands-on labs',
      color: '#F59E0B',
    },
  });

  // ─── TICKET TYPES ──────────────────────────────────────
  const earlyBird = await prisma.ticketType.create({
    data: {
      eventId: event.id,
      name: 'Early Bird',
      description: 'Limited early bird pricing — full conference access',
      price: 19900,
      quantity: 100,
      sold: 67,
      saleStartsAt: new Date('2026-04-01'),
      saleEndsAt: new Date('2026-06-30'),
    },
  });

  const general = await prisma.ticketType.create({
    data: {
      eventId: event.id,
      name: 'General Admission',
      description: 'Full conference access — all sessions, expo, and meals',
      price: 29900,
      quantity: 200,
      sold: 42,
      saleStartsAt: new Date('2026-04-01'),
      saleEndsAt: new Date('2026-09-14'),
    },
  });

  const vip = await prisma.ticketType.create({
    data: {
      eventId: event.id,
      name: 'VIP',
      description: 'Front-row keynote seating, speaker dinner, VIP lounge',
      price: 49900,
      quantity: 50,
      sold: 12,
      saleStartsAt: new Date('2026-04-01'),
      saleEndsAt: new Date('2026-09-14'),
    },
  });

  const virtual = await prisma.ticketType.create({
    data: {
      eventId: event.id,
      name: 'Virtual Pass',
      description: 'Livestream access to all Main Hall sessions + recordings',
      price: 4900,
      quantity: 500,
      sold: 89,
      isVirtual: true,
      saleStartsAt: new Date('2026-04-01'),
      saleEndsAt: new Date('2026-09-16'),
    },
  });

  // ─── SESSIONS (Day 1: Sept 15) ─────────────────────────
  const day1 = '2026-09-15';
  const day2 = '2026-09-16';

  const sessions = await Promise.all([
    // Day 1 Keynote
    prisma.session.create({
      data: {
        eventId: event.id, trackId: trackEng.id, roomId: mainHall.id,
        title: 'The Future of AI Agents',
        description: 'How autonomous AI agents are reshaping software, business, and society — and what builders need to know.',
        speakerName: 'Dr. Sarah Chen',
        speakerBio: 'VP of Research at Anthropic. Previously led Google DeepMind\'s agent systems team. Author of "Agentic AI" (O\'Reilly, 2025).',
        sessionType: 'KEYNOTE', isPublished: true,
        startTime: new Date(`${day1}T09:00:00-05:00`),
        endTime: new Date(`${day1}T10:00:00-05:00`),
      },
    }),
    // Day 1 Engineering talks
    prisma.session.create({
      data: {
        eventId: event.id, trackId: trackEng.id, roomId: mainHall.id,
        title: 'Building Production RAG Systems',
        description: 'Architecture patterns, chunking strategies, and retrieval optimization for enterprise RAG.',
        speakerName: 'Marcus Rivera',
        speakerBio: 'Principal Engineer at Pinecone. Built RAG systems processing 10B+ queries/month.',
        sessionType: 'TALK', isPublished: true,
        startTime: new Date(`${day1}T10:30:00-05:00`),
        endTime: new Date(`${day1}T11:15:00-05:00`),
      },
    }),
    prisma.session.create({
      data: {
        eventId: event.id, trackId: trackEng.id, roomId: mainHall.id,
        title: 'Fine-tuning LLMs on Enterprise Data',
        description: 'Practical approaches to fine-tuning: when, why, and how to adapt foundation models to your domain.',
        speakerName: 'Dr. Priya Patel',
        speakerBio: 'Head of ML at Databricks. Led development of Mosaic ML fine-tuning platform.',
        sessionType: 'TALK', isPublished: true,
        startTime: new Date(`${day1}T11:30:00-05:00`),
        endTime: new Date(`${day1}T12:15:00-05:00`),
      },
    }),
    // Day 1 Business talks
    prisma.session.create({
      data: {
        eventId: event.id, trackId: trackBiz.id, roomId: breakoutA.id,
        title: 'AI Strategy for the C-Suite',
        description: 'Frameworks for building an AI strategy that aligns with business objectives and delivers measurable ROI.',
        speakerName: 'James Morrison',
        speakerBio: 'Managing Director at McKinsey Digital. Advises Fortune 500 CEOs on AI transformation.',
        sessionType: 'TALK', isPublished: true,
        startTime: new Date(`${day1}T10:30:00-05:00`),
        endTime: new Date(`${day1}T11:15:00-05:00`),
      },
    }),
    prisma.session.create({
      data: {
        eventId: event.id, trackId: trackBiz.id, roomId: breakoutA.id,
        title: 'Measuring AI ROI',
        description: 'Beyond hype: concrete metrics and measurement frameworks for proving AI value to stakeholders.',
        speakerName: 'Amanda Brooks',
        speakerBio: 'CFO at Scale AI. Previously led analytics at Salesforce.',
        sessionType: 'TALK', isPublished: true,
        startTime: new Date(`${day1}T11:30:00-05:00`),
        endTime: new Date(`${day1}T12:15:00-05:00`),
      },
    }),
    // Day 1 Lunch
    prisma.session.create({
      data: {
        eventId: event.id, roomId: expoHall.id,
        title: 'Lunch & Expo Hall',
        description: 'Catered lunch in the Expo Hall. Visit sponsor booths and demos.',
        sessionType: 'LUNCH', isPublished: true,
        startTime: new Date(`${day1}T12:15:00-05:00`),
        endTime: new Date(`${day1}T13:30:00-05:00`),
      },
    }),
    // Day 1 Workshop
    prisma.session.create({
      data: {
        eventId: event.id, trackId: trackWorkshop.id, roomId: workshopLab.id,
        title: 'Hands-On: Building AI Agents with Claude',
        description: 'Build a working AI agent from scratch using Anthropic\'s Claude API, tool use, and the agent loop pattern. Laptops required.',
        speakerName: 'Elena Vasquez',
        speakerBio: 'Developer Advocate at Anthropic. Previously a senior engineer at Stripe.',
        sessionType: 'WORKSHOP', isPublished: true, capacityOverride: 40,
        startTime: new Date(`${day1}T14:00:00-05:00`),
        endTime: new Date(`${day1}T16:00:00-05:00`),
      },
    }),
    // Day 2 Keynote
    prisma.session.create({
      data: {
        eventId: event.id, trackId: trackEng.id, roomId: mainHall.id,
        title: 'Responsible AI at Scale',
        description: 'What it really takes to deploy AI responsibly in production — from safety testing to governance.',
        speakerName: 'James Park',
        speakerBio: 'Chief AI Officer at Microsoft. Leads responsible AI practices across Azure, Copilot, and 365.',
        sessionType: 'KEYNOTE', isPublished: true,
        startTime: new Date(`${day2}T09:00:00-05:00`),
        endTime: new Date(`${day2}T10:00:00-05:00`),
      },
    }),
    // Day 2 talks
    prisma.session.create({
      data: {
        eventId: event.id, trackId: trackEng.id, roomId: breakoutB.id,
        title: 'Vector Databases Deep Dive',
        description: 'Benchmarks, architecture decisions, and lessons learned running vector search at scale.',
        speakerName: 'Chris Wu',
        speakerBio: 'Co-founder & CTO of Weaviate. Built vector infrastructure serving 50K+ deployments.',
        sessionType: 'TALK', isPublished: true,
        startTime: new Date(`${day2}T10:30:00-05:00`),
        endTime: new Date(`${day2}T11:15:00-05:00`),
      },
    }),
    prisma.session.create({
      data: {
        eventId: event.id, trackId: trackBiz.id, roomId: breakoutA.id,
        title: 'AI-Powered Customer Experience',
        description: 'Case studies from companies that transformed customer support, sales, and engagement with AI.',
        speakerName: 'Rachel Torres',
        speakerBio: 'VP of CX at Zendesk. Led their AI-first customer service transformation.',
        sessionType: 'TALK', isPublished: true,
        startTime: new Date(`${day2}T10:30:00-05:00`),
        endTime: new Date(`${day2}T11:15:00-05:00`),
      },
    }),
    // Day 2 panel
    prisma.session.create({
      data: {
        eventId: event.id, trackId: trackBiz.id, roomId: mainHall.id,
        title: 'The AI Startup Landscape',
        description: 'VCs and founders discuss what\'s working, what\'s overhyped, and where the next wave is heading.',
        speakerName: 'Panel: Sarah Guo, Elad Gil, Emad Mostaque',
        speakerBio: 'Sarah Guo (Conviction), Elad Gil (angel investor), Emad Mostaque (entrepreneur). Moderated by Mark Hinkle.',
        sessionType: 'PANEL', isPublished: true,
        startTime: new Date(`${day2}T14:00:00-05:00`),
        endTime: new Date(`${day2}T15:00:00-05:00`),
      },
    }),
    // Day 2 lightning talks
    prisma.session.create({
      data: {
        eventId: event.id, roomId: mainHall.id,
        title: 'Lightning Talks',
        description: '10 speakers, 5 minutes each. The most exciting ideas in AI, rapid-fire.',
        sessionType: 'LIGHTNING', isPublished: true,
        startTime: new Date(`${day2}T15:30:00-05:00`),
        endTime: new Date(`${day2}T16:30:00-05:00`),
      },
    }),
  ]);

  // ─── SPONSOR TIERS ─────────────────────────────────────
  const platinum = await prisma.sponsorTier.create({
    data: {
      name: 'Platinum', price: 2500000, logoSize: 'large',
      benefits: { booth: true, keynoteSlot: true, tickets: 10, logoOnStage: true, emailBlast: true },
      maxSponsors: 5, boothIncluded: true, ticketsIncluded: 10, displayOrder: 1,
    },
  });

  const gold = await prisma.sponsorTier.create({
    data: {
      name: 'Gold', price: 1000000, logoSize: 'medium',
      benefits: { booth: true, tickets: 5, logoOnScreen: true },
      maxSponsors: 10, boothIncluded: true, ticketsIncluded: 5, displayOrder: 2,
    },
  });

  const silver = await prisma.sponsorTier.create({
    data: {
      name: 'Silver', price: 500000, logoSize: 'small',
      benefits: { tickets: 2, logoOnWebsite: true },
      maxSponsors: 20, boothIncluded: false, ticketsIncluded: 2, displayOrder: 3,
    },
  });

  // ─── SPONSORS ──────────────────────────────────────────
  const openai = await prisma.sponsor.create({
    data: {
      companyName: 'OpenAI', website: 'https://openai.com',
      logoUrl: 'https://upload.wikimedia.org/wikipedia/commons/4/4d/OpenAI_Logo.svg',
      description: 'AI research and deployment company',
      contactName: 'Dana Li', contactEmail: 'events@openai.com',
    },
  });

  const anthropic = await prisma.sponsor.create({
    data: {
      companyName: 'Anthropic', website: 'https://anthropic.com',
      logoUrl: 'https://upload.wikimedia.org/wikipedia/commons/7/78/Anthropic_logo.svg',
      description: 'AI safety company building reliable AI systems',
      contactName: 'Tom Nguyen', contactEmail: 'partnerships@anthropic.com',
    },
  });

  const databricks = await prisma.sponsor.create({
    data: {
      companyName: 'Databricks', website: 'https://databricks.com',
      logoUrl: 'https://upload.wikimedia.org/wikipedia/commons/6/63/Databricks_Logo.png',
      description: 'Data and AI platform',
      contactName: 'Nina Patel', contactEmail: 'events@databricks.com',
    },
  });

  // ─── EVENT SPONSORS ────────────────────────────────────
  await prisma.eventSponsor.createMany({
    data: [
      { eventId: event.id, sponsorId: openai.id, tierId: platinum.id, boothNumber: 'A-1', paid: true },
      { eventId: event.id, sponsorId: anthropic.id, tierId: gold.id, boothNumber: 'B-1', paid: true },
      { eventId: event.id, sponsorId: databricks.id, tierId: silver.id, paid: true },
    ],
  });

  // ─── DISCOUNT CODES ────────────────────────────────────
  await prisma.discountCode.createMany({
    data: [
      { eventId: event.id, code: 'EARLYBIRD20', discountPercent: 20, maxUses: 50, uses: 35, expiresAt: new Date('2026-06-30') },
      { eventId: event.id, code: 'SPEAKER100', discountPercent: 100, maxUses: 20, uses: 8, isScholarship: true },
      { eventId: event.id, code: 'SPONSOR50', discountPercent: 50, maxUses: 100, uses: 0, expiresAt: new Date('2026-09-16') },
    ],
  });

  // ─── CFP SUBMISSIONS ──────────────────────────────────
  await prisma.cfpSubmission.createMany({
    data: [
      {
        eventId: event.id, firstName: 'Raj', lastName: 'Patel', email: 'raj@mlstartup.com',
        bio: 'ML researcher with 10 years experience in distributed systems.',
        talkTitle: 'Scaling LLM Fine-tuning with Distributed Training', talkAbstract: 'Deep dive into distributed training techniques for large language models at enterprise scale.',
        talkFormat: 'SESSION', talkLevel: 'ADVANCED', trackPreference: 'AI Engineering', status: 'ACCEPTED',
      },
      {
        eventId: event.id, firstName: 'Sophie', lastName: 'Turner', email: 'sophie@consulting.com',
        bio: 'Strategy consultant specializing in AI adoption for startups.',
        talkTitle: 'AI Adoption Roadmap for Startups', talkAbstract: 'Practical guide for early-stage companies integrating AI into products without breaking the bank.',
        talkFormat: 'SESSION', talkLevel: 'BEGINNER', trackPreference: 'AI for Business', status: 'ACCEPTED',
      },
      {
        eventId: event.id, firstName: 'Wei', lastName: 'Liu', email: 'w.liu@university.edu',
        bio: 'Professor of Computer Science focusing on computer vision.',
        talkTitle: 'Vision Transformers in Medical Imaging', talkAbstract: 'Exploring ViT architectures and their applications in healthcare diagnostics.',
        talkFormat: 'SESSION', talkLevel: 'ADVANCED', trackPreference: 'AI Engineering', status: 'UNDER_REVIEW',
      },
      {
        eventId: event.id, firstName: 'Amanda', lastName: 'Jackson', email: 'a.jackson@ethicslab.org',
        bio: 'AI Ethics researcher and author.',
        talkTitle: 'Measuring AI Fairness in Production', talkAbstract: 'Tools, metrics, and organizational practices for ensuring fairness in deployed AI systems.',
        talkFormat: 'SESSION', talkLevel: 'INTERMEDIATE', trackPreference: 'AI for Business', status: 'SUBMITTED',
      },
      {
        eventId: event.id, firstName: 'Tom', lastName: 'Roberts', email: 'tom@securityresearch.io',
        bio: 'Security researcher specializing in LLM vulnerabilities.',
        talkTitle: 'Prompt Injection: Attacks and Defenses', talkAbstract: 'A security engineer\'s guide to hardening LLM-powered applications against prompt injection.',
        talkFormat: 'LIGHTNING', talkLevel: 'INTERMEDIATE', trackPreference: 'AI Engineering', status: 'SUBMITTED',
      },
    ],
  });

  // ─── SCHOLARSHIP APPLICATIONS ──────────────────────────
  await prisma.scholarshipApplication.createMany({
    data: [
      {
        eventId: event.id, firstName: 'Jessica', lastName: 'Martinez', email: 'jessica.m@student.edu',
        category: 'STUDENT', careerSituation: 'Final year CS student at UT Austin',
        whyAttending: 'I\'m writing my thesis on AI agents and want to learn from practitioners.',
        status: 'APPROVED',
      },
      {
        eventId: event.id, firstName: 'Ahmed', lastName: 'Hassan', email: 'ahmed@nonprofit.org',
        category: 'NONPROFIT_PARTNER', careerSituation: 'Program Director at AI for Social Good',
        whyAttending: 'Our nonprofit uses AI to improve education access in underserved communities. This conference will help us stay current.',
        status: 'APPROVED',
      },
      {
        eventId: event.id, firstName: 'Maria', lastName: 'Silva', email: 'maria.s@bootcamp.io',
        category: 'CAREER_TRANSITION', careerSituation: 'Former teacher transitioning to ML engineering via bootcamp',
        whyAttending: 'I\'m pivoting my career to AI/ML and can\'t afford the ticket on a bootcamp budget.',
        status: 'PENDING',
      },
      {
        eventId: event.id, firstName: 'Kevin', lastName: 'Wong', email: 'kevin.w@veteran.org',
        category: 'VETERAN', careerSituation: 'US Army veteran now studying AI at Georgia Tech',
        whyAttending: 'The hands-on workshops would accelerate my transition from military to tech.',
        status: 'DENIED', reviewNotes: 'Strong candidate but scholarship fund exhausted for this category.',
      },
    ],
  });

  // ─── REGISTRATIONS ─────────────────────────────────────
  const attendees = [
    { first: 'John', last: 'Smith', email: 'john.smith@bigcorp.com', org: 'BigCorp', job: 'VP Engineering', ticket: general, status: 'CHECKED_IN' as const, checkIn: new Date(`${day1}T08:30:00-05:00`) },
    { first: 'Rachel', last: 'Green', email: 'rachel.g@techco.com', org: 'TechCo', job: 'CTO', ticket: vip, status: 'CHECKED_IN' as const, checkIn: new Date(`${day1}T08:15:00-05:00`) },
    { first: 'David', last: 'Kim', email: 'david.kim@startup.io', org: 'LaunchPad AI', job: 'Founder', ticket: general, status: 'CONFIRMED' as const, checkIn: null },
    { first: 'Lisa', last: 'Anderson', email: 'lisa.a@enterprise.com', org: 'Enterprise Inc', job: 'Director of AI', ticket: vip, status: 'CHECKED_IN' as const, checkIn: new Date(`${day1}T08:45:00-05:00`) },
    { first: 'Marcus', last: 'Brown', email: 'marcus.b@research.org', org: 'AI Research Lab', job: 'Research Scientist', ticket: earlyBird, status: 'CONFIRMED' as const, checkIn: null },
    { first: 'Sofia', last: 'Rodriguez', email: 'sofia.r@edu.com', org: 'State University', job: 'PhD Candidate', ticket: earlyBird, status: 'CONFIRMED' as const, checkIn: null },
    { first: 'James', last: 'Wilson', email: 'james.w@fortune500.com', org: 'MegaCorp', job: 'Chief Data Officer', ticket: vip, status: 'CONFIRMED' as const, checkIn: null },
    { first: 'Emma', last: 'Thompson', email: 'emma.t@devshop.io', org: 'DevShop', job: 'Senior ML Engineer', ticket: general, status: 'CHECKED_IN' as const, checkIn: new Date(`${day1}T09:00:00-05:00`) },
    { first: 'Christopher', last: 'Lee', email: 'chris.l@company.org', org: 'Company Org', job: 'Product Manager', ticket: general, status: 'CANCELLED' as const, checkIn: null },
    { first: 'Natalie', last: 'Jackson', email: 'natalie.j@bigtech.com', org: 'BigTech', job: 'AI Platform Lead', ticket: vip, status: 'CHECKED_IN' as const, checkIn: new Date(`${day1}T08:20:00-05:00`) },
  ];

  for (const a of attendees) {
    await prisma.registration.create({
      data: {
        eventId: event.id,
        ticketTypeId: a.ticket.id,
        clerkUserId: `user_seed_${a.email.replace(/[@.]/g, '_')}`,
        firstName: a.first,
        lastName: a.last,
        email: a.email,
        organization: a.org,
        jobTitle: a.job,
        status: a.status,
        checkInAt: a.checkIn,
      },
    });
  }

  // ─── FAQ ITEMS ─────────────────────────────────────────
  await prisma.faqItem.createMany({
    data: [
      { eventId: event.id, question: 'Is parking available?', answer: 'Yes — the Austin Convention Center garage is $20/day. Enter from 2nd Street. EV charging available on Level 2. We also recommend ride-share; the venue is well-served by Uber/Lyft.', category: 'Venue', displayOrder: 1 },
      { eventId: event.id, question: 'What is the WiFi password?', answer: 'Network: AllThingsAI-2026, Password: AI@Austin2026! — available throughout the venue.', category: 'Venue', displayOrder: 2 },
      { eventId: event.id, question: 'Are meals included?', answer: 'Yes. Continental breakfast and catered lunch are included both days for all in-person ticket holders. VIP ticket holders also receive access to the speaker dinner on Sept 15.', category: 'Food', displayOrder: 3 },
      { eventId: event.id, question: 'What is the dress code?', answer: 'Smart casual. Austin in September is warm (80-90°F), so dress comfortably. The venue is air conditioned.', category: 'General', displayOrder: 4 },
      { eventId: event.id, question: 'Will sessions be recorded?', answer: 'Yes. All Main Hall sessions (keynotes, panels, lightning talks) will be recorded and available to all registered attendees within one week. Breakout sessions are not recorded.', category: 'Sessions', displayOrder: 5 },
      { eventId: event.id, question: 'What accessibility services are available?', answer: 'The venue is fully wheelchair accessible with elevators on every floor. ASL interpreters are available on request — please note this during registration. Service animals are welcome.', category: 'Accessibility', displayOrder: 6 },
    ],
  });

  // ─── SUPPORT CHAT ──────────────────────────────────────
  const chat = await prisma.supportChat.create({
    data: {
      eventId: event.id,
      visitorEmail: 'curious.visitor@example.com',
      visitorName: 'Alex',
      topic: 'Parking',
    },
  });

  await prisma.supportMessage.createMany({
    data: [
      { chatId: chat.id, role: 'USER', content: 'Hi! Is there parking at the venue?' },
      { chatId: chat.id, role: 'ASSISTANT', content: 'Hi Alex! Yes, the Austin Convention Center has a parking garage available at $20/day. Enter from 2nd Street. There are also EV charging stations on Level 2. If you prefer ride-share, the venue is very accessible by Uber and Lyft. Anything else I can help with?' },
      { chatId: chat.id, role: 'USER', content: 'That\'s perfect, thanks!' },
    ],
  });

  console.log('✅ Seed complete!');
  console.log('   Event: All Things AI 2026 (slug: all-things-ai-2026)');
  console.log('   Venue: Austin Convention Center (5 rooms)');
  console.log('   3 tracks, 4 ticket types, 12 sessions');
  console.log('   3 sponsors, 5 CFP submissions, 4 scholarship apps');
  console.log('   10 registrations, 3 discount codes, 6 FAQs');
}

main()
  .catch((e) => {
    console.error('Seed failed:', e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
