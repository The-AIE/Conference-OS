/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * OpenAPI 3.1 document built from the code-adjacent API surface catalog.
 * Machine-readable companion to docs/api/*. Served at GET /api/docs?manifest=openapi.
 */

import {
  API_SURFACE,
  DOCUMENTED_API_SCOPES,
  NONEXISTENT_V1_PATHS,
  type ApiOperation,
  type ApiRouteEntry,
} from "./api-surface";

type JsonSchema = Record<string, unknown>;
type OpenApiOperation = Record<string, unknown>;
type OpenApiPaths = Record<string, Record<string, OpenApiOperation>>;

const V1_ENVELOPE_SUCCESS: JsonSchema = {
  type: "object",
  required: ["success", "data", "meta", "error"],
  properties: {
    success: { type: "boolean", const: true },
    data: {},
    meta: {
      oneOf: [
        { type: "null" },
        {
          type: "object",
          additionalProperties: true,
          properties: {
            page: { type: "integer" },
            perPage: { type: "integer" },
            total: { type: "integer" },
            hasMore: { type: "boolean" },
            created: { type: "boolean" },
            updated: { type: "boolean" },
            code: { type: "string" },
          },
        },
      ],
    },
    error: { type: "null" },
  },
};

const V1_ENVELOPE_ERROR: JsonSchema = {
  type: "object",
  required: ["success", "data", "meta", "error"],
  properties: {
    success: { type: "boolean", const: false },
    data: { type: "null" },
    meta: {
      oneOf: [
        { type: "null" },
        {
          type: "object",
          properties: { code: { type: "string" } },
          additionalProperties: true,
        },
      ],
    },
    error: { type: "string" },
  },
};

const PAGINATION_PARAMS = [
  {
    name: "page",
    in: "query",
    schema: { type: "integer", minimum: 1, default: 1 },
    description: "1-based page index",
  },
  {
    name: "perPage",
    in: "query",
    schema: { type: "integer", minimum: 1, maximum: 100, default: 50 },
    description: "Page size (capped at 100)",
  },
  {
    name: "sortBy",
    in: "query",
    schema: { type: "string", default: "createdAt" },
    description: "Prisma field name used for orderBy",
  },
  {
    name: "sortDir",
    in: "query",
    schema: { type: "string", enum: ["asc", "desc"], default: "desc" },
  },
];

function securityFor(op: ApiOperation): unknown[] | undefined {
  switch (op.auth) {
    case "api_key":
    case "api_key_or_checkin_session":
    case "mcp_dual":
      return [{ bearerAuth: [] }];
    case "stripe_signature":
      return [{ stripeSignature: [] }];
    case "twilio_signature":
      return [{ twilioSignature: [] }];
    case "resend_signature":
      return [{ resendSignature: [] }];
    case "cron_secret":
    case "cron_or_admin":
      return [{ cronBearer: [] }];
    case "inngest":
      return [{ inngest: [] }];
    default:
      return undefined;
  }
}

function tagsFor(route: ApiRouteEntry): string[] {
  switch (route.audience) {
    case "public_v1":
      return ["v1"];
    case "webhook":
      return ["webhooks"];
    case "mcp":
      return ["mcp"];
    case "public":
      return ["public"];
    case "session":
      return ["session"];
    case "platform":
      return ["platform"];
    default:
      return ["other"];
  }
}

