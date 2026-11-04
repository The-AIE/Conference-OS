/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from "react";
import { fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "../helpers/component-render";

const save = vi.hoisted(() => vi.fn());
vi.mock(
  "@/app/(admin)/organizer/events/[slug]/settings/actions/email-notifications",
  () => ({ saveOrganizerEmailSettings: save }),
);

import EmailNotificationsSection from "@/app/(admin)/organizer/events/[slug]/settings/sections/email-notifications";
import { parseOrganizerEmailSettings } from "@/lib/organizer-notifications/settings";

describe("organizer email notification settings interface", () => {
  beforeEach(() => save.mockReset());

  it("submits typed recipients and trigger choices and confirms the saved result", async () => {
    save.mockResolvedValue({
      success: true,
      settings: {
        ...parseOrganizerEmailSettings(null),
        recipients: ["one@example.com", "two@example.com"],
        registrations: true,
      },
    });
    render(
      createElement(EmailNotificationsSection, {
        eventSlug: "test-event",
        initialSettings: parseOrganizerEmailSettings(null),
        configured: true,
      }),
    );
    fireEvent.change(screen.getByLabelText("Recipients"), {
      target: { value: "one@example.com,\ntwo@example.com" },
    });
    fireEvent.click(
      screen.getByRole("checkbox", { name: /New registrations/ }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Save email notifications" }),
    );
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "Email notification settings saved.",
      ),
    );
    expect(save).toHaveBeenCalledWith("test-event", {
      recipients: ["one@example.com", "two@example.com"],
      registrations: true,
      cfp: false,
    });
    expect(
      (screen.getByLabelText("Recipients") as HTMLTextAreaElement).value,
    ).toBe("one@example.com\ntwo@example.com");
  });

  it("shows a failed save and retains the edited recipient list", async () => {
    save.mockResolvedValue({
      success: false,
      error: "Please enter a valid email address.",
    });
    render(
      createElement(EmailNotificationsSection, {
        eventSlug: "test-event",
        initialSettings: parseOrganizerEmailSettings(null),
        configured: true,
      }),
    );
    fireEvent.change(screen.getByLabelText("Recipients"), {
      target: { value: "invalid" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Save email notifications" }),
    );
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "valid email address",
      ),
    );
    expect(
      (screen.getByLabelText("Recipients") as HTMLTextAreaElement).value,
    ).toBe("invalid");
  });

  it("disables editing in demo mode and explains why", () => {
    render(
      createElement(EmailNotificationsSection, {
        eventSlug: "demo",
        initialSettings: parseOrganizerEmailSettings(null),
        configured: false,
        readOnly: true,
      }),
    );
    expect(
      screen.getByText(/Notification settings are hidden in demo mode/),
    ).toBeTruthy();
    expect(screen.getByRole("button").closest("fieldset")?.disabled).toBe(true);
    expect(save).not.toHaveBeenCalled();
  });
});
