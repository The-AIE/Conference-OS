/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import Link from "next/link";
import { requireAuthorized } from "@/lib/authz";
import {
  groupMcpCapabilitiesByAccess,
  listMcpCapabilities,
  type McpCapability,
} from "@/lib/mcp-server";

export const dynamic = "force-dynamic";

function AccessBadge({ access }: { access: McpCapability["access"] }) {
  const isWrite = access === "write";
  return (
    <span
      className={
        isWrite
          ? "rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-xs font-semibold text-amber-200"
          : "rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-semibold text-emerald-300"
      }
    >
      {isWrite ? "Write" : "Read"}
    </span>
  );
}

function InputSchemaBlock({ schema }: { schema: McpCapability["inputSchema"] }) {
  const properties = Object.entries(schema.properties ?? {});
  const required = new Set(schema.required ?? []);

  if (properties.length === 0) {
    return <p className="text-sm text-gray-400">No input parameters.</p>;
  }

  return (
    <dl className="space-y-2">
      {properties.map(([name, prop]) => (
        <div key={name} className="rounded-md bg-gray-950/60 px-3 py-2">
          <dt className="flex flex-wrap items-center gap-2 text-sm font-medium text-gray-100">
            <code className="text-blue-300">{name}</code>
            <span className="text-xs text-gray-500">{prop.type}</span>
            {required.has(name) ? (
              <span className="text-xs font-semibold text-rose-300">required</span>
            ) : (
              <span className="text-xs text-gray-500">optional</span>
            )}
          </dt>
          {prop.description ? (
            <dd className="mt-1 text-sm text-gray-400">{prop.description}</dd>
          ) : null}
        </div>
      ))}
    </dl>
  );
}

function CapabilityCard({ tool }: { tool: McpCapability }) {
  const headingId = `mcp-tool-${tool.name}`;
  return (
    <article
      className="rounded-xl border border-gray-700 bg-gray-900 p-5 shadow-sm"
      aria-labelledby={headingId}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 id={headingId} className="font-mono text-lg font-semibold text-white">
            {tool.name}
          </h3>
          <p className="mt-1 text-sm leading-6 text-gray-300">{tool.description}</p>
        </div>
        <AccessBadge access={tool.access} />
      </div>

      <div className="mt-4 space-y-4">
        <section aria-label={`${tool.name} behavior`}>
          <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-400">
            Behavior / output
          </h4>
          <p className="mt-1 text-sm leading-6 text-gray-300">{tool.behaviorSummary}</p>
        </section>

        <section aria-label={`${tool.name} input schema`}>
          <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-400">
            Input schema
          </h4>
          <div className="mt-2">
            <InputSchemaBlock schema={tool.inputSchema} />
          </div>
        </section>

        <section aria-label={`${tool.name} ACL`}>
          <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-400">
            Required ACL / permission
          </h4>
          <p className="mt-1 text-sm text-gray-300">
            <span className="font-mono text-blue-300">{tool.requiredPermission}</span>
            <span className="text-gray-500"> · min role </span>
            <span className="font-mono text-gray-200">{tool.minRole}</span>
          </p>
          <p className="mt-1 text-sm text-gray-400">{tool.aclSummary}</p>
        </section>
      </div>
    </article>
  );
}

function CapabilityGroup({
  title,
  description,
  tools,
  emptyMessage,
}: {
  title: string;
  description: string;
  tools: McpCapability[];
  emptyMessage: string;
}) {
  const sectionId = title.toLowerCase().replace(/\s+/g, "-");
  return (
    <section aria-labelledby={sectionId} className="space-y-4">
      <div>
        <h2 id={sectionId} className="text-xl font-semibold text-white">
          {title}
        </h2>
        <p className="mt-1 text-sm text-gray-400">{description}</p>
      </div>
      {tools.length === 0 ? (
        <p className="rounded-lg border border-dashed border-gray-700 bg-gray-900/50 px-4 py-6 text-sm text-gray-400">
          {emptyMessage}
        </p>
      ) : (
        <ul className="grid list-none gap-4 p-0" role="list">
          {tools.map((tool) => (
            <li key={tool.name}>
              <CapabilityCard tool={tool} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default async function OrganizerDocsPage() {
  // POC (#419): authorize() spine for a read-only admin surface.
  await requireAuthorized("organizer:docs");

  const capabilities = listMcpCapabilities();
  const { read, write } = groupMcpCapabilitiesByAccess(capabilities);

  return (
    <div className="mx-auto max-w-4xl space-y-10 px-4 py-8 sm:px-6 lg:px-8">
      <header className="space-y-3">
        <p className="text-sm font-medium uppercase tracking-wide text-blue-300">
          API Docs
        </p>
        <h1 className="text-3xl font-bold tracking-tight text-white">
          MCP capability reference
        </h1>
        <p className="max-w-2xl text-base leading-7 text-gray-300">
          Live inventory of tools exposed by the ConferenceOS MCP server (
          <code className="text-blue-300">POST /api/mcp</code>
          ). Generated from the same registry the server uses for{" "}
          <code className="text-blue-300">tools/list</code> — not a hand-maintained
          parallel list.
        </p>
        <div className="flex flex-wrap gap-3 text-sm">
          <Link
            href="/api/docs?manifest=mcp"
            className="rounded-md border border-gray-600 bg-gray-800 px-3 py-1.5 font-medium text-gray-100 hover:bg-gray-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            Machine-readable JSON
          </Link>
          <Link
            href="/help/using-agents"
            className="rounded-md border border-gray-600 bg-gray-800 px-3 py-1.5 font-medium text-gray-100 hover:bg-gray-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            Agent setup guide
          </Link>
          <span className="self-center text-gray-500" aria-live="polite">
            {capabilities.length} tool{capabilities.length === 1 ? "" : "s"} ·{" "}
            {read.length} read · {write.length} write
          </span>
        </div>
      </header>

      <CapabilityGroup
        title="Read tools"
        description="Safe queries over event data. Write tools require a role-bearing API key or Clerk publicMetadata.mcpAdmin."
        tools={read}
        emptyMessage="No read tools are registered."
      />

      <CapabilityGroup
        title="Write tools"
        description="Mutating tools (when enabled) require write-capable ACL. None ship in the current registry."
        tools={write}
        emptyMessage="No write tools are registered yet. Administrative writes are planned (F-25); until then the server is read-only."
      />
    </div>
  );
}