/** Detailed request/response annotations for high-value v1 operations. */
function v1OperationExtras(
  path: string,
  op: ApiOperation
): Partial<OpenApiOperation> {
  const extras: Partial<OpenApiOperation> = {};

  if (path === "/api/v1/events" && op.method === "GET") {
    extras.parameters = [
      ...PAGINATION_PARAMS,
      {
        name: "search",
        in: "query",
        schema: { type: "string" },
        description: "Case-insensitive match on name or slug",
      },
    ];
  }

  if (path === "/api/v1/events" && op.method === "POST") {
    extras.requestBody = {
      required: true,
      content: {
        "application/json": {
          schema: {
            type: "object",
            required: ["name", "slug", "startDate", "endDate"],
            properties: {
              name: { type: "string" },
              slug: { type: "string" },
              description: { type: "string", nullable: true },
              startDate: { type: "string", format: "date-time" },
              endDate: { type: "string", format: "date-time" },
            },
          },
        },
      },
    };
  }

  if (path === "/api/v1/events/{slug}" && op.method === "PATCH") {
    extras.requestBody = {
      required: true,
      content: {
        "application/json": {
          schema: {
            type: "object",
            properties: {
              name: { type: "string" },
              description: { type: "string", nullable: true },
              startDate: { type: "string", format: "date-time" },
              endDate: { type: "string", format: "date-time" },
              status: { type: "string" },
              totalCapacity: { type: "integer", nullable: true },
              agentEnabled: { type: "boolean" },
              agentName: { type: "string", nullable: true },
              agentContext: { type: "string", nullable: true },
              venueId: { type: "string", nullable: true },
            },
          },
        },
      },
    };
  }

  if (path === "/api/v1/events/{slug}/registrations" && op.method === "GET") {
    extras.parameters = [
      ...PAGINATION_PARAMS,
      { name: "status", in: "query", schema: { type: "string" } },
      { name: "ticketType", in: "query", schema: { type: "string" }, description: "ticketTypeId" },
      {
        name: "checkedIn",
        in: "query",
        schema: { type: "string", enum: ["true", "false"] },
      },
      {
        name: "search",
        in: "query",
        schema: { type: "string" },
        description: "firstName, lastName, email, or qrCode",
      },
    ];
  }

  if (path === "/api/v1/events/{slug}/registrations" && op.method === "POST") {
    extras.requestBody = {
      required: true,
      content: {
        "application/json": {
          schema: {
            type: "object",
            required: ["firstName", "lastName", "email", "ticketTypeId"],
            properties: {
              firstName: { type: "string" },
              lastName: { type: "string" },
              email: {
                type: "string",
                format: "email",
                description:
                  "Stored trimmed and lowercased. An active registration for the same event and email returns 409 ALREADY_REGISTERED.",
              },
              ticketTypeId: { type: "string" },
              organization: { type: "string", nullable: true },
              jobTitle: { type: "string", nullable: true },
              xHandle: { type: "string", nullable: true },
              linkedinUrl: { type: "string", nullable: true },
              status: {
                type: "string",
                description:
                  "RegistrationStatus. Default CONFIRMED. CHECKED_IN and GROUP_RESERVED rejected (use dedicated workflows).",
              },
              isScholarship: { type: "boolean" },
              clerkUserId: {
                type: "string",
                description:
                  "Owner's Clerk user id. Omit to leave the registration unowned until the attendee signs in; the email is never used as an owner id.",
              },
            },
          },
        },
      },
    };
  }

  if (path === "/api/v1/events/{slug}/checkin" && op.method === "POST") {
    extras.requestBody = {
      required: true,
      content: {
        "application/json": {
          schema: {
            oneOf: [
              {
                type: "object",
                description: "Legacy single scan",
                properties: {
                  qrCode: { type: "string" },
                  registrationId: { type: "string" },
                },
              },
              {
                type: "object",
                description: "Batch scans (max 50)",
                required: ["scans"],
                properties: {
                  scans: {
                    type: "array",
                    minItems: 1,
                    maxItems: 50,
                    items: {
                      type: "object",
                      required: ["clientScanId", "scannedAt"],
                      properties: {
                        clientScanId: { type: "string" },
                        scannedAt: { type: "string", format: "date-time" },
                        qrCode: { type: "string" },
                        registrationId: { type: "string" },
                      },
                    },
                  },
                },
              },
            ],
          },
        },
      },
    };
  }

  if (path === "/api/v1/events/{slug}/faq" && op.method === "POST") {
    extras.requestBody = {
      required: true,
      content: {
        "application/json": {
          schema: {
            type: "object",
            required: ["question", "answer"],
            properties: {
              question: { type: "string" },
              answer: { type: "string" },
              category: { type: "string", nullable: true },
              displayOrder: { type: "integer" },
              isPublished: { type: "boolean", default: true },
            },
          },
        },
      },
    };
  }

  if (path === "/api/v1/events/{slug}/rooms" && op.method === "POST") {
    extras.requestBody = {
      required: true,
      content: {
        "application/json": {
          schema: {
            type: "object",
            required: ["name", "capacity"],
            properties: {
              name: { type: "string" },
              capacity: { type: "integer" },
              softCapacity: { type: "integer" },
              roomType: { type: "string", default: "BREAKOUT" },
              floor: { type: "string", nullable: true },
              building: { type: "string", nullable: true },
              avEquipment: { type: "string", nullable: true },
              accessibleEntrance: { type: "boolean", default: true },
              notes: { type: "string", nullable: true },
              isActive: { type: "boolean", default: true },
            },
          },
        },
      },
    };
  }

  if (path === "/api/v1/events/{slug}/scholarships" && op.method === "GET") {
    extras.parameters = [
      ...PAGINATION_PARAMS,
      { name: "status", in: "query", schema: { type: "string" } },
      { name: "category", in: "query", schema: { type: "string" } },
      { name: "search", in: "query", schema: { type: "string" } },
    ];
  }

  if (path === "/api/v1/events/{slug}/scholarships" && op.method === "POST") {
    extras.requestBody = {
      required: true,
      content: {
        "application/json": {
          schema: {
            type: "object",
            required: [
              "firstName",
              "lastName",
              "email",
              "category",
              "careerSituation",
              "whyAttending",
            ],
            properties: {
              firstName: { type: "string" },
              lastName: { type: "string" },
              email: { type: "string", format: "email" },
              phone: { type: "string", nullable: true },
              organization: { type: "string", nullable: true },
              category: { type: "string" },
              categoryDetail: { type: "string", nullable: true },
              careerSituation: { type: "string" },
              whyAttending: { type: "string" },
              linkedinUrl: { type: "string", nullable: true },
              xHandle: { type: "string", nullable: true },
              referredBy: { type: "string", nullable: true },
              website: {
                type: "string",
                description: "Honeypot — must be empty for humans",
              },
            },
          },
        },
      },
    };
  }

  if (
    path === "/api/v1/events/{slug}/sessions/{id}/reviews" &&
    op.method === "POST"
  ) {
    extras.requestBody = {
      required: true,
      content: {
        "application/json": {
          schema: {
            type: "object",
            required: ["rating"],
            properties: {
              rating: { type: "integer", minimum: 1, maximum: 5 },
              comment: { type: "string", maxLength: 1000 },
              attendeeName: { type: "string", maxLength: 120 },
            },
          },
        },
      },
    };
  }

  // List endpoints that use pagination without extra filters above.
  if (
    (path === "/api/v1/events/{slug}/faq" ||
      path === "/api/v1/events/{slug}/rooms") &&
    op.method === "GET"
  ) {
    extras.parameters = [...PAGINATION_PARAMS];
  }

  return extras;
}

