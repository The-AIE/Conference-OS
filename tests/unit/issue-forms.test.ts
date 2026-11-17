/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { load } from "js-yaml";
import { describe, expect, it } from "vitest";

type ExpectedField = {
  id: string;
  type: "textarea" | "input";
};

function readMapping(relativePath: string): Record<string, unknown> {
  const absolute = resolve(process.cwd(), relativePath);
  const parsed = load(readFileSync(absolute, "utf8"));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${relativePath} did not parse to a mapping`);
  }
  return parsed as Record<string, unknown>;
}

function assertIssueForm(
  relativePath: string,
  expected: {
    name: string;
    description: string;
    labels: string[];
    fields: ExpectedField[];
  },
): void {
  const form = readMapping(relativePath);
  if (typeof form.name !== "string" || form.name.length <= 3) {
    throw new Error(`${relativePath} name must be a string longer than 3 characters`);
  }
  expect(form.name).toBe(expected.name);
  if (typeof form.description !== "string" || form.description.length === 0) {
    throw new Error(`${relativePath} description is missing`);
  }
  expect(form.description).toBe(expected.description);
  expect(form.labels).toEqual(expected.labels);
  if (!Array.isArray(form.body)) {
    throw new Error(`${relativePath} body is not an array`);
  }
  expect(form.body).toHaveLength(expected.fields.length);

  form.body.forEach((field, index) => {
    if (field === null || typeof field !== "object" || Array.isArray(field)) {
      throw new Error(`${relativePath} body[${index}] is not a mapping`);
    }
    const item = field as Record<string, unknown>;
    const wanted = expected.fields[index];
    if (item.type !== wanted.type) {
      throw new Error(`${relativePath} body[${index}].type is missing or wrong`);
    }
    if (item.id !== wanted.id) {
      throw new Error(`${relativePath} body[${index}].id is missing or wrong`);
    }
    const attributes = item.attributes;
    if (attributes === null || typeof attributes !== "object" || Array.isArray(attributes)) {
      throw new Error(`${relativePath} body[${index}].attributes is missing`);
    }
    const label = (attributes as Record<string, unknown>).label;
    if (typeof label !== "string" || label.length === 0) {
      throw new Error(`${relativePath} body[${index}].attributes.label is missing`);
    }
    const validations = item.validations;
    if (validations === null || typeof validations !== "object" || Array.isArray(validations)) {
      throw new Error(`${relativePath} body[${index}].validations is missing`);
    }
    if ((validations as Record<string, unknown>).required !== true) {
      throw new Error(`${relativePath} body[${index}].validations.required is not true`);
    }
  });
}

describe("GitHub issue forms", () => {
  it("bug.yml is a required-field bug report", () => {
    assertIssueForm(".github/ISSUE_TEMPLATE/bug.yml", {
      name: "Bug report",
      description: "Report something that is broken",
      labels: ["bug"],
      fields: [
        { id: "summary", type: "textarea" },
        { id: "steps", type: "textarea" },
        { id: "expected-actual", type: "textarea" },
        { id: "version", type: "input" },
      ],
    });
  });

  it("feature.yml is a required-field feature request", () => {
    assertIssueForm(".github/ISSUE_TEMPLATE/feature.yml", {
      name: "Feature request",
      description: "Propose a change that solves a real problem",
      labels: ["enhancement"],
      fields: [
        { id: "problem", type: "textarea" },
        { id: "outcome", type: "textarea" },
      ],
    });
  });

  it("config.yml disables blank issues and points vulnerabilities at SECURITY.md", () => {
    const config = readMapping(".github/ISSUE_TEMPLATE/config.yml");
    expect(config.blank_issues_enabled).toBe(false);
    if (!Array.isArray(config.contact_links) || config.contact_links.length !== 1) {
      throw new Error("config.yml must have exactly one contact_links entry");
    }
    const link = config.contact_links[0];
    if (link === null || typeof link !== "object" || Array.isArray(link)) {
      throw new Error("config.yml contact_links[0] is not a mapping");
    }
    const entry = link as Record<string, unknown>;
    for (const key of ["name", "url", "about"] as const) {
      if (typeof entry[key] !== "string" || (entry[key] as string).length === 0) {
        throw new Error(`config.yml contact_links[0].${key} is missing`);
      }
    }
    expect(entry.name).toBe("Report a security vulnerability");
    expect(entry.url).toBe(
      "https://github.com/The-AIE/Conference-OS/blob/main/SECURITY.md",
    );
    expect(entry.about).toBe(
      "Do not open a public issue for a vulnerability. Follow SECURITY.md.",
    );
  });
});
