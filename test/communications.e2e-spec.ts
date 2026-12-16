import './campaign-env';
import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { CampaignWorker } from '../src/mail/campaign-worker';
import { MailMessage } from '../src/mail/mail.service';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  createTestAppWithMail,
  loginSuperAdmin,
  loginWithOtp,
  randomCiPhone,
  registerVerified,
} from './helpers';

/**
 * Campagnes d'e-mails d'information du Super Admin : destinataires, filtres, dédoublonnage,
 * file à débit limité, historique. Faux transport : aucun envoi réel.
 */
describe('Communications du Super Admin (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let sent: MailMessage[];
  let times: number[];
  const failFor = new Set<string>();
  const api = () => request(app.getHttpServer());
  const tag = `com${Date.now()}`;
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  let sa: string;
  let saEmail: string;

  const ids = {
    countries: [] as string[],
    orgs: {} as Record<string, string>,
    users: [] as string[],
  };
  const emails = {
    a1: `${tag}-a1@exemple.com`, // admin de A et de B (dédoublonné)
    c1: `${tag}-c1@exemple.com`, // admin de C, compte en anglais
    b2: `${tag}-b2@exemple.com`, // adresse non vérifiée : exclu
    a3: `${tag}-a3@exemple.com`, // compte suspendu : exclu
    a4: `${tag}-a4@exemple.com`, // rôle BRANCH_ADMIN seulement : exclu
    d1: `${tag}-d1@exemple.com`, // admin de D (carte en échec)
  };

  async function makeUser(email: string, data: Record<string, unknown> = {}) {
    const u = await prisma.user.create({
      data: {
        email,
        firstName: 'Admin',
        lastName: email.split('@')[0].split('-')[1],
        passwordHash: 'x',
        emailVerifiedAt: new Date(),
        ...data,
      },
    });
    ids.users.push(u.id);
    return u;
  }

  async function makeOrg(
    key: string,
    countryId: string,
    status: 'PENDING' | 'VERIFIED' | 'REJECTED' | 'SUSPENDED',
    admins: { userId: string; role: 'ORG_ADMIN' | 'BRANCH_ADMIN' }[],
    publishedDaysAgo?: number,
    preacherId?: string,
  ) {
    const org = await prisma.organization.create({
      data: {
        name: `Ministère ${tag} ${key}`,
        slug: `${tag}-${key}`.toLowerCase(),
        countryId,
        verificationStatus: status,
      },
    });
    ids.orgs[key] = org.id;
    const branch = await prisma.branch.create({
      data: { organizationId: org.id, name: `Mère ${key}` },
    });
    for (const a of admins) {
      await prisma.branchRole.create({
        data: { userId: a.userId, branchId: branch.id, role: a.role },
      });
    }
    if (publishedDaysAgo !== undefined && preacherId) {
      await prisma.teaching.create({
        data: {
          branchId: branch.id,
          preacherId,
          createdById: preacherId,
          title: `Message ${tag} ${key}`,
          status: 'PUBLISHED',
          publishedAt: new Date(Date.now() - publishedDaysAgo * 86_400_000),
        },
      });
    }
    return org;
  }

  const audience = (body: Record<string, unknown>) =>
    api()
      .post('/api/v1/admin/communications/audience')
      .set(bearer(sa))
      .send({ audience: body });

  beforeAll(async () => {
    ({ app, sent, times } = await createTestAppWithMail(failFor));
    prisma = app.get(PrismaService);
    sa = await loginSuperAdmin(app);
    saEmail = process.env.SUPER_ADMIN_EMAIL!.toLowerCase();

    // Deux pays à nous : les filtres sont exacts quelles que soient les autres données de la base
    const base = {
      iso3: 'ZZZ',
      name: `Pays ${tag}`,
      phoneCode: '+999',
      phoneLength: 9,
      currencyCode: 'XOF',
      currencySymbol: 'F',
      timezone: 'UTC',
      minAmount: 100,
      maxAmount: 1000,
    };
    const zy = await prisma.country.create({
      data: { ...base, iso2: 'ZY', iso3: 'ZYY' },
    });
    const zz = await prisma.country.create({
      data: { ...base, iso2: 'ZZ', iso3: 'ZZZ' },
    });
    ids.countries.push(zy.id, zz.id);

    const a1 = await makeUser(emails.a1);
    const c1 = await makeUser(emails.c1, { locale: 'en' });
    const b2 = await makeUser(emails.b2, { emailVerifiedAt: null });
    const a3 = await makeUser(emails.a3, { status: 'SUSPENDED' });
    const a4 = await makeUser(emails.a4);
    const d1 = await makeUser(emails.d1);
    const admin = (u: { id: string }) => ({
      userId: u.id,
      role: 'ORG_ADMIN' as const,
    });

    // ZY : A (vérifié, actif), B (en attente, inactif) ; ZZ : C (vérifié, inactif), D (suspendu)
    await makeOrg(
      'A',
      zy.id,
      'VERIFIED',
      [admin(a1), admin(a3), { userId: a4.id, role: 'BRANCH_ADMIN' }],
      3,
      a1.id,
    );
    await makeOrg('B', zy.id, 'PENDING', [admin(a1), admin(b2)]);
    await makeOrg('C', zz.id, 'VERIFIED', [admin(c1)], 200, c1.id);
    await makeOrg('D', zz.id, 'SUSPENDED', [admin(d1)]);
  });

  afterAll(async () => {
    await app.get(CampaignWorker).idle();
    const campaigns = await prisma.mailCampaign.findMany({
      where: { subject: { contains: tag } },
      select: { id: true },
    });
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          { entityId: { in: campaigns.map((c) => c.id) } },
          {
            action: 'communication.test',
            data: { path: ['subject'], string_contains: tag },
          },
        ],
      },
    });
    await prisma.mailCampaign.deleteMany({
      where: { id: { in: campaigns.map((c) => c.id) } },
    });
    const orgIds = Object.values(ids.orgs);
    const branches = await prisma.branch.findMany({
      where: { organizationId: { in: orgIds } },
      select: { id: true },
    });
    const branchIds = branches.map((b) => b.id);
    await prisma.teaching.deleteMany({
      where: { branchId: { in: branchIds } },
    });
    await prisma.branchRole.deleteMany({
      where: { branchId: { in: branchIds } },
    });
    await prisma.branch.deleteMany({ where: { id: { in: branchIds } } });
    await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
    const extra = await prisma.user.findMany({
      where: { email: { startsWith: tag } },
      select: { id: true },
    });
    const all = [...ids.users, ...extra.map((u) => u.id)];
    await prisma.refreshToken.deleteMany({ where: { userId: { in: all } } });
    await prisma.auditLog.deleteMany({ where: { actorId: { in: all } } });
    await prisma.user.deleteMany({ where: { id: { in: all } } });
    await prisma.country.deleteMany({ where: { id: { in: ids.countries } } });
    await app.close();
  });

  describe('accès', () => {
    it('refuse tout ce qui n’est pas le Super Admin', async () => {
      const pastor = await registerVerified(app, {
        email: `${tag}-pasteur@exemple.com`,
        password: 'motdepasse-solide',
        firstName: 'Jean',
        lastName: 'P',
      });
      const believer = await loginWithOtp(app, randomCiPhone());
      const body = {
        subject: `${tag} Hello`,
        body: 'Texte',
        audience: { mode: 'all' },
      };
      for (const token of [pastor.accessToken, believer]) {
        await api()
          .get('/api/v1/admin/communications')
          .set(bearer(token))
          .expect(403);
        await api()
          .post('/api/v1/admin/communications')
          .set(bearer(token))
          .send(body)
          .expect(403);
        await api()
          .post('/api/v1/admin/communications/preview')
          .set(bearer(token))
          .send(body)
          .expect(403);
        await api()
          .post('/api/v1/admin/communications/test')
          .set(bearer(token))
          .send(body)
          .expect(403);
        await api()
          .post('/api/v1/admin/communications/audience')
          .set(bearer(token))
          .send({ audience: { mode: 'all' } })
          .expect(403);
      }
      await api().get('/api/v1/admin/communications').expect(401);
      expect(
        await prisma.mailCampaign.count({
          where: { subject: { contains: tag } },
        }),
      ).toBe(0);
    });
  });

  describe('destinataires', () => {
    it('sélection : administrateurs ORG_ADMIN actifs et vérifiés, dédoublonnés', async () => {
      const res = await audience({
        mode: 'selection',
        organizationIds: Object.values(ids.orgs),
      }).expect(200);
      // a1 (A et B), c1 — pas b2 (non vérifié), a3 (suspendu), a4 (pas ORG_ADMIN), d1 si D est inclus
      expect(res.body.organizations).toBe(4);
      const listed = (res.body.sample as { email: string }[]).map(
        (s) => s.email,
      );
      expect(res.body.count).toBe(3);
      expect(listed.sort()).toEqual([emails.a1, emails.c1, emails.d1].sort());
      const a1 = (
        res.body.sample as { email: string; organizations: string[] }[]
      ).find((s) => s.email === emails.a1)!;
      expect(a1.organizations).toHaveLength(2);
    });

    it('filtre par pays', async () => {
      const zy = await audience({ mode: 'filter', countries: ['ZY'] }).expect(
        200,
      );
      expect(zy.body.organizations).toBe(2);
      expect(zy.body.count).toBe(1); // a1 seulement (dédoublonné)
      const both = await audience({
        mode: 'filter',
        countries: ['zy', 'ZZ'],
      }).expect(200);
      expect(both.body.count).toBe(3);
    });

    it('filtre par statut de vérification', async () => {
      const verified = await audience({
        mode: 'filter',
        countries: ['ZY', 'ZZ'],
        verificationStatuses: ['VERIFIED'],
      }).expect(200);
      expect(verified.body.organizations).toBe(2);
      expect(verified.body.count).toBe(2); // a1 (A) et c1 (C)
      const pending = await audience({
        mode: 'filter',
        countries: ['ZY', 'ZZ'],
        verificationStatuses: ['PENDING', 'SUSPENDED'],
      }).expect(200);
      expect(pending.body.organizations).toBe(2);
      expect(pending.body.count).toBe(2); // a1 (B) et d1 (D) ; b2 non vérifié
    });

    it('filtre par ministère actif ou inactif (message publié ces 90 derniers jours)', async () => {
      const active = await audience({
        mode: 'filter',
        countries: ['ZY', 'ZZ'],
        activity: 'active',
      }).expect(200);
      expect(active.body.organizations).toBe(1);
      expect(active.body.count).toBe(1);
      const inactive = await audience({
        mode: 'filter',
        countries: ['ZY', 'ZZ'],
        activity: 'inactive',
      }).expect(200);
      expect(inactive.body.organizations).toBe(3);
      expect(inactive.body.count).toBe(3); // a1 (B), c1 (C), d1 (D)
    });

    it('tous les ministères inclut au moins les nôtres ; une sélection vide est refusée', async () => {
      const all = await audience({ mode: 'all' }).expect(200);
      expect(all.body.organizations).toBeGreaterThanOrEqual(4);
      await audience({ mode: 'selection', organizationIds: [] }).expect(400);
      await audience({ mode: 'filter', countries: ['zzz'] }).expect(400);
    });
  });

  describe('aperçu et test', () => {
    const message = {
      subject: `${tag} Nouveautés`,
      body: '## Bonjour\n\nUn **point** important : <script>alert(1)</script>\n\n- un\n- deux\n\n[Site](https://eclesify.com)',
    };

    it('aperçu dans le gabarit, sans HTML libre', async () => {
      const res = await api()
        .post('/api/v1/admin/communications/preview')
        .set(bearer(sa))
        .send(message)
        .expect(200);
      expect(res.body.html).toContain('<strong>point</strong>');
      expect(res.body.html).toContain('&lt;script&gt;');
      expect(res.body.html).not.toContain('<script');
      expect(res.body.html).toContain('merci de ne pas y répondre');
      expect(res.body.text).toContain('Site (https://eclesify.com)');
      await api()
        .post('/api/v1/admin/communications/preview')
        .set(bearer(sa))
        .send({ subject: 'Ligne 1\nLigne 2', body: 'x' })
        .expect(400);
    });

    it('le test part uniquement vers le Super Admin connecté', async () => {
      const before = sent.length;
      const res = await api()
        .post('/api/v1/admin/communications/test')
        .set(bearer(sa))
        .send({ ...message, replyTo: 'contact@eclesify.com' })
        .expect(200);
      expect(res.body.sentTo.toLowerCase()).toBe(saEmail);
      const mails = sent.slice(before);
      expect(mails).toHaveLength(1);
      expect(mails[0].to.toLowerCase()).toBe(saEmail);
      expect(mails[0].subject).toBe(`[Test] ${message.subject}`);
      expect(mails[0].replyTo).toBe('contact@eclesify.com');
    });

    it('l’aperçu des destinataires donne la pause entre deux envois (estimation de durée)', async () => {
      const res = await audience({ mode: 'all' }).expect(200);
      expect(res.body.intervalMs).toBe(150);
    });
  });

  describe('campagne', () => {
    let campaignId: string;
    let startedAt: number;

    it('met en file sans bloquer ; envoi à débit limité, dédoublonné, avec reply-to facultatif', async () => {
      failFor.add(emails.d1);
      const before = sent.length;
      startedAt = Date.now();
      const res = await api()
        .post('/api/v1/admin/communications')
        .set(bearer(sa))
        .send({
          subject: `${tag} Campagne`,
          body: 'Bonjour à tous, **merci**.',
          replyTo: 'contact@eclesify.com',
          audience: {
            mode: 'selection',
            organizationIds: Object.values(ids.orgs),
          },
        })
        .expect(201);
      campaignId = res.body.id;
      // La réponse arrive avant la fin des envois (file en arrière-plan)
      expect(res.body.status).toBe('QUEUED');
      expect(res.body.recipientCount).toBe(3);
      expect(res.body.body).toBeUndefined();
      expect(sent.length - before).toBeLessThan(3);

      await app.get(CampaignWorker).idle();
      const mails = sent.slice(before);
      // d1 échoue (2 tentatives) : seuls a1 et c1 reçoivent l'e-mail, une fois chacun
      expect(mails.map((m) => m.to).sort()).toEqual(
        [emails.a1, emails.c1].sort(),
      );
      for (const m of mails) expect(m.replyTo).toBe('contact@eclesify.com');
      // Débit limité : au moins ~150 ms entre deux envois
      const gaps = times
        .slice(before)
        .map((t, i, a) => (i ? t - a[i - 1] : 1000));
      expect(Math.min(...gaps.slice(1))).toBeGreaterThanOrEqual(140);
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(300);
    });

    it('chaque destinataire reçoit sa langue ; le sujet et le corps restent ceux saisis', () => {
      const toC1 = sent.find(
        (m) => m.to === emails.c1 && m.subject === `${tag} Campagne`,
      )!;
      expect(toC1.html).toContain('please do not reply');
      expect(toC1.html).toContain('<strong>merci</strong>');
      const toA1 = sent.find(
        (m) => m.to === emails.a1 && m.subject === `${tag} Campagne`,
      )!;
      expect(toA1.html).toContain('merci de ne pas y répondre');
    });

    it('historique : date, auteur, sujet, filtres, réussites et échecs, détail par destinataire', async () => {
      const list = await api()
        .get('/api/v1/admin/communications')
        .set(bearer(sa))
        .expect(200);
      const item = (list.body.items as { id: string }[]).find(
        (c) => c.id === campaignId,
      ) as Record<string, any>;
      expect(item.subject).toBe(`${tag} Campagne`);
      expect(item.status).toBe('DONE');
      expect(item.sentCount).toBe(2);
      expect(item.failedCount).toBe(1);
      expect(item.pendingCount).toBe(0);
      expect(item.createdBy.email.toLowerCase()).toBe(saEmail);
      expect(item.filters.mode).toBe('selection');
      expect(item.createdAt).toBeDefined();
      expect(item.finishedAt).toBeDefined();
      expect(item.body).toBeUndefined();

      const detail = await api()
        .get(`/api/v1/admin/communications/${campaignId}`)
        .set(bearer(sa))
        .expect(200);
      expect(detail.body.campaign.body).toContain('merci');
      const rows = detail.body.recipients.items as {
        email: string;
        status: string;
        error: string | null;
        attempts: number;
      }[];
      expect(rows).toHaveLength(3);
      expect(rows.find((r) => r.email === emails.d1)).toMatchObject({
        status: 'FAILED',
        attempts: 2,
      });
      expect(rows.find((r) => r.email === emails.d1)!.error).toContain(
        'Boîte pleine',
      );
      expect(rows.filter((r) => r.status === 'SENT')).toHaveLength(2);
      const failed = await api()
        .get(`/api/v1/admin/communications/${campaignId}`)
        .query({ status: 'FAILED' })
        .set(bearer(sa))
        .expect(200);
      expect(failed.body.recipients.total).toBe(1);
    });

    it('inscrit l’envoi au journal d’audit', async () => {
      const log = await prisma.auditLog.findFirstOrThrow({
        where: { action: 'communication.send', entityId: campaignId },
      });
      expect(log.actorId).not.toBeNull();
      expect(log.data).toMatchObject({ recipientCount: 3 });
    });

    it('refuse une campagne sans destinataire ou sans sujet', async () => {
      await api()
        .post('/api/v1/admin/communications')
        .set(bearer(sa))
        .send({
          subject: `${tag} Vide`,
          body: 'x',
          audience: {
            mode: 'filter',
            countries: ['ZY'],
            verificationStatuses: ['REJECTED'],
          },
        })
        .expect(400);
      await api()
        .post('/api/v1/admin/communications')
        .set(bearer(sa))
        .send({ subject: '', body: 'x', audience: { mode: 'all' } })
        .expect(400);
      expect(
        await prisma.mailCampaign.count({ where: { subject: `${tag} Vide` } }),
      ).toBe(0);
    });

    it('sans reply-to par défaut', async () => {
      const before = sent.length;
      failFor.clear();
      await api()
        .post('/api/v1/admin/communications')
        .set(bearer(sa))
        .send({
          subject: `${tag} Sans réponse`,
          body: 'Salut',
          audience: { mode: 'selection', organizationIds: [ids.orgs.C] },
        })
        .expect(201);
      await app.get(CampaignWorker).idle();
      const mails = sent.slice(before);
      expect(mails).toHaveLength(1);
      expect(mails[0].replyTo).toBeUndefined();
    });
  });
});
