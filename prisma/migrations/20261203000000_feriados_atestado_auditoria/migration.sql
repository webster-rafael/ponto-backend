-- Atestado de vários dias e atestado parcial (só algumas horas)
ALTER TABLE "public"."justifications" ADD COLUMN IF NOT EXISTS "end_date" TIMESTAMP(3);
ALTER TABLE "public"."justifications" ADD COLUMN IF NOT EXISTS "start_time" TEXT;
ALTER TABLE "public"."justifications" ADD COLUMN IF NOT EXISTS "end_time" TEXT;

-- Calendário de feriados (company_id nulo = todas as empresas)
CREATE TABLE IF NOT EXISTS "public"."holidays" (
    "id" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "name" TEXT NOT NULL,
    "company_id" TEXT,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "holidays_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "holidays_date_idx" ON "public"."holidays"("date");
ALTER TABLE "public"."holidays" DROP CONSTRAINT IF EXISTS "holidays_company_id_fkey";
ALTER TABLE "public"."holidays" ADD CONSTRAINT "holidays_company_id_fkey"
    FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Log de auditoria
CREATE TABLE IF NOT EXISTS "public"."audit_logs" (
    "id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor_type" TEXT NOT NULL,
    "actor_id" TEXT,
    "actor_name" TEXT,
    "actor_email" TEXT,
    "ip" TEXT,
    "user_agent" TEXT,
    "action" TEXT NOT NULL,
    "entity" TEXT,
    "entity_id" TEXT,
    "target_user_id" TEXT,
    "target_user_name" TEXT,
    "before" JSONB,
    "after" JSONB,
    "details" TEXT,
    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "audit_logs_created_at_idx" ON "public"."audit_logs"("created_at");
CREATE INDEX IF NOT EXISTS "audit_logs_target_user_id_idx" ON "public"."audit_logs"("target_user_id");
CREATE INDEX IF NOT EXISTS "audit_logs_actor_id_idx" ON "public"."audit_logs"("actor_id");
