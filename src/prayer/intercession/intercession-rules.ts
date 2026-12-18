import { IntercessionMode } from '../../generated/prisma/client';

/** Règles pures des intercesseurs (calendrier, créneaux, limites) : testées unitairement. */

export const INTERCESSOR_BIO_MAX = 500;
export const INTERCESSOR_NAME_MIN = 2;
export const INTERCESSOR_NAME_MAX = 80;
export const COMMITMENT_NOTE_MAX = 280;
export const COMMITMENT_DAYS_MIN = 1;
export const COMMITMENT_DAYS_MAX = 40;
export const COMMITMENT_TIMES_MIN = 1;
export const COMMITMENT_TIMES_MAX = 3;
export const INTERCESSOR_REPORT_REASON_MAX = 500;

/** Limites par défaut (réglables par pays par le Super Admin). */
export const DEFAULT_INTERCESSORS_PER_REQUEST = 10;
export const DEFAULT_REQUESTS_PER_INTERCESSOR = 15;

/** Intervalle de la tâche de rappels. */
export const REMINDER_INTERVAL_MS = 5 * 60_000;
/** Un créneau dû depuis plus longtemps n'est plus rappelé (après une panne, pas de rafale). */
export const REMINDER_GRACE_MS = 3 * 60 * 60_000;

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const isValidTime = (t: unknown): t is string =>
  typeof t === 'string' && TIME_RE.test(t);

/** Heures triées et sans doublon. */
export const normalizeTimes = (times: string[]): string[] =>
  [...new Set(times)].sort();

// ── Fuseaux horaires ────────────────────────────────────────────

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(tz, f);
  }
  return f;
}

function parts(date: Date, tz: string) {
  const out: Record<string, string> = {};
  for (const p of formatter(tz).formatToParts(date)) out[p.type] = p.value;
  return {
    y: Number(out.year),
    m: Number(out.month),
    d: Number(out.day),
    h: Number(out.hour),
    mi: Number(out.minute),
  };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Jour et heure locaux (AAAA-MM-JJ, HH:mm) d'un instant dans un fuseau IANA. */
export function localParts(
  date: Date,
  tz: string,
): { date: string; time: string } {
  const p = parts(date, tz);
  return {
    date: `${p.y}-${pad(p.m)}-${pad(p.d)}`,
    time: `${pad(p.h)}:${pad(p.mi)}`,
  };
}

/** Écart (ms) entre l'heure locale et UTC à cet instant. */
function offsetMs(utcMs: number, tz: string): number {
  const p = parts(new Date(utcMs), tz);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi);
  return asUtc - Math.floor(utcMs / 60_000) * 60_000;
}

/** Instant UTC correspondant à un jour et une heure locaux (AAAA-MM-JJ, HH:mm). */
export function zonedToUtc(date: string, time: string, tz: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const naive = Date.UTC(y, m - 1, d, h, mi);
  let result = naive - offsetMs(naive, tz);
  result = naive - offsetMs(result, tz);
  return new Date(result);
}

/** Ajoute des jours à une date AAAA-MM-JJ. */
export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

// ── Calendrier d'un engagement ──────────────────────────────────

export interface ScheduleInput {
  mode: IntercessionMode;
  days?: number;
  times: string[];
}

export interface Schedule {
  mode: IntercessionMode;
  days: number;
  times: string[];
  startsAt: Date;
  endsAt: Date;
  firstDate: string;
  lastDate: string;
}

/** Nombre de jours effectif : ONCE = 1 jour, DAILY = `days` (1 à 40). */
export function effectiveDays(mode: IntercessionMode, days?: number): number {
  if (mode === IntercessionMode.ONCE) return 1;
  return Math.min(
    COMMITMENT_DAYS_MAX,
    Math.max(COMMITMENT_DAYS_MIN, Math.trunc(days ?? COMMITMENT_DAYS_MIN)),
  );
}

