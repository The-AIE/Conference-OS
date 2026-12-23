/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from "react";
import { fireEvent, waitFor } from "@testing-library/react";
import { render, screen } from "../helpers/component-render";
import { beforeEach, expect, it, vi } from "vitest";
const ui = vi.hoisted(() => ({ erase: vi.fn(), refresh: vi.fn(), error: vi.fn(), success: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: ui.refresh }) }));
vi.mock("sonner", () => ({ toast: { error: ui.error, success: ui.success } }));
vi.mock("@/app/(admin)/organizer/compliance/data-requests/actions", () => ({ eraseDataSubjectAction: ui.erase, exportDataSubjectAction: vi.fn() }));
import { DataRequestsClient } from "@/app/(admin)/organizer/compliance/data-requests/data-requests-client";
beforeEach(() => vi.clearAllMocks());
it.each([
 "ERASURE_VERIFICATION_INCOMPLETE",
 "ERASURE_TRANSACTION_TIMEOUT",
 "A volunteer waiver was found after erasure writes were committed; manual review required; erasure is partially applied.",
])("refreshes the ledger and keeps confirmation open after %s", async error => {
 ui.erase.mockResolvedValue({ success: false, error });
 render(createElement(DataRequestsClient, { requests: [] }));
 fireEvent.change(screen.getAllByLabelText("Subject email").find(input => input.id === "erase-email")!, { target: { value: "ada@example.test" } });
 fireEvent.click(screen.getByRole("button", { name: "Start erasure…" }));
 fireEvent.change(screen.getByLabelText("Confirmation phrase"), { target: { value: "ERASE ada@example.test" } });
 fireEvent.click(screen.getByRole("button", { name: "Erase permanently" }));
 await waitFor(() => expect(ui.error).toHaveBeenCalledWith(error));
 expect(ui.erase).toHaveBeenCalledWith("ada@example.test", "ERASE ada@example.test");
 expect(ui.success).not.toHaveBeenCalled();
 expect(ui.refresh).toHaveBeenCalledOnce();
 expect(screen.getByRole("dialog", { name: "Confirm irreversible erasure" })).toBeTruthy();
});