function pathParameters(path: string): unknown[] {
  const params: unknown[] = [];
  const re = /\{([^}]+)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(path)) !== null) {
    params.push({
      name: m[1],
      in: "path",
      required: true,
      schema: { type: "string" },
    });
  }
  return params;
}

function buildOperation(
  route: ApiRouteEntry,
  op: ApiOperation
): OpenApiOperation {
  const usesV1Envelope =
    route.audience === "public_v1" &&
    !(
      route.path === "/api/v1/events/{slug}/sessions/{id}/reviews" ||
      route.path === "/api/v1/events/{slug}/checkin"
    );

  const responses: Record<string, unknown> = {
    "200": {
      description: "Success",
      content: usesV1Envelope
        ? {
            "application/json": {
              schema: { $ref: "#/components/schemas/V1Success" },
            },
          }
        : { "application/json": { schema: { type: "object" } } },
    },
  };

  if (op.auth === "api_key" || op.auth === "api_key_or_checkin_session") {
    responses["401"] = {
      description: "Missing or invalid API key",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/V1Error" },
        },
      },
    };
    responses["403"] = {
      description: "Missing scope or event scope mismatch",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/V1Error" },
        },
      },
    };
  }

  responses["429"] = {
    description: "Rate limited",
  };

  const extras = v1OperationExtras(route.path, op);
  const parameters = [
    ...pathParameters(route.path),
    ...((extras.parameters as unknown[]) ?? []),
  ];

  const operation: OpenApiOperation = {
    tags: tagsFor(route),
    summary: op.summary,
    operationId: `${op.method.toLowerCase()}_${route.path
      .replace(/^\//, "")
      .replace(/[{}]/g, "")
      .replace(/\//g, "_")}`,
    description: [
      op.notes,
      `Handler: \`${route.source}\``,
      op.scope ? `Required scope: \`${op.scope}\`` : null,
      `Auth: \`${op.auth}\``,
    ]
      .filter(Boolean)
      .join("\n\n"),
    parameters: parameters.length ? parameters : undefined,
    requestBody: extras.requestBody,
    responses,
    security: securityFor(op),
    "x-audience": route.audience,
    "x-source": route.source,
    "x-scope": op.scope ?? null,
  };

  return operation;
}

