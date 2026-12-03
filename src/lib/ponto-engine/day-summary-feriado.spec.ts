import { describe, expect, it } from "vitest";
import { buildDaySummaries } from "./day-summary";

const config = {
    workScale: "5x2",
    workStartDate: null,
    entryTime: "07:30",
    lunchStart: "11:30",
    lunchEnd: "12:45",
    exitTime: "17:30",
    doesOvertime: false,
};

// 07:30-17:30 menos 1h15 de almoço = 8h45 = 525 min
const CONTRACTED = 525;

function rec(id: string, type: string, iso: string) {
    return {
        id, type, timestamp: new Date(iso),
        is_out_of_range: false, out_of_range_status: "APPROVED", out_of_range_reason: null,
        requires_schedule_justification: false, schedule_deviation_minutes: null, schedule_deviation_type: null,
        requires_overtime_justification: false, overtime_minutes: null, overtime_justification_status: null,
    };
}

describe("feriados e atestados", () => {
    it("dia sem batida e sem nada desconta a jornada", () => {
        const [d] = buildDaySummaries({ fromDateKey: "2026-12-01", toDateKey: "2026-12-01", records: [], justifications: [], config: config as any });
        expect(d.balanceMinutes).toBe(-CONTRACTED);
        expect(d.isHoliday).toBe(false);
    });

    it("feriado vira folga, sem desconto", () => {
        const [d] = buildDaySummaries({
            fromDateKey: "2026-12-01", toDateKey: "2026-12-01", records: [], justifications: [], config: config as any,
            holidays: [{ date: new Date("2026-12-01T00:00:00.000Z"), name: "Teste" }],
        });
        expect(d.isRestDay).toBe(true);
        expect(d.isHoliday).toBe(true);
        expect(d.holidayName).toBe("Teste");
        expect(d.balanceMinutes).toBe(0);
    });

    it("atestado de vários dias cobre todos os dias do período", () => {
        const days = buildDaySummaries({
            fromDateKey: "2026-12-01", toDateKey: "2026-12-04", records: [], config: config as any,
            justifications: [{ date: new Date("2026-12-01T00:00:00.000Z"), endDate: new Date("2026-12-03T00:00:00.000Z"), status: "APPROVED", reason: "Atestado médico" }],
        });
        expect(days.map((d) => d.balanceMinutes)).toEqual([0, 0, 0, -CONTRACTED]);
        expect(days[0].justifiedAbsence?.partial).toBe(false);
        expect(days[3].justifiedAbsence).toBeNull();
    });

    it("atestado parcial abona só as horas do atestado", () => {
        // Atestado 07:30-11:30 (4h). Trabalhou 12:45-17:30 (4h45). Total 8h45: saldo 0.
        const [d] = buildDaySummaries({
            fromDateKey: "2026-12-01", toDateKey: "2026-12-01", config: config as any,
            records: [rec("a", "entrada", "2026-12-01T16:45:00.000Z"), rec("b", "saida", "2026-12-01T21:30:00.000Z")],
            justifications: [{ date: new Date("2026-12-01T00:00:00.000Z"), status: "APPROVED", reason: "Consulta", startTime: "07:30", endTime: "11:30" }],
        });
        expect(d.justifiedAbsence?.partial).toBe(true);
        expect(d.balanceMinutes).toBe(0);
    });

    it("justificativa de atraso não vira atestado", () => {
        const [d] = buildDaySummaries({
            fromDateKey: "2026-12-01", toDateKey: "2026-12-01", records: [], config: config as any,
            justifications: [{ date: new Date("2026-12-01T00:00:00.000Z"), status: "APPROVED", reason: "Atraso na entrada: trânsito" }],
        });
        expect(d.justifiedAbsence).toBeNull();
    });
});
