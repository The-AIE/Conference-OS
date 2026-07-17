# Research: Best Practices — SEO/AEO, Performance, Landing Pages, In-App Help, Agent-Native Admin

Generated 2026-07-17 (research agent, primary sources: Google Search Central, web.dev, Vercel/Next.js docs, NNG, Anthropic, Stripe). Drives BACKLOG items F-10, F-11, F-13, F-24, F-25.

## 1. SEO + AEO for event sites

- **Event JSON-LD** (one event per URL): required `name`, ISO-8601 `startDate`/`endDate` w/ timezone, `location` (venue + street address); recommended `description`, `image` (16:9/4:3/1:1), `offers` (lowest price incl. fees, currency, availability, validFrom, url), `eventStatus`, `organizer`, `performer`, `eventAttendanceMode`. Never put the event name in `location.name`; on reschedule change only `eventStatus` + `previousStartDate`. ([Google Event doc](https://developers.google.com/search/docs/appearance/structured-data/event))
- Mark up speakers as `Person` (`sameAs` → LinkedIn) and host as `Organization` — feeds knowledge graphs + AI engines. `FAQPage` rich results are restricted now but the markup still helps answer engines. ([FAQPage](https://developers.google.com/search/docs/appearance/structured-data/faqpage))
- **AI answer engines**: ChatGPT rides Bing + favors clean H1–H3, FAQ-style direct answers; AI Overviews rewards semantic completeness; Perplexity favors fresh content + community sources. Universal: direct answer in first paragraph, question-format H2s, dated pages, schema, allow GPTBot/PerplexityBot/Google-Extended. ([Leapd](https://www.leapd.ai/blog/ai-visibility/how-chatgpt-google-ai-overviews-and-perplexity-source-information-in-2026), [Frase](https://www.frase.io/blog/what-is-answer-engine-optimization-the-complete-guide-to-getting-cited-by-ai))
- **llms.txt**: unconfirmed by any major provider; Google calls it "purely speculative" — ship it as cheap insurance, expect nothing. Vercel recommends llms.txt + `.md` endpoints as agent-readability. ([SEJ](https://www.searchenginejournal.com/google-says-llms-txt-is-purely-speculative-for-now/577576/), [Vercel KB](https://vercel.com/kb/guide/make-your-documentation-readable-by-ai-agents))
- **Archives**: keep past years live (they accrue authority) with "event ended" banners + forward links; sitemap index w/ per-year sitemaps; honest `lastmod` only ([Google sitemaps](https://developers.google.com/search/docs/crawling-indexing/sitemaps/large-sitemaps)). Never redirect an old year to the new year while search demand exists.

## 2. Core Web Vitals / Next.js on Vercel

- Thresholds at p75 mobile: **LCP ≤ 2.5s, INP ≤ 200ms, CLS ≤ 0.1**. ([web.dev](https://web.dev/articles/vitals))
- Static generation for marketing pages; **ISR with tag-based revalidation** for event/speaker/schedule pages; SSR only for true personalization; **PPR/Cache Components** for static shell + streamed dynamic holes ("tickets remaining"). ([Vercel rendering guide](https://vercel.com/blog/how-to-choose-the-best-rendering-strategy-for-your-app), [ISR](https://nextjs.org/docs/app/guides/incremental-static-regeneration), [PPR](https://vercel.com/blog/partial-prerendering-with-next-js-creating-a-new-default-rendering-model))
- Server Components by default; `"use client"` only at interactive leaves; `<Suspense>` around slow data.
- `next/image` (AVIF/WebP, `priority` on the hero, explicit dimensions), `next/font` self-hosted w/ swap. Analytics via `next/script` afterInteractive/lazyOnload — INP is where third-party JS bites.
- CI: `@next/bundle-analyzer`, dynamic-import below-fold heavy components, `optimizePackageImports`, **Lighthouse CI + budget.json per PR** (e.g., script ≤ 300KB), Vercel Speed Insights for field RUM. ([LHCI budgets](https://unlighthouse.dev/learn-lighthouse/lighthouse-ci/budgets))

## 3. Conversion-optimized ticket landing pages

From a 2,000-page study ([Digital Applied](https://www.digitalapplied.com/blog/landing-page-conversion-study-2000-pages-tested-2026)) + event-page guides ([Snoball](https://snoball.events/must-have-landing-page-elements/), [involve.me](https://www.involve.me/blog/events-landing-page-optimization)):

- Hero: event name + date/city + ONE benefit headline + ONE CTA. Static image (autoplay video −7%; stock photos −11%; single-stat hero +18%).
- Specific named social proof +22% (vs +8% bare logo strip). Sticky-bottom CTA +11%. 3+ hero CTAs −8%. Specific CTA copy ("Get tickets") beats generic by 9–14%.
- Real urgency only (tier deadlines, price-increase countdown); fake scarcity backfires. Strip nav on paid-traffic pages; match ad message to headline.
- Forms: each field past ~4 roughly halves conversion (12.4% @1 field → 3.1% @6+). Get to checkout fast; collect attendee details post-purchase. ([VentureHarbour](https://ventureharbour.com/how-form-length-impacts-conversion-rates/))
- A/B: one variable, ≥1,000 sessions/variant, 95% sig, full business cycles. Test order: headline → CTA → social proof → form length. UTMs: lowercase taxonomy, persisted through checkout, never on internal links, excluded from canonicals.

## 4. In-app help for admin consoles

- Tooltips = supplementary only; constraints/required formats live permanently on-screen as inline hints. Keyboard-accessible, concise, non-redundant. ([NNG tooltips](https://www.nngroup.com/articles/tooltip-guidelines/))
- Progressive disclosure: common settings first, "Advanced" reveals. ([NNG](https://www.nngroup.com/articles/progressive-disclosure/))
- Contextual help beats onboarding tours; escalate: inline hint → tooltip → help panel → docs link. ([NNG onboarding](https://www.nngroup.com/articles/onboarding-tutorials/))
- **Docs-as-data**: one structured source (MDX/JSON keyed by field ID) compiled three ways — UI tooltips, docs site, agent-readable markdown. One edit updates all three; no drift. ([Write the Docs](https://www.writethedocs.org/guide/docs-as-code/), [Vercel agent-readable docs](https://vercel.com/kb/guide/make-your-documentation-readable-by-ai-agents))

## 5. Agent-native admin

- Tool design ([Anthropic](https://www.anthropic.com/engineering/writing-tools-for-agents)): describe tools like onboarding a new hire; unambiguous params (`event_id` not `id`); namespaced (`events_create`, `tickets_refund`); concise/detailed response modes; actionable errors; eval suites from real multi-step workflows.
- Safety ([CSA](https://labs.cloudsecurityalliance.org/agentic/agentic-mcp-security-best-practices-v1/)): idempotency keys on every mutation; dry-run/preview for destructive ops; scoped per-agent credentials; append-only audit (agent + on-behalf-of user); approval gates for high-blast-radius actions.
- Discovery: llms.txt + markdown runbooks per admin task ("publish an event," "issue a refund") referenced from llms.txt; watch MCP registry/.well-known work — nothing is ratified yet.
- Worked examples: [Stripe agent docs](https://docs.stripe.com/agents) + [Stripe MCP](https://docs.stripe.com/mcp) (restricted keys for agents), [Vercel content negotiation via Accept: text/markdown](https://vercel.com/kb/guide/make-your-documentation-readable-by-ai-agents).
