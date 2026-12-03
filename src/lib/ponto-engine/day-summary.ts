import { cuiabaInstant, diffInCuiabaCalendarDays, parseHHMM, toCuiabaDateKey } from "./cuiaba-time";
import { DEVIATION_LABELS } from "./deviation-labels";
import { computeIsRestDay } from "./rest-day";
import { EmployeeScheduleConfig, hasLunch, TOLERANCE_MINUTES } from "./scale-config";
import { groupIntoShifts, Shift, ShiftRecord } from "./shift-grouping";
import { buildWorkedIntervals, totalWorkedMinutes, WorkedInterval } from "./worked-minutes";

export interface DaySummaryTimeRecord {
    id: string;
    type: string;
    timestamp: Date;
    is_out_of_range: boolean;
    out_of_range_status: string;
    out_of_range_reason: string | null;
    requires_schedule_justification: boolean;
    schedule_deviation_minutes: number | null;
    schedule_deviation_type: string | null;
    requires_overtime_justification: boolean;
    overtime_minutes: number | null;
    overtime_justification_status: string | null;
}

export interface DaySummaryJustification {
    date: Date;
    status: string;
    reason?: string | null;
    /** Último dia coberto (atestado de vários dias). Sem ele, cobre só `date`. */
    endDate?: Date | null;
    /** Atestado parcial: horário "HH:MM" coberto em cada dia do período. */
    startTime?: string | null;
    endTime?: string | null;
}

export interface DaySummaryHoliday {
    date: Date;
    name: string;
}

export interface JustifiedAbsence {
    partial: boolean;
    startTime: string | null;
    endTime: string | null;
}

export interface PendingItem {
    kind: "SCHEDULE_DEVIATION" | "REST_DAY_OVERTIME" | "OUT_OF_RANGE" | "OVERTIME_TOTAL";
    recordId: string;
    status: string;
}

export interface DaySummary {
    date: string;
    isRestDay: boolean;
    isBeforeWorkStart: boolean;
    records: { id: string; type: string; timestamp: string }[];
    normalMinutes: number;
    extraMinutes: number;
    balanceMinutes: number;
    pendingJustifications: PendingItem[];
    /** Dia marcado no Calendário de feriados (conta como folga: não dá falta e o que for trabalhado vira extra). */
    isHoliday: boolean;
    holidayName: string | null;
    /** Atestado/falta justificada APROVADA cobrindo este dia (inteiro ou só algumas horas). */
    justifiedAbsence: JustifiedAbsence | null;
}

/**
 * Justification.date (e end_date / Holiday.date) é gravado como meia-noite UTC do
 * dia pretendido — a chave do dia é a parte de data em UTC, SEM converter pra
 * Cuiabá (converter joga pra 20h do dia anterior e a justificativa nunca casava
 * com o dia certo).
 */
function dateOnlyKey(date: Date): string {
    return date.toISOString().slice(0, 10);
}

const DEVIATION_REASON_PREFIXES = Object.values(DEVIATION_LABELS).map((label) => `${label} `);

/** Justificativa de desvio de horário (atraso etc.) usa a mesma tabela, mas não é falta/atestado. */
function isScheduleDeviationReason(reason: string | null | undefined): boolean {
    if (!reason) return false;
    return DEVIATION_REASON_PREFIXES.some((prefix) => reason.startsWith(prefix));
}

function findJustifiedAbsence(justifications: DaySummaryJustification[], dateKey: string): JustifiedAbsence | null {
    let partial: JustifiedAbsence | null = null;
    for (const j of justifications) {
        if (j.status !== "APPROVED" || isScheduleDeviationReason(j.reason)) continue;
        const startKey = dateOnlyKey(j.date);
        const endKey = j.endDate ? dateOnlyKey(j.endDate) : startKey;
        if (dateKey < startKey || dateKey > endKey) continue;
        const hasTimes = !!(j.startTime && j.endTime && parseHHMM(j.startTime) && parseHHMM(j.endTime));
        if (!hasTimes) return { partial: false, startTime: null, endTime: null };
        partial ??= { partial: true, startTime: j.startTime!, endTime: j.endTime! };
    }
    return partial;
}