function buildPaths(): OpenApiPaths {
  const paths: OpenApiPaths = {};
  for (const route of API_SURFACE) {
    const item: Record<string, OpenApiOperation> = {};
    for (const op of route.operations) {
      item[op.method.toLowerCase()] = buildOperation(route, op);
    }
    paths[route.path] = item;
  }
  return paths;
}

export function buildOpenApiDocument() {
  return {
    openapi: "3.1.0",
    info: {
      title: "ConferenceOS HTTP API",
      version: "1.0.0",
      description: [
        "Generated from the live route inventory in `src/lib/api-surface.ts`.",
        "Handlers under `src/app/api/**` are authoritative.",
        "",
        "### Surfaces",
        "- **v1** — machine REST (`Authorization: Bearer cos_…` + scopes)",
        "- **webhooks** — Stripe / Twilio provider callbacks",
        "- **mcp** — JSON-RPC agent tools (see also `docs/MCP-RBAC.md`)",
        "- **public / session / platform** — product and infrastructure helpers",
        "",
        "### Not present (do not invent)",
        NONEXISTENT_V1_PATHS.map((p) => `- \`${p}\``).join("\n"),
        "",
        "End-user UI help is separate: `docs/user/` and `GET /api/docs?guide=…`.",
      ].join("\n"),
      license: {
        name: "Proprietary — Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.",
      },
    },
    servers: [
      {
        url: "http://localhost:3111",
        description: "Local `npm run dev` (port 3111)",
      },
      {
        url: "https://conference-os-vercel.vercel.app",
        description: "Production (conference-os-vercel)",
      },
    ],
    tags: [
      { name: "v1", description: "Versioned machine REST API" },
      { name: "webhooks", description: "Provider-signed inbound webhooks" },
      { name: "mcp", description: "MCP JSON-RPC" },
      { name: "public", description: "Public product endpoints" },
      { name: "session", description: "Clerk session helpers" },
      { name: "platform", description: "Infra / OAuth / cron" },
    ],
    paths: buildPaths(),
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "cos_<48 hex chars>",
          description:
            "API keys minted in the organizer UI / MCP create_api_key. Pattern: /^cos_[0-9a-f]{48}$/. Scopes are checked per operation.",
        },
        stripeSignature: {
          type: "apiKey",
          in: "header",
          name: "stripe-signature",
        },
        twilioSignature: {
          type: "apiKey",
          in: "header",
          name: "X-Twilio-Signature",
        },
        resendSignature: {
          type: "apiKey",
          in: "header",
          name: "svix-signature",
          description:
            "Svix signing headers (svix-id, svix-timestamp, svix-signature) verified with RESEND_WEBHOOK_SECRET",
        },
        cronBearer: {
          type: "http",
          scheme: "bearer",
          description: "CRON_SECRET as Bearer token",
        },
        inngest: {
          type: "apiKey",
          in: "header",
          name: "x-inngest-signature",
          description: "Inngest platform signature (handled by inngest/next serve)",
        },
      },
      schemas: {
        V1Success: V1_ENVELOPE_SUCCESS,
        V1Error: V1_ENVELOPE_ERROR,
        ApiScope: {
          type: "string",
          enum: [...DOCUMENTED_API_SCOPES],
        },
      },
    },
    "x-conferenceos": {
      catalog: "src/lib/api-surface.ts",
      scopes: DOCUMENTED_API_SCOPES,
      nonexistentPaths: NONEXISTENT_V1_PATHS,
      docs: {
        human: "docs/api/README.md",
        inventory: "docs/api/inventory.md",
        v1: "docs/api/v1.md",
        webhooks: "docs/api/webhooks.md",
        mcp: "docs/MCP-RBAC.md",
        endUserHelp: "docs/user/",
      },
    },
  };
}
