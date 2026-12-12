-- ─────────────────────────────────────────────────────────────
-- ConvictionSignal: declare the outcome-filter indexes
--
-- src/lib/conviction/track-record.ts filters on `outcome`:
--   line  72: where: { price: { not: null }, outcome: null, emittedAt: { lt: cutoff } }
--   line 131: where: { outcome: { in: ['win', 'loss'] } }
--
-- These two indexes exist in the live database (and are used — 6 and 1
-- idx_scan respectively) but were never declared in prisma/schema.prisma,
-- so a fresh deploy built from schema would lack them and fall back to
-- sequential scans. Schema now declares them; this migration brings any
-- other environment to parity.
--
-- Idempotent: IF NOT EXISTS on both.
--
-- Guarded on table existence: Prisma applies migrations in lexicographic
-- order, so this "2026..." directory runs BEFORE add_conviction_signal_20260901
-- on a fresh database and would fail with 42P01. On databases where the
-- table already exists the indexes are created as intended.
-- ─────────────────────────────────────────────────────────────

DO $$
BEGIN
  IF to_regclass('"ConvictionSignal"') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS "ConvictionSignal_emittedAt_outcome_idx"
      ON "ConvictionSignal"("emittedAt", "outcome");
    CREATE INDEX IF NOT EXISTS "ConvictionSignal_market_outcome_conviction_idx"
      ON "ConvictionSignal"("market", "outcome", "conviction");
  END IF;
END
$$;
