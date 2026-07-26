/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { createServer } from 'node:http';
import {
  expect,
  test,
  type BrowserContext,
  type Page,
  type Response as PlaywrightResponse,
} from '@playwright/test';

const CRAWL_CONCURRENCY = 4;
// Raised after speaker share kit (#58/#429) + per-session schedule detail URLs:
// seed data alone (2026 archive sessions × share kits + 2027) exceeds 250.
// Cap remains fail-closed; raise again only with a reviewed page-count audit.
const MAX_PAGES = 600;
// Sample a few instances per route *template* rather than exhaustively
// enumerating every dynamic id. Crawling every speaker share kit (etc.)
// exercises the same server-rendered path and previously blew the crawl's
// time budget ("Test ended" mid-navigation — not HTTP failures). Distinct
// shapes are always crawled; only redundant instances within a shape are
// capped. Raise only with a reviewed runtime/coverage audit (#641).
const MAX_INSTANCES_PER_ROUTE_SHAPE = 3;
const NAVIGATION_TIMEOUT_MS = 15_000;
const HYDRATION_SETTLE_MS = 100;
const MAX_SITEMAP_BYTES = 512 * 1024;
const MAX_SITEMAP_LOCS = 250;
const MAX_ANCHORS_PER_PAGE = 750;
const MAX_IDENTIFIERS_PER_PAGE = 2_000;
const MAX_DISCOVERED_LINKS = 25_000;
const MAX_DISCOVERED_FRAGMENTS = 10_000;

/** Prisma cuid / cuid-like opaque ids (and long mixed tokens). */
const CUID_LIKE_SEGMENT = /^c[a-z0-9]{24,}$/i;
const UUID_SEGMENT =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** Long opaque tokens (nanoid / base62 / hex hashes) that are not human slugs. */
const OPAQUE_TOKEN_SEGMENT = /^(?=.*\d)(?=.*[a-z])[a-z0-9_-]{20,}$/i;

const ASSET_EXTENSION =
  /\.(?:avif|bmp|css|csv|docx?|eot|gif|ico|jpe?g|js|json|map|mp3|mp4|pdf|png|svg|txt|webmanifest|webp|woff2?|xml|zip)$/i;
const IGNORED_PATH_PREFIXES = ['/api', '/_next', '/assets', '/static'];
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

interface CrawlTarget {
  documentUrl: string;
  fragment?: string;
}

interface DiscoveredLink extends CrawlTarget {
  sourceUrl: string;
}

interface CrawlResult {
  documentUrl: string;
  finalUrl: string;
  status: number | null;
  identifiers: string[];
  links: DiscoveredLink[];
  error?: string;
}

interface DiscoveryCounts {
  links: number;
  fragments: number;
}

interface DocumentFailureClassification {
  brokenDocuments: string[];
  transientDocuments: string[];
}

function requireSafeRuntimeOrigin(baseURL: string | undefined) {
  if (!baseURL) {
    throw new Error('BASE_URL must be a credential-free loopback HTTP URL with an explicit port');
  }

  let parsed: URL;
  try {
    parsed = new URL(baseURL);
  } catch {
    throw new Error('BASE_URL must be a valid loopback HTTP URL with an explicit port');
  }

  if (
    parsed.protocol !== 'http:' ||
    !LOOPBACK_HOSTNAMES.has(parsed.hostname) ||
    !parsed.port ||
    parsed.username ||
    parsed.password
  ) {
    throw new Error(
      'BASE_URL must use credential-free http://localhost, http://127.0.0.1, or http://[::1] with an explicit port',
    );
  }

  return parsed.origin;
}

