-- #665: one statement; concurrent index creation must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AuditLog_invoice_capture_orderId_idx" ON "AuditLog" (("diff" #> '{orderId}')) WHERE "action" = 'invoice.capture';