/**
 * Premier jour local : aujourd'hui s'il reste un créneau après `from`, sinon demain
 * (un engagement pris à 22 h pour 8 h commence demain).
 */
export function firstLocalDate(from: Date, times: string[], tz: string) {
  const today = localParts(from, tz).date;
  const hasSlotToday = times.some(
    (t) => zonedToUtc(today, t, tz).getTime() > from.getTime(),
  );
  return hasSlotToday ? today : addDays(today, 1);
}

/**
 * Calendrier d'un engagement pris à `now` : `endsAt` est minuit (heure locale) qui suit le dernier
 * jour de prière.
 */
export function computeSchedule(
  input: ScheduleInput,
  tz: string,
  now = new Date(),
): Schedule {
  const times = normalizeTimes(input.times);
  const days = effectiveDays(input.mode, input.days);
  const firstDate = firstLocalDate(now, times, tz);
  const lastDate = addDays(firstDate, days - 1);
  return {
    mode: input.mode,
    days,
    times,
    startsAt: now,
    endsAt: zonedToUtc(addDays(lastDate, 1), '00:00', tz),
    firstDate,
    lastDate,
  };
}

export interface DueSlot {
  localDate: string;
  time: string;
  at: Date;
}

/**
 * Créneaux à rappeler maintenant : échus (≤ now), postérieurs au début de l'engagement, dans
 * la période et pas plus anciens que le délai de grâce. Pure : l'idempotence est assurée en base.
 */
