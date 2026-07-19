/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import 'server-only';

interface InvoicePdfInput {
  eventName: string;
  brandColor?: string | null;
  invoiceNumber: string;
  company: string;
  contactName: string;
  billingAddress: string;
  purchaseOrderNumber: string | null;
  taxId: string | null;
  amountCents: number;
  currency: string;
  issuedAt: Date;
  dueAt: Date;
  paidAt: Date | null;
}

const pdfText = (value: string) =>
  value
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '')
    .replaceAll('\\', '\\\\')
    .replaceAll('(', '\\(')
    .replaceAll(')', '\\)');

const money = (cents: number, currency: string) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: currency.toUpperCase(),
  }).format(cents / 100);

const date = (value: Date) =>
  value.toLocaleDateString('en-US', { timeZone: 'UTC' });

/** Dependency-free single-page PDF so self-hosted installs need no PDF service. */
export function renderInvoicePdf(input: InvoicePdfInput): Buffer {
  const status = input.paidAt ? `PAID ${date(input.paidAt)}` : 'OUTSTANDING';
  const lines = [
    input.eventName,
    'CONFERENCE REGISTRATION INVOICE',
    '',
    `Invoice: ${input.invoiceNumber}`,
    `Issued: ${date(input.issuedAt)}`,
    `Due: ${date(input.dueAt)}`,
    `Status: ${status}`,
    '',
    'BILL TO',
    input.company,
    input.contactName,
    ...input.billingAddress.split(/\r?\n/).filter(Boolean),
    ...(input.purchaseOrderNumber ? [`PO number: ${input.purchaseOrderNumber}`] : []),
    ...(input.taxId ? [`Tax / VAT ID: ${input.taxId}`] : []),
    '',
    'Conference registration',
    `Amount due: ${money(input.amountCents, input.currency)}`,
    '',
    'Thank you. Contact the event organizer with payment questions.',
  ];
  const color = /^#[0-9a-f]{6}$/i.test(input.brandColor ?? '')
    ? [1, 3, 5].map((start) => parseInt(input.brandColor!.slice(start, start + 2), 16) / 255)
    : [0.12, 0.2, 0.45];
  const commands = `${color.join(' ')} rg 0 778 612 14 re f\n` + lines.map((line, index) => {
    const size = index === 0 ? 20 : index === 1 ? 14 : 11;
    const y = 760 - index * 25;
    return `BT /F1 ${size} Tf 54 ${y} Td (${pdfText(line)}) Tj ET`;
  }).join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(commands)} >>\nstream\n${commands}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let output = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(output));
    output += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(output);
  output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  output += offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  output += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(output, 'binary');
}
