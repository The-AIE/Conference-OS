-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
ALTER TABLE "DataSubjectRequest" ADD COLUMN     "activeErasureKey" TEXT;