export function dueSlots(
  c: { startsAt: Date; endsAt: Date; times: string[] },
  tz: string,
  now = new Date(),
  graceMs = REMINDER_GRACE_MS,
): DueSlot[] {
  if (now.getTime() >= c.endsAt.getTime() + graceMs) return [];
  const first = firstLocalDate(c.startsAt, c.times, tz);
  const last = localParts(new Date(c.endsAt.getTime() - 1), tz).date;
  const candidates = [
    ...new Set([
      localParts(new Date(now.getTime() - graceMs), tz).date,
      localParts(now, tz).date,
    ]),
  ];
  const out: DueSlot[] = [];
  for (const localDate of candidates) {
    if (localDate < first || localDate > last) continue;
    for (const time of c.times) {
      const at = zonedToUtc(localDate, time, tz);
      if (
        at.getTime() > c.startsAt.getTime() &&
        at.getTime() <= now.getTime() &&
        now.getTime() - at.getTime() <= graceMs
      ) {
        out.push({ localDate, time, at });
      }
    }
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

// ── Limites ─────────────────────────────────────────────────────

export type CommitRefusal = 'REQUEST_FULL' | 'INTERCESSOR_FULL' | null;

/** Applique les deux limites (par sujet et par intercesseur). */
export function commitRefusal(p: {
  activeOnRequest: number;
  perRequestMax: number;
  activeForIntercessor: number;
  perIntercessorMax: number;
}): CommitRefusal {
  if (p.activeOnRequest >= p.perRequestMax) return 'REQUEST_FULL';
  if (p.activeForIntercessor >= p.perIntercessorMax) return 'INTERCESSOR_FULL';
  return null;
}

// ── Assiduité ───────────────────────────────────────────────────

export type SlotState = 'PRAYED' | 'MISSED' | 'UPCOMING';

export interface AttendanceSummary {
  plannedSlots: number;
  /** Créneaux passés à ce jour (ou déjà pointés) */
  dueSlots: number;
  prayedSlots: number;
  /** Passés non pointés, au-delà de la tolérance de 3 h */
  missedSlots: number;
  /** prayed / due en %, null si rien n'est encore dû */
  rate: number | null;
}

export interface Attendance extends AttendanceSummary {
  days: {
    date: string;
    slots: { time: string; state: SlotState; checkedAt?: Date }[];
  }[];
}

export interface AttendanceInput {
  startsAt: Date;
  endsAt: Date;
  endedAt?: Date | null;
  times: string[];
}

export interface CheckInKey {
  localDate: string;
  time: string;
  createdAt?: Date;
}

export const attendanceRate = (prayed: number, due: number): number | null =>
  due > 0 ? Math.min(100, Math.round((prayed / due) * 100)) : null;

/**
 * Assiduité d'un engagement. Créneaux prévus : ceux postérieurs au début de l'engagement et, s'il
 * s'est terminé avant l'heure, antérieurs à sa fin (sauf déjà pointés). Un créneau non pointé est
 * « à venir » jusqu'à 3 h après son heure, puis « manqué » ; un engagement terminé ne laisse plus
 * rien « à venir ».
 */
export function computeAttendance(
  c: AttendanceInput,
  checkIns: CheckInKey[],
  tz: string,
  now = new Date(),
  graceMs = REMINDER_GRACE_MS,
): Attendance {
  const first = firstLocalDate(c.startsAt, c.times, tz);
  const last = localParts(new Date(c.endsAt.getTime() - 1), tz).date;
  const done = new Map(checkIns.map((k) => [`${k.localDate}|${k.time}`, k]));
  const ended = c.endedAt && c.endedAt.getTime() < c.endsAt.getTime();
  const days: Attendance['days'] = [];
  let planned = 0;
  let due = 0;
  let prayed = 0;
  let missed = 0;
  for (let d = first; d <= last; d = addDays(d, 1)) {
    const slots: Attendance['days'][number]['slots'] = [];
    for (const time of normalizeTimes(c.times)) {
      const at = zonedToUtc(d, time, tz).getTime();
      const hit = done.get(`${d}|${time}`);
      if (
        !hit &&
        (at <= c.startsAt.getTime() || (ended && at > c.endedAt!.getTime()))
      ) {
        continue;
      }
      planned += 1;
      let state: SlotState;
      if (hit) {
        state = 'PRAYED';
        prayed += 1;
        due += 1;
      } else if (
        at + graceMs <= now.getTime() ||
        (ended && c.endedAt!.getTime() >= at)
      ) {
        state = 'MISSED';
        missed += 1;
        due += 1;
      } else {
        state = 'UPCOMING';
        if (at <= now.getTime()) due += 1;
      }
      slots.push({
        time,
        state,
        ...(hit?.createdAt ? { checkedAt: hit.createdAt } : {}),
      });
    }
    if (slots.length > 0) days.push({ date: d, slots });
  }
  return {
    plannedSlots: planned,
    dueSlots: due,
    prayedSlots: prayed,
    missedSlots: missed,
    rate: attendanceRate(prayed, due),
    days,
  };
}

export const attendanceSummary = (a: Attendance): AttendanceSummary => ({
  plannedSlots: a.plannedSlots,
  dueSlots: a.dueSlots,
  prayedSlots: a.prayedSlots,
  missedSlots: a.missedSlots,
  rate: a.rate,
});

/** On peut pointer un créneau à partir de 30 min avant son heure. */
export const CHECK_IN_EARLY_MS = 30 * 60_000;

/** État d'ouverture d'un créneau au pointage : trop tôt, ouvert ou passé (plus de 3 h après). */
export type CheckInWindow = 'EARLY' | 'OPEN' | 'CLOSED';

export function checkInWindow(
  at: Date,
  now = new Date(),
  graceMs = REMINDER_GRACE_MS,
): CheckInWindow {
  const t = now.getTime();
  if (t < at.getTime() - CHECK_IN_EARLY_MS) return 'EARLY';
  if (t >= at.getTime() + graceMs) return 'CLOSED';
  return 'OPEN';
}

export interface CheckInSlot {
  localDate: string;
  time: string;
}

/**
 * Créneau à pointer : ouvert (de 30 min avant à 3 h après son heure), dans la période de
 * l'engagement. On regarde aujourd'hui et hier (un créneau de 23 h se pointe encore à 1 h).
 * Sans `requested`, le plus récent des créneaux ouverts. Renvoie la raison du refus sinon :
 * NOT_A_SLOT (heure hors créneaux), EARLY (pas encore ouvert), CLOSED (passé ou hors période).
 */
export function resolveCheckInSlot(
  c: { startsAt: Date; endsAt: Date; times: string[] },
  tz: string,
  now = new Date(),
  requested?: string,
): CheckInSlot | 'NOT_A_SLOT' | 'EARLY' | 'CLOSED' {
  const times = normalizeTimes(c.times);
  if (requested !== undefined && !times.includes(requested)) {
    return 'NOT_A_SLOT';
  }
  const today = localParts(now, tz).date;
  const candidates: (CheckInSlot & { at: Date })[] = [];
  for (const localDate of [addDays(today, -1), today]) {
    for (const time of requested ? [requested] : times) {
      const at = zonedToUtc(localDate, time, tz);
      // Hors de la période de l'engagement
      if (
        at.getTime() <= c.startsAt.getTime() ||
        at.getTime() >= c.endsAt.getTime()
      ) {
        continue;
      }
      candidates.push({ localDate, time, at });
    }
  }
  const open = candidates.filter((k) => checkInWindow(k.at, now) === 'OPEN');
  if (open.length > 0) {
    const best = open.reduce((a, b) => (b.at > a.at ? b : a));
    return { localDate: best.localDate, time: best.time };
  }
  return candidates.some((k) => checkInWindow(k.at, now) === 'EARLY')
    ? 'EARLY'
    : 'CLOSED';
}

/**
 * Créneau pointé quand le client n'en précise pas : le plus récent déjà commencé aujourd'hui,
 * sinon le premier du jour. Null si l'engagement n'a aucun créneau.
 */
export function defaultCheckInTime(
  times: string[],
  tz: string,
  now = new Date(),
): string | null {
  const sorted = normalizeTimes(times);
  if (sorted.length === 0) return null;
  const today = localParts(now, tz).date;
  const started = sorted.filter(
    (t) => zonedToUtc(today, t, tz).getTime() <= now.getTime(),
  );
  return started.length > 0 ? started[started.length - 1] : sorted[0];
}

/** Vrai si le jour local de `now` est dans la période de l'engagement. */
export function isWithinPeriod(
  c: { startsAt: Date; endsAt: Date; times: string[] },
  tz: string,
  now = new Date(),
): boolean {
  const today = localParts(now, tz).date;
  const first = firstLocalDate(c.startsAt, c.times, tz);
  const last = localParts(new Date(c.endsAt.getTime() - 1), tz).date;
  return today >= first && today <= last;
}

/**
 * Prochain créneau à venir (instant UTC) d'un engagement : dans la période [startsAt, endsAt[,
 * heure locale du fuseau de l'intercesseur. Null si l'engagement n'est pas actif ou s'il ne reste
 * aucun créneau.
 */
export function nextSlotAt(
  c: {
    status: string;
    startsAt: Date;
    endsAt: Date;
    endedAt?: Date | null;
    times: string[];
  },
  tz: string,
  now = new Date(),
): Date | null {
  if (c.status !== 'ACTIVE' || c.endedAt) return null;
  const first = firstLocalDate(c.startsAt, c.times, tz);
  const last = localParts(new Date(c.endsAt.getTime() - 1), tz).date;
  const today = localParts(now, tz).date;
  // Les créneaux d'hier ne sont plus à venir, sauf décalage de fuseau : on part de la veille
  let d = first > addDays(today, -1) ? first : addDays(today, -1);
  for (; d <= last; d = addDays(d, 1)) {
    for (const time of normalizeTimes(c.times)) {
      const at = zonedToUtc(d, time, tz);
      if (
        at.getTime() > now.getTime() &&
        at.getTime() > c.startsAt.getTime() &&
        at.getTime() < c.endsAt.getTime()
      ) {
        return at;
      }
    }
  }
  return null;
}
