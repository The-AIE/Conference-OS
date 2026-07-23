/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";

const registration: ReportRegistration = {
  order: 140,
  meta: {
    key: "broadcast-performance",
    label: "Broadcast Performance",
    description:
      "Per-broadcast messaging outcomes: audience size, delivered/failed by channel, opens/clicks when tracked, bounce and attributed opt-out counts.",
    category: "Communications",
    columns: [
      { key: "sentAt", label: "Sent" },
      { key: "subject", label: "Subject / Label" },
      { key: "channel", label: "Channel" },
      { key: "status", label: "Status" },
      { key: "audience", label: "Audience" },
      { key: "audienceSize", label: "Audience Size", numeric: true },
      { key: "emailSent", label: "Email Delivered", numeric: true },
      { key: "emailFailed", label: "Email Failed", numeric: true },
      { key: "emailBounced", label: "Email Bounced", numeric: true },
      { key: "emailOpened", label: "Email Opened", numeric: true },
      { key: "emailClicked", label: "Email Clicked", numeric: true },
      { key: "openRate", label: "Open Rate", numeric: true },
      { key: "clickRate", label: "Click Rate", numeric: true },
      { key: "smsSent", label: "SMS Delivered", numeric: true },
      { key: "smsFailed", label: "SMS Failed", numeric: true },
      { key: "smsBounced", label: "SMS Bounced", numeric: true },
      { key: "failedTotal", label: "Failed Total", numeric: true },
      { key: "bounceRate", label: "Bounce Rate", numeric: true },
      { key: "optOutAttributed", label: "Opt-outs (attributed)", numeric: true },
      { key: "createdAt", label: "Created" },
    ],
    filters: [
      {
        key: "channel",
        label: "Channel",
        options: [
          { value: "EMAIL", label: "Email" },
          { value: "SMS", label: "SMS" },
          { value: "BOTH", label: "Both" },
        ],
      },
      {
        key: "status",
        label: "Status",
        options: [
          { value: "DRAFT", label: "Draft" },
          { value: "SENDING", label: "Sending" },
          { value: "SENT", label: "Sent" },
          { value: "PARTIAL", label: "Partial" },
          { value: "FAILED", label: "Failed" },
        ],
      },
      { key: "from", label: "Sent from", type: "date" },
      { key: "to", label: "Sent through", type: "date" },
    ],
    note:
      "Counters use per-recipient BroadcastRecipient status when present, else Broadcast rollup fields. Opens/clicks appear only when status was updated to OPENED/CLICKED. Opt-outs are attributed when a recipient failure error mentions STOP/unsubscribe/opt-out — there is no dedicated opt-out status on recipient rows.",
  },
};

export default registration;