function isIgnoredPath(pathname: string) {
  if (ASSET_EXTENSION.test(pathname)) return true;

  return IGNORED_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

/**
 * True when a path segment is a runtime identifier (cuid, UUID, number, long
 * opaque token) rather than a static route word or human-readable slug.
 * Used only for route-shape sampling — not for access control.
 */
function isDynamicPathSegment(segment: string): boolean {
  if (!segment) return false;
  if (/^\d+$/.test(segment)) return true;
  if (UUID_SEGMENT.test(segment)) return true;
  if (CUID_LIKE_SEGMENT.test(segment)) return true;
  if (OPAQUE_TOKEN_SEGMENT.test(segment)) return true;
  return false;
}

/**
 * Collapse a document URL to its route-template shape so many instances of
 * `/events/<slug>/speakers/<cuid>/share` map to one shape. Static segments
 * and human slugs are preserved; only id-like segments are parameterized.
 */
function routeShape(documentUrl: string): string {
  const url = new URL(documentUrl);
  const pathShape = url.pathname
    .split('/')
    .map((segment) => (isDynamicPathSegment(segment) ? '[param]' : segment))
    .join('/');
  // Query strings are rare on public HTML; ignore values so `?x=1` and `?x=2`
  // do not invent distinct shapes. Distinct path shapes always crawl.
  return pathShape || '/';
}

function documentPolicyViolation(target: URL, runtimeOrigin: string) {
  if (!['http:', 'https:'].includes(target.protocol)) return 'non-HTTP(S) scheme';
  if (target.origin !== runtimeOrigin) return 'cross-origin destination';
  if (target.username || target.password) return 'URL credentials';
  if (isIgnoredPath(target.pathname)) return 'excluded API or asset path';
  return null;
}

function normalizeTarget(
  rawHref: string,
  sourceUrl: string,
  runtimeOrigin: string,
): CrawlTarget | null {
  let target: URL;

  try {
    target = new URL(rawHref, sourceUrl);
  } catch {
    return null;
  }

  if (documentPolicyViolation(target, runtimeOrigin)) return null;

  let fragment: string | undefined;
  if (target.hash.length > 1) {
    try {
      fragment = decodeURIComponent(target.hash.slice(1));
    } catch {
      fragment = target.hash.slice(1);
    }
  }

  target.hash = '';
  return { documentUrl: target.href, fragment };
}

function enforceDiscoveryCaps(
  counts: DiscoveryCounts,
  links: DiscoveredLink[],
): DiscoveryCounts {
  const nextLinks = counts.links + links.length;
  const nextFragments = counts.fragments + links.filter((link) => link.fragment).length;

  if (nextLinks > MAX_DISCOVERED_LINKS) {
    throw new Error(
      `Internal-link crawl exceeded its hard cap of ${MAX_DISCOVERED_LINKS} discovered links; ` +
        'fix the unbounded link source or raise the reviewed cap.',
    );
  }
  if (nextFragments > MAX_DISCOVERED_FRAGMENTS) {
    throw new Error(
      `Internal-link crawl exceeded its hard cap of ${MAX_DISCOVERED_FRAGMENTS} fragments; ` +
        'fix the unbounded fragment source or raise the reviewed cap.',
    );
  }

  return { links: nextLinks, fragments: nextFragments };
}

function findMissingFragments(
  fragmentChecks: DiscoveredLink[],
  crawlResults: Map<string, CrawlResult>,
) {
  return Array.from(
    new Set(
      fragmentChecks.flatMap((link) => {
        if (/^[Tt][Oo][Pp]$/.test(link.fragment!)) return [];

        const targetPage = crawlResults.get(link.documentUrl);
        if (!targetPage) {
          return [
            `${link.sourceUrl} -> ${link.documentUrl}#${encodeURIComponent(link.fragment!)} ` +
              '(target was not crawled)',
          ];
        }
        if (targetPage.identifiers.includes(link.fragment!)) return [];

        return [
          `${link.sourceUrl} -> ${link.documentUrl}#${encodeURIComponent(link.fragment!)}`,
        ];
      }),
    ),
  );
}

function describeDocumentFailure(result: CrawlResult): string | null {
  if (result.error) {
    return `${result.documentUrl}: navigation failed (${result.error})`;
  }
  if (result.status === null || result.status < 200 || result.status >= 300) {
    return `${result.documentUrl}: HTTP ${result.status ?? 'no response'} (final URL ${result.finalUrl})`;
  }
  return null;
}

function isMissingDocument404(result: CrawlResult): boolean {
  return Boolean(
    result.error?.includes(
      'Final document response must be a body-bearing HTTP 2xx; received 404',
    ),
  );
}

/**
 * A parallel E2E worker can publish a short-lived fixture between two crawler
 * snapshots, then remove it before this worker reaches the discovered URL.
 * Treat that narrow case as test-data churn only when every original source
 * can be re-read successfully and no longer advertises the missing document.
 * Persistent links, unavailable sources, and every non-404 failure remain
 * fail-closed.
 */
function classifyDocumentFailures(
  crawlResults: Map<string, CrawlResult>,
  sourceUrlsByDocument: Map<string, Set<string>>,
  refreshedSourceResults: Map<string, CrawlResult>,
): DocumentFailureClassification {
  const brokenDocuments: string[] = [];
  const transientDocuments: string[] = [];

  for (const result of crawlResults.values()) {
    const failure = describeDocumentFailure(result);
    if (!failure) continue;

    const sourceUrls = Array.from(sourceUrlsByDocument.get(result.documentUrl) ?? []);
    const sourceNoLongerAdvertisesDocument =
      isMissingDocument404(result) &&
      sourceUrls.length > 0 &&
      sourceUrls.every((sourceUrl) => {
        const refreshedSource = refreshedSourceResults.get(sourceUrl);
        return (
          refreshedSource !== undefined &&
          describeDocumentFailure(refreshedSource) === null &&
          !refreshedSource.links.some((link) => link.documentUrl === result.documentUrl)
        );
      });

    if (sourceNoLongerAdvertisesDocument) {
      transientDocuments.push(
        `${result.documentUrl}: disappeared after discovery and was absent from all refreshed sources`,
      );
    } else {
      brokenDocuments.push(failure);
    }
  }

  return { brokenDocuments, transientDocuments };
}

function validateRedirectChain(response: PlaywrightResponse, runtimeOrigin: string) {
  const chain: string[] = [];
  let request: ReturnType<PlaywrightResponse['request']> | null = response.request();

  while (request) {
    chain.unshift(request.url());
    request = request.redirectedFrom();
  }

  for (const requestUrl of chain) {
    let target: URL;
    try {
      target = new URL(requestUrl);
    } catch {
      throw new Error(`Redirect chain contains an invalid URL: ${JSON.stringify(requestUrl)}`);
    }

    const violation = documentPolicyViolation(target, runtimeOrigin);
    if (violation) {
      throw new Error(
        `Redirect chain violates the in-scope HTML document policy (${violation}): ${requestUrl}`,
      );
    }
  }
}

async function readSitemapSeeds(
  context: BrowserContext,
  runtimeOrigin: string,
): Promise<string[]> {
  const sitemapUrl = new URL('/sitemap.xml', runtimeOrigin).href;
  const response = await fetch(sitemapUrl, {
    redirect: 'manual',
    signal: AbortSignal.timeout(NAVIGATION_TIMEOUT_MS),
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`GET ${sitemapUrl} must return HTTP 2xx; received ${response.status}`);
  }

  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_SITEMAP_BYTES) {
    await response.body?.cancel();
    throw new Error(
      `Sitemap exceeds the hard cap of ${MAX_SITEMAP_BYTES} bytes ` +
        `(Content-Length: ${declaredLength})`,
    );
  }

  if (!response.body) throw new Error(`GET ${sitemapUrl} returned no response body`);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let sitemapBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    sitemapBytes += value.byteLength;
    if (sitemapBytes > MAX_SITEMAP_BYTES) {
      await reader.cancel();
      throw new Error(`Sitemap exceeds the hard cap of ${MAX_SITEMAP_BYTES} bytes`);
    }
    chunks.push(value);
  }

  const sitemapBody = new Uint8Array(sitemapBytes);
  let offset = 0;
  for (const chunk of chunks) {
    sitemapBody.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return parseSitemapSeeds(context, new TextDecoder().decode(sitemapBody), runtimeOrigin);
}

