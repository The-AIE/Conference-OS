/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from '../definition';

const registration: ReportRegistration = {
  order: 35,
  meta: {
    key: 'paid-promo-roi',
    label: 'Paid Promo ROI',
    description:
      'Paid-channel spend vs UTM-attributed registrations and cost-per-registration (Meta / Google / LinkedIn).',
    category: 'Marketing',
    columns: [
      { key: 'touch', label: 'Attribution Model' },
      { key: 'channel', label: 'Channel' },
      { key: 'source', label: 'UTM Source' },
      { key: 'medium', label: 'UTM Medium' },
      { key: 'campaign', label: 'UTM Campaign' },
      { key: 'spend', label: 'Spend', numeric: true },
      { key: 'impressions', label: 'Impressions', numeric: true },
      { key: 'clicks', label: 'Clicks', numeric: true },
      { key: 'registrations', label: 'Registrations', numeric: true },
      { key: 'costPerRegistration', label: 'Cost / Registration', numeric: true },
      { key: 'revenue', label: 'Attributed Revenue', numeric: true },
      { key: 'roas', label: 'ROAS', numeric: true },
      { key: 'spendStatus', label: 'Spend Status' },
    ],
    filters: [
      {
        key: 'touch',
        label: 'Attribution model',
        defaultValue: 'Last touch',
        omitAllOption: true,
        options: [
          { value: 'Last touch', label: 'Last touch' },
          { value: 'First touch', label: 'First touch' },
        ],
      },
      { key: 'from', label: 'Registered from', type: 'date' },
      { key: 'to', label: 'Registered through', type: 'date' },
    ],
    note:
      'Paid promo only (utm_medium paid/cpc/ppc/paid_social or known paid sources). Cost-per-registration is blank when channel spend has not been synced yet — attributed registrations still appear. Revenue matches the Marketing Attribution report cash rules (paid Stripe/invoices; free/scholarship $0).',
  },
};

export default registration;
