-- Bilan financier et transactions du Super Admin : agrégats par période de paiement et d'écriture.

-- CreateIndex
CREATE INDEX "payments_status_paid_at_idx" ON "payments"("status", "paid_at");

-- CreateIndex
CREATE INDEX "payments_created_at_idx" ON "payments"("created_at");

-- CreateIndex
CREATE INDEX "ledger_entries_type_created_at_idx" ON "ledger_entries"("type", "created_at");

-- CreateIndex
CREATE INDEX "withdrawals_status_paid_at_idx" ON "withdrawals"("status", "paid_at");