async function parseSitemapSeeds(
  context: BrowserContext,
  sitemapXml: string,
  runtimeOrigin: string,
): Promise<string[]> {
  const encodedSize = new TextEncoder().encode(sitemapXml).byteLength;
  if (encodedSize > MAX_SITEMAP_BYTES) {
    throw new Error(
      `Sitemap exceeds the hard cap of ${MAX_SITEMAP_BYTES} bytes (received ${encodedSize})`,
    );
  }

  const parserPage = await context.newPage();
  let parsed: { error: string | null; locations: string[] };
  try {
    parsed = await parserPage.evaluate((xml) => {
      const document = new DOMParser().parseFromString(xml, 'application/xml');
      const parseError = document.querySelector('parsererror')?.textContent?.trim();

      return {
        error: parseError || null,
        locations: Array.from(document.getElementsByTagNameNS('*', 'loc'), (location) =>
          location.textContent?.trim(),
        ).filter((location): location is string => Boolean(location)),
      };
    }, sitemapXml);
  } finally {
    await parserPage.close();
  }

  if (parsed.error) throw new Error(`Sitemap must contain valid XML: ${parsed.error}`);
  if (parsed.locations.length === 0) throw new Error('Sitemap must list at least one URL');
  if (parsed.locations.length > MAX_SITEMAP_LOCS) {
    throw new Error(
      `Sitemap exceeds the hard cap of ${MAX_SITEMAP_LOCS} <loc> entries ` +
        `(received ${parsed.locations.length})`,
    );
  }

  return parsed.locations.map((location) => {
    try {
      const sitemapTarget = new URL(location);
      if (
        !['http:', 'https:'].includes(sitemapTarget.protocol) ||
        sitemapTarget.username ||
        sitemapTarget.password
      ) {
        throw new Error('expected an absolute HTTP(S) URL without credentials');
      }

      // Sitemap entries use the canonical production host. Exercise the same
      // path on the test server so this check never makes an external request.
      const localTarget = new URL(
        `${sitemapTarget.pathname}${sitemapTarget.search}${sitemapTarget.hash}`,
        runtimeOrigin,
      );
      const normalized = normalizeTarget(localTarget.href, runtimeOrigin, runtimeOrigin);
      if (!normalized) throw new Error('URL points at an ignored API or asset path');
      return normalized.documentUrl;
    } catch (error) {
      throw new Error(
        `Invalid sitemap <loc> value ${JSON.stringify(location)}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  });
}

async function crawlWithPage(
  page: Page,
  documentUrl: string,
  runtimeOrigin: string,
): Promise<CrawlResult> {
  try {
    const response = await page.goto(documentUrl, {
      timeout: NAVIGATION_TIMEOUT_MS,
      waitUntil: 'domcontentloaded',
    });

    if (!response) throw new Error(`Navigation returned no document response: ${documentUrl}`);
    validateRedirectChain(response, runtimeOrigin);

    const status = response.status();
    if (status < 200 || status >= 300 || status === 204 || status === 205) {
      throw new Error(`Final document response must be a body-bearing HTTP 2xx; received ${status}`);
    }

    const contentType = response.headers()['content-type']
      ?.split(';', 1)[0]
      ?.trim()
      .toLowerCase();
    if (contentType !== 'text/html' && contentType !== 'application/xhtml+xml') {
      throw new Error(
        'Final document response Content-Type must be text/html or application/xhtml+xml; ' +
          `received ${JSON.stringify(response.headers()['content-type'] ?? null)}`,
      );
    }

    // Next renders the public navigation server-side. Give hydration a brief,
    // deterministic grace without waiting on analytics or other long-lived
    // requests that can prevent the browser's network-idle state indefinitely.
    await page.waitForTimeout(HYDRATION_SETTLE_MS);

    const finalUrl = page.url();
    let finalTarget: URL;
    try {
      finalTarget = new URL(finalUrl);
    } catch {
      throw new Error(`Final URL is invalid: ${JSON.stringify(finalUrl)}`);
    }
    const finalViolation = documentPolicyViolation(finalTarget, runtimeOrigin);
    if (finalViolation) {
      throw new Error(
        `Final URL violates the in-scope HTML document policy (${finalViolation}): ${finalUrl}`,
      );
    }

    const pageData = await page.evaluate(
      ({ maxAnchors, maxIdentifiers }) => {
        const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'));
        if (anchors.length > maxAnchors) {
          throw new Error(
            `Page exceeds the hard cap of ${maxAnchors} anchors (received ${anchors.length})`,
          );
        }

        const identifierElements = Array.from(
          document.querySelectorAll<HTMLElement>('[id], a[name], area[name]'),
        );
        if (identifierElements.length > maxIdentifiers) {
          throw new Error(
            `Page exceeds the hard cap of ${maxIdentifiers} identifier elements ` +
              `(received ${identifierElements.length})`,
          );
        }

        const identifiers = new Set<string>();
        for (const element of document.querySelectorAll<HTMLElement>('[id]')) {
          if (element.id) identifiers.add(element.id);
        }
        for (const element of document.querySelectorAll<HTMLAnchorElement | HTMLAreaElement>(
          'a[name], area[name]',
        )) {
          const name = element.getAttribute('name');
          if (name) identifiers.add(name);
        }

        return {
          identifiers: Array.from(identifiers),
          hrefs: anchors.map((anchor) => ({
            href: anchor.href,
            download: anchor.hasAttribute('download'),
          })),
        };
      },
      { maxAnchors: MAX_ANCHORS_PER_PAGE, maxIdentifiers: MAX_IDENTIFIERS_PER_PAGE },
    );

    const links = pageData.hrefs.flatMap(({ href, download }) => {
      if (download) return [];
      const normalized = normalizeTarget(href, finalUrl, runtimeOrigin);
      return normalized ? [{ ...normalized, sourceUrl: documentUrl }] : [];
    });

    return {
      documentUrl,
      finalUrl,
      status,
      identifiers: pageData.identifiers,
      links,
    };
  } catch (error) {
    return {
      documentUrl,
      finalUrl: page.url(),
      status: null,
      identifiers: [],
      links: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function crawlPage(
  context: BrowserContext,
  documentUrl: string,
  runtimeOrigin: string,
): Promise<CrawlResult> {
  const page = await context.newPage();
  try {
    return await crawlWithPage(page, documentUrl, runtimeOrigin);
  } finally {
    await page.close();
  }
}

// Issue #14's bounded partial checks navigable HTML documents only. Asset URLs
// and anchors marked as downloads are deliberately excluded from this gate and
// must not be represented as validated by its assertions or report.
test('bounded public same-origin HTML links and fragments resolve', async ({
  browser,
  baseURL,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'The site-wide crawl runs once on desktop.');
  test.setTimeout(180_000);

  const runtimeOrigin = requireSafeRuntimeOrigin(baseURL);
  const context = await browser.newContext({
    baseURL: runtimeOrigin,
    serviceWorkers: 'block',
    viewport: { width: 1280, height: 800 },
  });
  const blockedExternalUrls = new Set<string>();
  const blockedWebSocketOrigins = new Set<string>();

  await context.route(/.*/, async (route) => {
    const requestUrl = new URL(route.request().url());
    if (requestUrl.origin === runtimeOrigin) {
      await route.continue();
      return;
    }

    blockedExternalUrls.add(requestUrl.origin);
    await route.abort('blockedbyclient');
  });
  await context.routeWebSocket(/.*/, async (webSocket) => {
    blockedWebSocketOrigins.add(new URL(webSocket.url()).origin);
    await webSocket.close({ code: 1008, reason: 'WebSockets are disabled during link crawling' });
  });

  try {
    const rootUrl = new URL('/', runtimeOrigin).href;
    const sitemapSeeds = await readSitemapSeeds(context, runtimeOrigin);
    const seedCandidates = Array.from(new Set([rootUrl, ...sitemapSeeds]));
    const shapeInstanceCounts = new Map<string, number>();
    const consideredDocuments = new Set<string>();
    const discoveredDocuments = new Set<string>();
    const queue: string[] = [];
    let skippedRedundantInstances = 0;

    const acceptDocumentForCrawl = (documentUrl: string): boolean => {
      const shape = routeShape(documentUrl);
      const count = shapeInstanceCounts.get(shape) ?? 0;
      if (count >= MAX_INSTANCES_PER_ROUTE_SHAPE) return false;
      shapeInstanceCounts.set(shape, count + 1);
      return true;
    };

    for (const documentUrl of seedCandidates) {
      consideredDocuments.add(documentUrl);
      if (!acceptDocumentForCrawl(documentUrl)) {
        skippedRedundantInstances += 1;
        continue;
      }
      discoveredDocuments.add(documentUrl);
      queue.push(documentUrl);
    }

    const crawlResults = new Map<string, CrawlResult>();
    const sourceUrlsByDocument = new Map<string, Set<string>>();
    const fragmentChecks: DiscoveredLink[] = [];
    let discoveryCounts: DiscoveryCounts = { links: 0, fragments: 0 };

    expect(
      discoveredDocuments.size,
      `Initial crawl seeds exceed the hard cap of ${MAX_PAGES} pages`,
    ).toBeLessThanOrEqual(MAX_PAGES);

    const crawlerPages = await Promise.all(
      Array.from({ length: CRAWL_CONCURRENCY }, () => context.newPage()),
    );
    try {
      while (queue.length > 0) {
        const batch = queue.splice(0, CRAWL_CONCURRENCY);
        const results = await Promise.all(
          batch.map((documentUrl, index) =>
            crawlWithPage(crawlerPages[index], documentUrl, runtimeOrigin),
          ),
        );

        for (const result of results) {
          crawlResults.set(result.documentUrl, result);
          discoveryCounts = enforceDiscoveryCaps(discoveryCounts, result.links);

          for (const link of result.links) {
            const sourceUrls = sourceUrlsByDocument.get(link.documentUrl) ?? new Set<string>();
            sourceUrls.add(link.sourceUrl);
            sourceUrlsByDocument.set(link.documentUrl, sourceUrls);

            if (!consideredDocuments.has(link.documentUrl)) {
              consideredDocuments.add(link.documentUrl);
              if (!acceptDocumentForCrawl(link.documentUrl)) {
                skippedRedundantInstances += 1;
              } else {
                if (discoveredDocuments.size >= MAX_PAGES) {
                  throw new Error(
                    `Internal-link crawl exceeded its hard cap of ${MAX_PAGES} pages. ` +
                      `The next URL was ${link.documentUrl}, discovered on ${link.sourceUrl}. ` +
                      'Raise the reviewed cap or fix the unbounded URL source; do not silently truncate.',
                  );
                }
                discoveredDocuments.add(link.documentUrl);
                queue.push(link.documentUrl);
              }
            }

            // Only assert fragments for documents we actually crawl; sampled-out
            // same-template instances are deliberately not navigated.
            if (link.fragment && discoveredDocuments.has(link.documentUrl)) {
              fragmentChecks.push(link);
            }
          }
        }
      }
    } finally {
      await Promise.all(crawlerPages.map((page) => page.close()));
    }

    const missing404Documents = Array.from(crawlResults.values()).filter(isMissingDocument404);
    const sourceUrlsToRefresh = Array.from(
      new Set(
        missing404Documents.flatMap((result) =>
          Array.from(sourceUrlsByDocument.get(result.documentUrl) ?? []),
        ),
      ),
    );
    const refreshedSourceResults = new Map<string, CrawlResult>();
    for (let offset = 0; offset < sourceUrlsToRefresh.length; offset += CRAWL_CONCURRENCY) {
      const sourceBatch = sourceUrlsToRefresh.slice(offset, offset + CRAWL_CONCURRENCY);
      const refreshedSources = await Promise.all(
        sourceBatch.map((sourceUrl) => crawlPage(context, sourceUrl, runtimeOrigin)),
      );
      sourceBatch.forEach((sourceUrl, index) => {
        refreshedSourceResults.set(sourceUrl, refreshedSources[index]);
      });
    }

    const { brokenDocuments, transientDocuments } = classifyDocumentFailures(
      crawlResults,
      sourceUrlsByDocument,
      refreshedSourceResults,
    );

    const missingFragments = findMissingFragments(fragmentChecks, crawlResults);

    await testInfo.attach('internal-link-crawl.json', {
      body: JSON.stringify(
        {
          htmlDocumentsCrawled: crawlResults.size,
          linksDiscovered: discoveryCounts.links,
          fragmentsDiscovered: discoveryCounts.fragments,
          routeShapesSampled: shapeInstanceCounts.size,
          maxInstancesPerRouteShape: MAX_INSTANCES_PER_ROUTE_SHAPE,
          skippedRedundantInstances,
          blockedExternalOrigins: Array.from(blockedExternalUrls).sort(),
          blockedWebSocketOrigins: Array.from(blockedWebSocketOrigins).sort(),
          brokenDocuments,
          transientDocuments,
          missingFragments,
        },
        null,
        2,
      ),
      contentType: 'application/json',
    });

    expect(brokenDocuments, 'Every crawled in-scope HTML document must return HTTP 2xx').toEqual([]);
    expect(
      missingFragments,
      'Every fragment must match an element id, an anchor/area name, or the deliberate #top target',
    ).toEqual([]);
  } finally {
    await context.close();
  }
});

test('crawler trust boundary and reviewed caps fail closed', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'Crawler fixtures run once on desktop.');

  // Route-shape sampling: same template collapses; distinct static paths stay distinct.
  // Prisma cuids are `c` + ≥24 base36 chars (25+ total).
  expect(
    routeShape(
      'http://localhost:3000/events/all-things-ai-2026/speakers/clxyzabcdefghijklmnopqrs01/share',
    ),
  ).toBe('/events/all-things-ai-2026/speakers/[param]/share');
  expect(
    routeShape(
      'http://localhost:3000/events/all-things-ai-2026/speakers/clothercuidvalue0123456789ab/share',
    ),
  ).toBe('/events/all-things-ai-2026/speakers/[param]/share');
  expect(routeShape('http://localhost:3000/events/all-things-ai-2026/speakers')).toBe(
    '/events/all-things-ai-2026/speakers',
  );
  expect(routeShape('http://localhost:3000/help/ticketing')).toBe('/help/ticketing');
  expect(MAX_INSTANCES_PER_ROUTE_SHAPE).toBeGreaterThanOrEqual(1);

  const sourceUrl = 'http://localhost:3000/';
  const missingDocumentUrl = 'http://localhost:3000/events/transient-fixture';
  const missingDocument: CrawlResult = {
    documentUrl: missingDocumentUrl,
    finalUrl: missingDocumentUrl,
    status: null,
    identifiers: [],
    links: [],
    error: 'Final document response must be a body-bearing HTTP 2xx; received 404',
  };
  const sourceUrlsByDocument = new Map([
    [missingDocumentUrl, new Set([sourceUrl])],
  ]);
  const crawlResults = new Map([[missingDocumentUrl, missingDocument]]);
  const refreshedSourceWithoutLink: CrawlResult = {
    documentUrl: sourceUrl,
    finalUrl: sourceUrl,
    status: 200,
    identifiers: ['main-content'],
    links: [],
  };
  expect(
    classifyDocumentFailures(
      crawlResults,
      sourceUrlsByDocument,
      new Map([[sourceUrl, refreshedSourceWithoutLink]]),
    ),
  ).toEqual({
    brokenDocuments: [],
    transientDocuments: [
      `${missingDocumentUrl}: disappeared after discovery and was absent from all refreshed sources`,
    ],
  });

  const refreshedSourceWithPersistentLink: CrawlResult = {
    ...refreshedSourceWithoutLink,
    links: [{ documentUrl: missingDocumentUrl, sourceUrl }],
  };
  expect(
    classifyDocumentFailures(
      crawlResults,
      sourceUrlsByDocument,
      new Map([[sourceUrl, refreshedSourceWithPersistentLink]]),
    ),
  ).toEqual({
    brokenDocuments: [
      `${missingDocumentUrl}: navigation failed (Final document response must be a body-bearing HTTP 2xx; received 404)`,
    ],
    transientDocuments: [],
  });

  // Failure to re-read the source cannot be used to waive a broken link.
  expect(classifyDocumentFailures(crawlResults, sourceUrlsByDocument, new Map())).toEqual({
    brokenDocuments: [
      `${missingDocumentUrl}: navigation failed (Final document response must be a body-bearing HTTP 2xx; received 404)`,
    ],
    transientDocuments: [],
  });

  expect(() => requireSafeRuntimeOrigin('https://localhost:4173')).toThrow(/credential-free http/);
  expect(() => requireSafeRuntimeOrigin('http://example.com:4173')).toThrow(/credential-free http/);
  expect(() => requireSafeRuntimeOrigin('http://user:pass@localhost:4173')).toThrow(
    /credential-free http/,
  );
  expect(() => requireSafeRuntimeOrigin('http://localhost')).toThrow(/explicit port/);
  expect(requireSafeRuntimeOrigin('http://127.0.0.1:4173')).toBe('http://127.0.0.1:4173');

  const runtimeOrigin = requireSafeRuntimeOrigin('http://127.0.0.1:4173');
  const context = await browser.newContext({ baseURL: runtimeOrigin, serviceWorkers: 'block' });

  try {
    await expect(
      parseSitemapSeeds(context, 'x'.repeat(MAX_SITEMAP_BYTES + 1), runtimeOrigin),
    ).rejects.toThrow(/Sitemap exceeds the hard cap/);

    const tooManyLocations = Array.from(
      { length: MAX_SITEMAP_LOCS + 1 },
      (_, index) => `<url><loc>https://conference-os.example/page-${index}</loc></url>`,
    ).join('');
    await expect(
      parseSitemapSeeds(
        context,
        `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${tooManyLocations}</urlset>`,
        runtimeOrigin,
      ),
    ).rejects.toThrow(`hard cap of ${MAX_SITEMAP_LOCS} <loc> entries`);

    await context.route(/.*/, async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === '/too-many-anchors') {
        await route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: Array.from(
            { length: MAX_ANCHORS_PER_PAGE + 1 },
            (_, index) => `<a href="/target-${index}">Target</a>`,
          ).join(''),
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: Array.from(
          { length: MAX_IDENTIFIERS_PER_PAGE + 1 },
          (_, index) => `<div id="identifier-${index}"></div>`,
        ).join(''),
      });
    });

    const anchorResult = await crawlPage(
      context,
      `${runtimeOrigin}/too-many-anchors`,
      runtimeOrigin,
    );
    expect(anchorResult.error).toContain(`hard cap of ${MAX_ANCHORS_PER_PAGE} anchors`);

    const identifierResult = await crawlPage(
      context,
      `${runtimeOrigin}/too-many-identifiers`,
      runtimeOrigin,
    );
    expect(identifierResult.error).toContain(
      `hard cap of ${MAX_IDENTIFIERS_PER_PAGE} identifier elements`,
    );
  } finally {
    await context.close();
  }

  const ordinaryLink: DiscoveredLink = {
    documentUrl: 'http://127.0.0.1:4173/target',
    sourceUrl: 'http://127.0.0.1:4173/',
  };
  expect(() =>
    enforceDiscoveryCaps({ links: MAX_DISCOVERED_LINKS, fragments: 0 }, [ordinaryLink]),
  ).toThrow(`hard cap of ${MAX_DISCOVERED_LINKS} discovered links`);
  expect(() =>
    enforceDiscoveryCaps(
      { links: 0, fragments: MAX_DISCOVERED_FRAGMENTS },
      [{ ...ordinaryLink, fragment: 'target' }],
    ),
  ).toThrow(`hard cap of ${MAX_DISCOVERED_FRAGMENTS} fragments`);
});