function overlapMs(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
    return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

function isBeforeWorkStart(config: Pick<EmployeeScheduleConfig, "workStartDate">, dateKey: string): boolean {
    if (!config.workStartDate) return false;
    return diffInCuiabaCalendarDays(new Date(`${dateKey}T12:00:00.000Z`), config.workStartDate) < 0;
}

function isDayJustifiedApproved(justifications: DaySummaryJustification[], dateKey: string): boolean {
    return justifications.some((j) => dateOnlyKey(j.date) === dateKey && j.status === "APPROVED");
}

function isRecordApproved(record: DaySummaryTimeRecord, dayJustifiedApproved: boolean): boolean {
    if (record.is_out_of_range) return record.out_of_range_status === "APPROVED";
    return dayJustifiedApproved;
}

/**
 * Recorta os intervalos trabalhados do turno contra a janela programada
 * (entry_time/exit_time, tolerância de 15min) — mesma filosofia já validada no
 * dashboard (dashboard/src/lib/attendance-hours.ts computeDayMinutes), reescrita do
 * zero aqui operando sobre os intervalos de um TURNO (não um dia calendário
 * pré-filtrado), o que corrige turnos noturnos que antes ficavam truncados em dois
 * pedaços. O que cai fora da janela só vira hora extra depois de aprovado — antes
 * disso fica de fora do total (nem normal, nem extra).
 */
function computeWindowClippedMinutes(
    intervals: WorkedInterval[],
    recordsById: Map<string, DaySummaryTimeRecord>,
    windowStart: number,
    windowEnd: number,
    dayJustifiedApproved: boolean
): { normalMinutes: number; extraMinutes: number } {
    const toleranceMs = TOLERANCE_MINUTES * 60000;
    let normalMinutes = 0;
    let extraMinutes = 0;

    for (const interval of intervals) {
        const s = interval.start.getTime();
        const e = interval.end.getTime();

        const beforeMinutes = Math.max(0, Math.min(e, windowStart) - s) / 60000;
        const normStart = Math.max(s, windowStart);
        const normEnd = Math.min(e, windowEnd);
        normalMinutes += Math.max(0, normEnd - normStart) / 60000;
        const afterMinutes = Math.max(0, e - Math.max(s, windowEnd)) / 60000;

        const openRecord = recordsById.get(interval.openRecordId);
        const closeRecord = recordsById.get(interval.closeRecordId);

        if (beforeMinutes * 60000 <= toleranceMs) {
            normalMinutes += beforeMinutes;
        } else if (openRecord && isRecordApproved(openRecord, dayJustifiedApproved)) {
            extraMinutes += beforeMinutes;
        }

        if (afterMinutes * 60000 <= toleranceMs) {
            normalMinutes += afterMinutes;
        } else if (closeRecord && isRecordApproved(closeRecord, dayJustifiedApproved)) {
            extraMinutes += afterMinutes;
        }
    }

    return { normalMinutes, extraMinutes };
}

function computeContractedMinutes(windowStart: number, windowEnd: number, lunchDurationMinutes: number): number {
    return Math.max(0, (windowEnd - windowStart) / 60000 - lunchDurationMinutes);
}

/**
 * Saldo do dia = tempo trabalhado (já excluindo o almoço, via os intervalos reais)
 * menos a carga contratada (janela entrada→saída menos o almoço). Entrada atrasada
 * ou saída antecipada dentro dos 15min de tolerância não desconta nada (conta como
 * se tivesse batido no horário certo); além da tolerância, desconta só o excedente
 * de verdade — nunca a jornada inteira.
 */
function computeBalanceMinutes(
    dayIntervals: WorkedInterval[],
    windowStart: number,
    windowEnd: number,
    lunchDurationMinutes: number
): number {
    const contractedMinutes = computeContractedMinutes(windowStart, windowEnd, lunchDurationMinutes);
    const total = totalWorkedMinutes(dayIntervals);
    if (dayIntervals.length === 0) return -contractedMinutes;

    const toleranceMs = TOLERANCE_MINUTES * 60000;
    const sorted = [...dayIntervals].sort((a, b) => a.start.getTime() - b.start.getTime());
    const first = sorted[0];
    const last = sorted[sorted.length - 1];

    const lateStartMs = Math.max(0, first.start.getTime() - windowStart);
    const earlyEndMs = Math.max(0, windowEnd - last.end.getTime());
    const forgivenMinutes =
        (lateStartMs <= toleranceMs ? lateStartMs : 0) / 60000 +
        (earlyEndMs <= toleranceMs ? earlyEndMs : 0) / 60000;

    return total + forgivenMinutes - contractedMinutes;
}

function buildPendingItems(records: DaySummaryTimeRecord[]): PendingItem[] {
    const items: PendingItem[] = [];
    for (const r of records) {
        if (r.requires_schedule_justification) {
            items.push({
                kind: "SCHEDULE_DEVIATION",
                recordId: r.id,
                status: r.is_out_of_range ? r.out_of_range_status : "PENDING",
            });
        }
        if (r.is_out_of_range) {
            items.push({
                kind: r.out_of_range_reason?.startsWith("Hora extra em dia de folga") ? "REST_DAY_OVERTIME" : "OUT_OF_RANGE",
                recordId: r.id,
                status: r.out_of_range_status,
            });
        }
        if (r.requires_overtime_justification) {
            items.push({ kind: "OVERTIME_TOTAL", recordId: r.id, status: r.overtime_justification_status ?? "PENDING" });
        }
    }
    return items;
}

/**
 * Monta o resumo dia-a-dia de um colaborador pra um intervalo [fromDateKey,
 * toDateKey] — usado tanto pelo export individual quanto pela Folha de Presença em
 * lote. `records` deve cobrir uma janela com folga antes/depois do intervalo (pra
 * turnos que atravessam a virada do intervalo não ficarem cortados).
 */
export function buildDaySummaries(params: {
    fromDateKey: string;
    toDateKey: string;
    records: DaySummaryTimeRecord[];
    justifications: DaySummaryJustification[];
    config: EmployeeScheduleConfig;
    /** Feriados que valem pra este colaborador (os de todas as empresas + os da empresa dele). */
    holidays?: DaySummaryHoliday[];
}): DaySummary[] {
    const { fromDateKey, toDateKey, records, justifications, config } = params;
    const holidayByDateKey = new Map<string, string>();
    for (const h of params.holidays ?? []) {
        const key = dateOnlyKey(h.date);
        if (!holidayByDateKey.has(key)) holidayByDateKey.set(key, h.name);
    }

    const shiftRecords: ShiftRecord[] = records.map((r) => ({ id: r.id, type: r.type, timestamp: r.timestamp }));
    const shifts = groupIntoShifts(shiftRecords, config);
    const recordsById = new Map(records.map((r) => [r.id, r]));
    const shiftsByDateKey = new Map<string, Shift[]>();
    for (const shift of shifts) {
        const list = shiftsByDateKey.get(shift.startDateKey) ?? [];
        list.push(shift);
        shiftsByDateKey.set(shift.startDateKey, list);
    }

    const entryHHMM = config.entryTime ? parseHHMM(config.entryTime) : null;
    const exitHHMM = config.exitTime ? parseHHMM(config.exitTime) : null;
    const entryMinutes = entryHHMM ? entryHHMM.hours * 60 + entryHHMM.minutes : null;
    const exitMinutes = exitHHMM ? exitHHMM.hours * 60 + exitHHMM.minutes : null;

    // A carga contratada do dia é a janela entrada→saída MENOS o almoço — sem isso, o
    // saldo descontava a hora de almoço inteira todo santo dia, mesmo pra quem bateu
    // ponto certinho (bug real: 5x2 com 1h15 de almoço aparecia com -1h15 de saldo
    // mesmo tendo cumprido a jornada inteira).
    let lunchDurationMinutes = 0;
    let lunchStartMinutes: number | null = null;
    let lunchEndMinutes: number | null = null;
    if (hasLunch(config)) {
        const lunchStartHHMM = config.lunchStart ? parseHHMM(config.lunchStart) : null;
        const lunchEndHHMM = config.lunchEnd ? parseHHMM(config.lunchEnd) : null;
        if (lunchStartHHMM && lunchEndHHMM) {
            lunchStartMinutes = lunchStartHHMM.hours * 60 + lunchStartHHMM.minutes;
            lunchEndMinutes = lunchEndHHMM.hours * 60 + lunchEndHHMM.minutes;
            lunchDurationMinutes = Math.max(0, lunchEndMinutes - lunchStartMinutes);
        }
    }

    const summaries: DaySummary[] = [];
    for (let cursor = new Date(`${fromDateKey}T12:00:00.000Z`); toCuiabaDateKey(cursor) <= toDateKey; cursor = new Date(cursor.getTime() + 24 * 60 * 60 * 1000)) {
        const dateKey = toCuiabaDateKey(cursor);
        const dayShifts = shiftsByDateKey.get(dateKey) ?? [];
        const dayRecordEntities = dayShifts.flatMap((s) => s.records.map((r) => recordsById.get(r.id)!).filter(Boolean));
        const dayIntervals = dayShifts.flatMap((s) => buildWorkedIntervals(s.records));
        const total = totalWorkedMinutes(dayIntervals);

        const holidayName = holidayByDateKey.get(dateKey) ?? null;
        // Feriado conta como folga: não gera falta e o que for trabalhado vira extra.
        const restDay = computeIsRestDay(config, cursor) || holidayName !== null;
        const beforeStart = isBeforeWorkStart(config, dateKey);
        const justifiedAbsence = restDay ? null : findJustifiedAbsence(justifications, dateKey);

        let normalMinutes = 0;
        let extraMinutes = 0;
        let balanceMinutes = 0;

        if (restDay) {
            extraMinutes = total;
            balanceMinutes = total;
        } else if (entryMinutes == null || exitMinutes == null) {
            normalMinutes = total;
        } else {
            const windowStart = new Date(`${dateKey}T00:00:00.000Z`).getTime() + 4 * 60 * 60 * 1000 + entryMinutes * 60000;
            // Turno noturno (exit <= entry em minutos-do-dia): janela de saída cai no
            // dia seguinte — mesma convenção de overtime.ts/schedule-window.ts.
            const windowEndSameDayMinutes = exitMinutes <= entryMinutes ? exitMinutes + 24 * 60 : exitMinutes;
            const windowEnd = new Date(`${dateKey}T00:00:00.000Z`).getTime() + 4 * 60 * 60 * 1000 + windowEndSameDayMinutes * 60000;
            const dayJustifiedApproved = isDayJustifiedApproved(justifications, dateKey);
            const clipped = computeWindowClippedMinutes(dayIntervals, recordsById, windowStart, windowEnd, dayJustifiedApproved);
            normalMinutes = clipped.normalMinutes;
            extraMinutes = clipped.extraMinutes;
            balanceMinutes = computeBalanceMinutes(dayIntervals, windowStart, windowEnd, lunchDurationMinutes);

            // does_overtime=true substitui a coluna única de "Hora Extra" pelo novo
            // cálculo (excedente sobre a carga contratada, já computado e persistido na
            // batida de saída) em vez do cálculo de janela acima — decisão #6 do plano:
            // uma coluna só. O saldo é sempre bruto (reflete o tempo trabalhado de
            // verdade), mas a hora extra só ENTRA nesse saldo depois que o RH aprova —
            // enquanto pendente ou reprovada, ela simplesmente não conta (nem a favor,
            // nem contra), igual já acontecia em normalMinutes/extraMinutes.
            if (config.doesOvertime) {
                const overtimeRecords = dayRecordEntities.filter((r) => r.requires_overtime_justification);
                const approvedOvertimeMinutes = overtimeRecords
                    .filter((r) => r.overtime_justification_status === "APPROVED")
                    .reduce((sum, r) => sum + (r.overtime_minutes ?? 0), 0);
                const pendingOrRejectedOvertimeMinutes = overtimeRecords
                    .filter((r) => r.overtime_justification_status !== "APPROVED")
                    .reduce((sum, r) => sum + (r.overtime_minutes ?? 0), 0);

                extraMinutes = approvedOvertimeMinutes;
                normalMinutes = Math.max(0, total - approvedOvertimeMinutes - pendingOrRejectedOvertimeMinutes);
                const contractedMinutes = computeContractedMinutes(windowStart, windowEnd, lunchDurationMinutes);
                balanceMinutes = normalMinutes + extraMinutes - contractedMinutes;
            }

            // Atestado aprovado abona: o dia inteiro não desconta nada; o parcial
            // devolve as horas do atestado que caem dentro da jornada (fora o almoço).
            if (justifiedAbsence && balanceMinutes < 0) {
                if (!justifiedAbsence.partial) {
                    balanceMinutes = 0;
                } else {
                    const base = new Date(`${dateKey}T00:00:00.000Z`).getTime() + 4 * 60 * 60 * 1000;
                    const s = parseHHMM(justifiedAbsence.startTime!)!;
                    const e = parseHHMM(justifiedAbsence.endTime!)!;
                    const absStart = base + (s.hours * 60 + s.minutes) * 60000;
                    let absEnd = base + (e.hours * 60 + e.minutes) * 60000;
                    if (absEnd <= absStart) absEnd += 24 * 60 * 60000;
                    let coveredMs = overlapMs(absStart, absEnd, windowStart, windowEnd);
                    if (lunchStartMinutes != null && lunchEndMinutes != null) {
                        coveredMs -= overlapMs(
                            absStart,
                            absEnd,
                            base + lunchStartMinutes * 60000,
                            base + lunchEndMinutes * 60000
                        );
                    }
                    const coveredMinutes = Math.max(0, coveredMs) / 60000;
                    balanceMinutes = Math.min(0, balanceMinutes + coveredMinutes);
                }
            }
        }

        summaries.push({
            date: dateKey,
            isRestDay: restDay,
            isBeforeWorkStart: beforeStart,
            records: dayRecordEntities.map((r) => ({ id: r.id, type: r.type, timestamp: r.timestamp.toISOString() })),
            normalMinutes,
            extraMinutes,
            balanceMinutes,
            pendingJustifications: buildPendingItems(dayRecordEntities),
            isHoliday: holidayName !== null,
            holidayName,
            justifiedAbsence,
        });
    }

    return summaries;
}
