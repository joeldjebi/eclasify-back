import { IntercessionMode } from '../../generated/prisma/client';
import {
  addDays,
  attendanceRate,
  commitRefusal,
  computeAttendance,
  computeSchedule,
  defaultCheckInTime,
  isWithinPeriod,
  nextSlotAt,
  dueSlots,
  effectiveDays,
  isValidTime,
  localParts,
  normalizeTimes,
  resolveCheckInSlot,
  zonedToUtc,
} from './intercession-rules';

const ABIDJAN = 'Africa/Abidjan'; // UTC+0
const LAGOS = 'Africa/Lagos'; // UTC+1
const PARIS = 'Europe/Paris'; // UTC+1 hiver, UTC+2 été

describe('intercession-rules', () => {
  it('valide et normalise les heures', () => {
    expect(isValidTime('06:30')).toBe(true);
    expect(isValidTime('24:00')).toBe(false);
    expect(isValidTime('6:30')).toBe(false);
    expect(normalizeTimes(['18:00', '06:00', '18:00'])).toEqual([
      '06:00',
      '18:00',
    ]);
  });

  it('convertit jour et heure locaux en instant UTC (et inversement)', () => {
    expect(zonedToUtc('2027-01-10', '07:00', LAGOS).toISOString()).toBe(
      '2027-01-10T06:00:00.000Z',
    );
    // Heure d'été à Paris
    expect(zonedToUtc('2027-07-10', '07:00', PARIS).toISOString()).toBe(
      '2027-07-10T05:00:00.000Z',
    );
    expect(localParts(new Date('2027-01-10T23:30:00Z'), LAGOS)).toEqual({
      date: '2027-01-11',
      time: '00:30',
    });
    expect(addDays('2027-02-27', 2)).toBe('2027-03-01');
  });

  it('ONCE vaut un jour, DAILY est borné de 1 à 40', () => {
    expect(effectiveDays(IntercessionMode.ONCE, 20)).toBe(1);
    expect(effectiveDays(IntercessionMode.DAILY, 7)).toBe(7);
    expect(effectiveDays(IntercessionMode.DAILY, 99)).toBe(40);
    expect(effectiveDays(IntercessionMode.DAILY, 0)).toBe(1);
  });

  describe('computeSchedule', () => {
    it('commence aujourd’hui s’il reste un créneau, et finit à minuit local du dernier jour', () => {
      const now = new Date('2027-01-10T06:00:00Z'); // 07:00 à Lagos
      const s = computeSchedule(
        { mode: IntercessionMode.DAILY, days: 3, times: ['18:00', '07:30'] },
        LAGOS,
        now,
      );
      expect(s.times).toEqual(['07:30', '18:00']);
      expect(s.firstDate).toBe('2027-01-10');
      expect(s.lastDate).toBe('2027-01-12');
      // minuit local du 13 janvier à Lagos = 23:00 UTC le 12
      expect(s.endsAt.toISOString()).toBe('2027-01-12T23:00:00.000Z');
      expect(s.startsAt).toEqual(now);
    });

    it('commence demain quand tous les créneaux du jour sont passés', () => {
      const now = new Date('2027-01-10T21:00:00Z');
      const s = computeSchedule(
        { mode: IntercessionMode.ONCE, times: ['08:00'] },
        ABIDJAN,
        now,
      );
      expect(s.days).toBe(1);
      expect(s.firstDate).toBe('2027-01-11');
      expect(s.endsAt.toISOString()).toBe('2027-01-12T00:00:00.000Z');
    });
  });

  describe('dueSlots', () => {
    const c = {
      startsAt: new Date('2027-01-10T06:00:00Z'),
      endsAt: new Date('2027-01-12T23:00:00Z'),
      times: ['07:30', '18:00'],
    };

    it('renvoie le créneau échu', () => {
      const slots = dueSlots(c, LAGOS, new Date('2027-01-10T06:35:00Z'));
      expect(slots.map((s) => [s.localDate, s.time])).toEqual([
        ['2027-01-10', '07:30'],
      ]);
    });

    it('ne renvoie rien avant l’heure, ni au-delà du délai de grâce', () => {
      expect(dueSlots(c, LAGOS, new Date('2027-01-10T06:20:00Z'))).toEqual([]);
      expect(dueSlots(c, LAGOS, new Date('2027-01-10T11:00:00Z'))).toEqual([]);
    });

    it('ignore un créneau antérieur au début de l’engagement', () => {
      const late = { ...c, startsAt: new Date('2027-01-10T07:00:00Z') };
      expect(dueSlots(late, LAGOS, new Date('2027-01-10T07:10:00Z'))).toEqual(
        [],
      );
    });

    it('ne renvoie rien une fois la période terminée', () => {
      expect(dueSlots(c, LAGOS, new Date('2027-01-13T06:35:00Z'))).toEqual([]);
    });

    it('suit les jours suivants', () => {
      const slots = dueSlots(c, LAGOS, new Date('2027-01-11T17:10:00Z'));
      expect(slots.map((s) => [s.localDate, s.time])).toEqual([
        ['2027-01-11', '18:00'],
      ]);
    });
  });

  describe('commitRefusal', () => {
    const base = {
      activeOnRequest: 3,
      perRequestMax: 10,
      activeForIntercessor: 3,
      perIntercessorMax: 15,
    };
    it('accepte sous les limites', () => {
      expect(commitRefusal(base)).toBeNull();
    });
    it('refuse quand le sujet est plein', () => {
      expect(commitRefusal({ ...base, activeOnRequest: 10 })).toBe(
        'REQUEST_FULL',
      );
    });
    it('refuse quand l’intercesseur porte déjà le maximum', () => {
      expect(commitRefusal({ ...base, activeForIntercessor: 15 })).toBe(
        'INTERCESSOR_FULL',
      );
    });
  });

  describe('assiduité', () => {
    const c = {
      startsAt: new Date('2027-01-10T06:00:00Z'),
      endsAt: new Date('2027-01-12T23:00:00Z'), // 3 jours à Lagos
      times: ['07:30', '18:00'],
    };

    it('compte pointés, manqués (tolérance de 3 h) et à venir', () => {
      // 10 janv. 07:30 pointé ; 18:00 manqué (21:30 UTC+1 écoulé) ; 11 janv. 07:30 dû non manqué
      const a = computeAttendance(
        c,
        [{ localDate: '2027-01-10', time: '07:30' }],
        LAGOS,
        new Date('2027-01-11T07:00:00Z'), // 08:00 à Lagos
      );
      expect(a).toMatchObject({
        plannedSlots: 6,
        dueSlots: 3,
        prayedSlots: 1,
        missedSlots: 1,
        rate: 33,
      });
      expect(a.days).toHaveLength(3);
      expect(a.days[0].slots).toEqual([
        { time: '07:30', state: 'PRAYED' },
        { time: '18:00', state: 'MISSED' },
      ]);
      expect(a.days[1].slots[0].state).toBe('UPCOMING'); // dû mais encore dans la tolérance
      expect(a.days[1].slots[1].state).toBe('UPCOMING');
    });

    it('rate est null quand rien n’est dû', () => {
      const a = computeAttendance(
        c,
        [],
        LAGOS,
        new Date('2027-01-10T06:10:00Z'),
      );
      expect(a.dueSlots).toBe(0);
      expect(a.rate).toBeNull();
      expect(attendanceRate(0, 0)).toBeNull();
      expect(attendanceRate(2, 3)).toBe(67);
    });

    it('un engagement terminé plus tôt ne laisse ni « à venir » ni créneaux postérieurs', () => {
      const a = computeAttendance(
        { ...c, endedAt: new Date('2027-01-10T10:00:00Z') },
        [],
        LAGOS,
        new Date('2027-01-10T10:30:00Z'),
      );
      expect(a.plannedSlots).toBe(1); // seul 07:30 (06:30 UTC) précède la fin
      expect(a.missedSlots).toBe(1);
      expect(
        a.days.flatMap((d) => d.slots).some((s) => s.state === 'UPCOMING'),
      ).toBe(false);
    });

    it('choisit le créneau à pointer par défaut', () => {
      // 08:00 à Lagos : 07:30 a commencé
      expect(
        defaultCheckInTime(
          ['18:00', '07:30'],
          LAGOS,
          new Date('2027-01-10T07:00:00Z'),
        ),
      ).toBe('07:30');
      // 05:00 : rien n'a commencé, on prend le premier
      expect(
        defaultCheckInTime(
          ['18:00', '07:30'],
          LAGOS,
          new Date('2027-01-10T04:00:00Z'),
        ),
      ).toBe('07:30');
      // 20:00 : le plus récent commencé
      expect(
        defaultCheckInTime(
          ['18:00', '07:30'],
          LAGOS,
          new Date('2027-01-10T19:00:00Z'),
        ),
      ).toBe('18:00');
    });

    it('détecte si aujourd’hui est dans la période', () => {
      expect(isWithinPeriod(c, LAGOS, new Date('2027-01-11T10:00:00Z'))).toBe(
        true,
      );
      expect(isWithinPeriod(c, LAGOS, new Date('2027-01-13T10:00:00Z'))).toBe(
        false,
      );
    });

    it('ne pointe qu’un créneau ouvert (30 min avant à 3 h après)', () => {
      // Lagos UTC+1 : 07:30 local = 06:30 UTC ; 18:00 local = 17:00 UTC
      const at = (iso: string) => new Date(iso);
      // 07:10 local : 07:30 ouvert (30 min avant), 18:00 trop tôt
      expect(resolveCheckInSlot(c, LAGOS, at('2027-01-11T06:10:00Z'))).toEqual({
        localDate: '2027-01-11',
        time: '07:30',
      });
      expect(
        resolveCheckInSlot(c, LAGOS, at('2027-01-11T06:10:00Z'), '18:00'),
      ).toBe('EARLY');
      // 06:00 local : rien d'ouvert, 07:30 arrive
      expect(resolveCheckInSlot(c, LAGOS, at('2027-01-11T05:00:00Z'))).toBe(
        'EARLY',
      );
      // 11:00 local : 07:30 passé depuis plus de 3 h, 18:00 pas encore ouvert
      expect(
        resolveCheckInSlot(c, LAGOS, at('2027-01-11T10:00:00Z'), '07:30'),
      ).toBe('CLOSED');
      // 20:00 local : 18:00 ouvert
      expect(resolveCheckInSlot(c, LAGOS, at('2027-01-11T19:00:00Z'))).toEqual({
        localDate: '2027-01-11',
        time: '18:00',
      });
      expect(
        resolveCheckInSlot(c, LAGOS, at('2027-01-11T19:00:00Z'), '12:00'),
      ).toBe('NOT_A_SLOT');
      // Après la fin de l'engagement : fermé
      expect(resolveCheckInSlot(c, LAGOS, at('2027-01-13T06:40:00Z'))).toBe(
        'CLOSED',
      );
    });

    it('un créneau de fin de soirée se pointe encore après minuit', () => {
      const late = {
        startsAt: new Date('2027-01-10T00:00:00Z'),
        endsAt: new Date('2027-01-13T00:00:00Z'),
        times: ['23:30'],
      };
      // 01:00 à Abidjan le 12 : le créneau de 23:30 du 11 est encore ouvert
      expect(
        resolveCheckInSlot(late, ABIDJAN, new Date('2027-01-12T01:00:00Z')),
      ).toEqual({ localDate: '2027-01-11', time: '23:30' });
    });
  });

  describe('nextSlotAt', () => {
    const c = {
      status: 'ACTIVE',
      startsAt: new Date('2027-01-10T06:00:00Z'),
      endsAt: new Date('2027-01-12T23:00:00Z'), // 3 jours à Lagos
      times: ['07:30', '18:00'],
    };
    it('renvoie le prochain créneau selon le fuseau', () => {
      expect(
        nextSlotAt(c, LAGOS, new Date('2027-01-10T07:00:00Z'))?.toISOString(),
      ).toBe('2027-01-10T17:00:00.000Z'); // 18:00 à Lagos
      expect(
        nextSlotAt(c, LAGOS, new Date('2027-01-10T17:30:00Z'))?.toISOString(),
      ).toBe('2027-01-11T06:30:00.000Z'); // lendemain 07:30
    });
    it('gère la veille à 23 h locales (le créneau du jour suivant)', () => {
      // 23:30 à Lagos le 10 janv. = 22:30Z
      expect(
        nextSlotAt(c, LAGOS, new Date('2027-01-10T22:30:00Z'))?.toISOString(),
      ).toBe('2027-01-11T06:30:00.000Z');
    });
    it('ne sort pas de la fenêtre startsAt / endsAt', () => {
      expect(nextSlotAt(c, LAGOS, new Date('2027-01-12T17:30:00Z'))).toBeNull();
      // avant le début : le premier créneau postérieur à startsAt
      expect(
        nextSlotAt(c, LAGOS, new Date('2027-01-09T00:00:00Z'))?.toISOString(),
      ).toBe('2027-01-10T06:30:00.000Z');
    });
    it('null si l’engagement est terminé', () => {
      expect(
        nextSlotAt(
          { ...c, status: 'COMPLETED' },
          LAGOS,
          new Date('2027-01-10T07:00:00Z'),
        ),
      ).toBeNull();
      expect(
        nextSlotAt(
          { ...c, endedAt: new Date() },
          LAGOS,
          new Date('2027-01-10T07:00:00Z'),
        ),
      ).toBeNull();
    });
  });
});