test('crawler rejects final redirects, unsafe chains, and non-HTML responses', async ({
  browser,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'Crawler fixtures run once on desktop.');

  const server = createServer((request, response) => {
    if (request.url === '/api-redirect') {
      response.writeHead(302, { location: '/api/private' });
      response.end();
      return;
    }
    if (request.url === '/api-roundtrip') {
      response.writeHead(302, { location: '/api/intermediate' });
      response.end();
      return;
    }
    if (request.url === '/api/intermediate') {
      response.writeHead(302, { location: '/clean-final' });
      response.end();
      return;
    }
    if (request.url === '/clean-json') {
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      response.end('{"valid":"json"}');
      return;
    }

    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<main>Final</main>');
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Fixture server did not bind TCP');

  const runtimeOrigin = requireSafeRuntimeOrigin(`http://127.0.0.1:${address.port}`);
  const context = await browser.newContext({ baseURL: runtimeOrigin, serviceWorkers: 'block' });
  expect(documentPolicyViolation(new URL('http://external.example/final'), runtimeOrigin)).toBe(
    'cross-origin destination',
  );
  expect(documentPolicyViolation(new URL(`${runtimeOrigin}/report.pdf`), runtimeOrigin)).toBe(
    'excluded API or asset path',
  );
  const credentialTarget = new URL(`${runtimeOrigin}/final`);
  credentialTarget.username = 'user';
  credentialTarget.password = 'pass';
  expect(
    documentPolicyViolation(credentialTarget, runtimeOrigin),
  ).toBe('URL credentials');

  try {
    const api = await crawlPage(context, `${runtimeOrigin}/api-redirect`, runtimeOrigin);
    expect(api.error).toContain('excluded API or asset path');

    const intermediateApi = await crawlPage(
      context,
      `${runtimeOrigin}/api-roundtrip`,
      runtimeOrigin,
    );
    expect(intermediateApi.finalUrl).toBe(`${runtimeOrigin}/clean-final`);
    expect(intermediateApi.error).toContain('Redirect chain violates');
    expect(intermediateApi.error).toContain(`${runtimeOrigin}/api/intermediate`);

    const cleanJson = await crawlPage(context, `${runtimeOrigin}/clean-json`, runtimeOrigin);
    expect(cleanJson.error).toContain(
      'Final document response Content-Type must be text/html or application/xhtml+xml',
    );
    expect(cleanJson.error).toContain('application/json; charset=utf-8');
  } finally {
    await context.close();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('fragment fixtures accept #top and legacy anchors but not arbitrary names', async ({
  browser,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'Crawler fixtures run once on desktop.');

  const runtimeOrigin = requireSafeRuntimeOrigin('http://127.0.0.1:4173');
  const documentUrl = `${runtimeOrigin}/`;
  const context = await browser.newContext({ baseURL: runtimeOrigin, serviceWorkers: 'block' });
  await context.route(/.*/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: [
        '<input name="form-only">',
        '<a name="legacy-anchor"></a>',
        '<map><area name="legacy-area"></map>',
        '<div id="element-id"></div>',
        '<a href="#top">Top</a>',
        '<a href="#Top">Title-case top</a>',
        '<a href="#TOP">Uppercase top</a>',
        '<a href="#form-only">Form name</a>',
        '<a href="#legacy-anchor">Legacy anchor</a>',
        '<a href="#legacy-area">Legacy area</a>',
        '<a href="#element-id">Element id</a>',
      ].join(''),
    });
  });

  try {
    const result = await crawlPage(context, documentUrl, runtimeOrigin);
    expect(result.error).toBeUndefined();
    expect(result.identifiers).toEqual(
      expect.arrayContaining(['legacy-anchor', 'legacy-area', 'element-id']),
    );
    expect(result.identifiers).not.toContain('form-only');

    const missing = findMissingFragments(
      result.links.filter((link) => link.fragment),
      new Map([[documentUrl, result]]),
    );
    expect(missing).toEqual([`${documentUrl} -> ${documentUrl}#form-only`]);
  } finally {
    await context.close();
  }
});
