/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- mocks jest */
import { BadRequestException } from '@nestjs/common';
import { lookup } from 'node:dns/promises';
import {
  assertExternalImageUrl,
  isPrivateIp,
  parseExternalImageUrl,
} from './external-image';
import { ExternalImageService } from './external-image.service';
import { ShopCatalogService } from '../../shop/shop-catalog.service';
import { imageUrls, mainImageUrl } from '../../shop/shop-presenter';
import { OrganizationsService } from '../../organizations/organizations.service';

jest.mock('node:dns/promises', () => ({ lookup: jest.fn() }));

const OK = 'https://cdn.example.com/photos/livre.jpg';

describe('lien d’image externe : forme', () => {
  it.each([
    OK,
    '  https://cdn.example.com/a.png  ',
    'https://8.8.8.8/a.png',
    'https://img.example.com:8443/a.webp?x=1',
  ])('accepte %s', (u) => {
    expect(parseExternalImageUrl(u)).not.toBeNull();
  });

  it.each([
    ['http', 'http://cdn.example.com/a.jpg'],
    ['localhost', 'https://localhost/a.jpg'],
    ['sous-domaine localhost', 'https://x.localhost/a.jpg'],
    ['.local', 'https://nas.local/a.jpg'],
    ['nom sans point', 'https://intranet/a.jpg'],
    ['IP privée 10.x', 'https://10.0.0.5/a.jpg'],
    ['IP privée 192.168', 'https://192.168.1.10/a.jpg'],
    ['IP privée 172.16', 'https://172.16.0.1/a.jpg'],
    ['boucle locale', 'https://127.0.0.1/a.jpg'],
    ['métadonnées cloud', 'https://169.254.169.254/latest'],
    ['IPv6 boucle locale', 'https://[::1]/a.jpg'],
    ['IPv6 mappée privée', 'https://[::ffff:10.0.0.1]/a.jpg'],
    ['identifiants', 'https://user:pass@cdn.example.com/a.jpg'],
    ['trop long', `https://cdn.example.com/${'a'.repeat(1000)}.jpg`],
    ['espaces', 'https://cdn.example.com/a b.jpg'],
    ['vide', ''],
    ['autre schéma', 'ftp://cdn.example.com/a.jpg'],
  ])('refuse : %s', (_n, u) => {
    expect(parseExternalImageUrl(u)).toBeNull();
    expect(() => assertExternalImageUrl(u)).toThrow(BadRequestException);
  });

  it('isPrivateIp', () => {
    expect(isPrivateIp('8.8.8.8')).toBe(false);
    expect(isPrivateIp('100.64.0.1')).toBe(true);
    expect(isPrivateIp('fd00::1')).toBe(true);
    expect(isPrivateIp('2606:4700::1111')).toBe(false);
  });
});

describe('lien d’image externe : contrôle réseau (simulé)', () => {
  const svc = new ExternalImageService();
  const probe = jest.spyOn(
    svc as unknown as { probe: (u: string) => Promise<void> },
    'probe',
  );
  it('accepte un lien et renvoie le lien nettoyé', async () => {
    probe.mockResolvedValue(undefined);
    await expect(svc.assertUsable(`  ${OK} `)).resolves.toBe(OK);
  });
  it('refuse sans appeler le réseau quand la forme est mauvaise', async () => {
    probe.mockClear();
    await expect(svc.assertUsable('http://x.com/a.jpg')).rejects.toThrow(
      BadRequestException,
    );
    expect(probe).not.toHaveBeenCalled();
  });
});

describe('contrôle de l’image avec fetch et DNS simulés', () => {
  const realFetch = global.fetch;
  const dnsLookup = lookup as unknown as jest.Mock;
  beforeEach(() => {
    dnsLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  });
  afterEach(() => {
    global.fetch = realFetch;
    jest.clearAllMocks();
  });
  const respond = (status: number, type?: string) => {
    const f = jest.fn().mockResolvedValue({
      status,
      headers: new Headers(type ? { 'content-type': type } : {}),
      body: null,
    });
    global.fetch = f as never;
    return f;
  };

  it('accepte une image', async () => {
    respond(200, 'image/jpeg');
    await expect(new ExternalImageService().assertUsable(OK)).resolves.toBe(OK);
  });
  it('refuse une page web', async () => {
    respond(200, 'text/html; charset=utf-8');
    await expect(new ExternalImageService().assertUsable(OK)).rejects.toThrow(
      BadRequestException,
    );
  });
  it('refuse un lien introuvable (404)', async () => {
    respond(404);
    await expect(new ExternalImageService().assertUsable(OK)).rejects.toThrow(
      BadRequestException,
    );
  });
  it('n’appelle jamais le réseau si le nom résout vers une IP privée', async () => {
    dnsLookup.mockResolvedValue([{ address: '10.0.0.7', family: 4 }]);
    const f = respond(200, 'image/png');
    await expect(new ExternalImageService().assertUsable(OK)).rejects.toThrow(
      BadRequestException,
    );
    expect(f).not.toHaveBeenCalled();
  });
  it('accepte quand le réseau échoue (avertissement seulement)', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('timeout')) as never;
    await expect(new ExternalImageService().assertUsable(OK)).resolves.toBe(OK);
  });
  it('accepte quand le serveur refuse HEAD et GET (403)', async () => {
    respond(403);
    await expect(new ExternalImageService().assertUsable(OK)).resolves.toBe(OK);
  });
  it('refuse une redirection vers une adresse privée', async () => {
    const f = jest.fn().mockResolvedValueOnce({
      status: 302,
      headers: new Headers({ location: 'https://192.168.0.1/x.png' }),
      body: null,
    });
    global.fetch = f as never;
    await expect(new ExternalImageService().assertUsable(OK)).rejects.toThrow(
      BadRequestException,
    );
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe('présentation des photos', () => {
  const storage = {
    signedUrl: (k: string) => Promise.resolve(`https://signed.test/${k}`),
  } as never;
  it('renvoie le lien externe tel quel et signe les clés', async () => {
    const key = 'organizations/o1/shop/a.jpg';
    expect(await imageUrls(storage, [key, OK])).toEqual([
      `https://signed.test/${key}`,
      OK,
    ]);
    expect(await mainImageUrl(storage, [OK, key])).toBe(OK);
    expect(await mainImageUrl(storage, [])).toBeNull();
  });
});

describe('produit avec photo par lien', () => {
  function setup(existing: string[] = []) {
    const created: Record<string, unknown>[] = [];
    const prisma = {
      organization: {
        findUnique: jest.fn().mockResolvedValue({
          country: {
            currencyCode: 'XOF',
            currencySymbol: 'FCFA',
            currencyDecimals: 0,
          },
        }),
      },
      product: {
        create: jest.fn().mockImplementation(({ data }) => {
          created.push(data);
          return Promise.resolve({
            id: 'p1',
            ...data,
            teachings: [],
            series: [],
            variants: [{ isActive: true, price: 5000 }],
          });
        }),
        findFirst: jest.fn().mockResolvedValue({
          id: 'p1',
          images: existing,
          teachings: [],
          series: [],
          variants: [{ isActive: true, price: 5000 }],
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      $transaction: jest.fn().mockImplementation((fn) => fn(prisma)),
    };
    const access = {
      assertCatalogAdmin: jest.fn().mockResolvedValue(undefined),
      assertCatalogReader: jest.fn().mockResolvedValue(undefined),
    };
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    const storage = {
      signedUrl: (k: string) => Promise.resolve(`https://signed.test/${k}`),
    };
    const externalImages = {
      assertUsable: jest
        .fn()
        .mockImplementation((u: string) => Promise.resolve(u)),
    };
    const svc = new ShopCatalogService(
      prisma as never,
      access as never,
      audit as never,
      storage as never,
      externalImages as never,
    );
    return { svc, prisma, created, externalImages };
  }
  const user = { id: 'u1' } as never;
  const base = {
    title: 'Livre',
    category: 'BOOK',
    variants: [{ name: 'Standard', price: 5000 }],
  };

  it('crée un produit avec un lien seul, puis le publie', async () => {
    const { svc, prisma, externalImages } = setup([OK]);
    const res = await svc.create(user, 'o1', {
      ...base,
      images: [OK],
    } as never);
    expect(externalImages.assertUsable).toHaveBeenCalledWith(OK);
    expect(prisma.product.create.mock.calls[0][0].data.images).toEqual([OK]);
    expect(res.images).toEqual([OK]);
    await svc.publish(user, 'o1', 'p1');
    expect(prisma.product.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'PUBLISHED' }),
      }),
    );
  });

  it('accepte un mélange clé + lien et garde l’ordre', async () => {
    const { svc, created } = setup();
    const key = 'organizations/o1/shop/a.jpg';
    await svc.create(user, 'o1', { ...base, images: [OK, key] } as never);
    expect(created[0].images).toEqual([OK, key]);
  });

  it('refuse une clé d’un autre ministère et les doublons', async () => {
    const { svc } = setup();
    await expect(
      svc.create(user, 'o1', {
        ...base,
        images: ['organizations/o2/shop/a.jpg'],
      } as never),
    ).rejects.toThrow(BadRequestException);
    await expect(
      svc.create(user, 'o1', { ...base, images: [OK, OK] } as never),
    ).rejects.toThrow(BadRequestException);
  });

  it('refuse plus de 6 photos', async () => {
    const { svc } = setup();
    const many = Array.from({ length: 7 }, (_, i) => `${OK}?i=${i}`);
    await expect(
      svc.create(user, 'o1', { ...base, images: many } as never),
    ).rejects.toThrow(BadRequestException);
  });

  it('la mise à jour ne revérifie que les nouveaux liens', async () => {
    const { svc, externalImages } = setup([OK]);
    const neu = 'https://cdn.example.com/autre.jpg';
    await svc.update(user, 'o1', 'p1', { images: [OK, neu] });
    expect(externalImages.assertUsable).toHaveBeenCalledTimes(1);
    expect(externalImages.assertUsable).toHaveBeenCalledWith(neu);
  });

  it('un lien refusé par le contrôle bloque la création', async () => {
    const { svc, externalImages } = setup();
    externalImages.assertUsable.mockRejectedValue(
      new BadRequestException('non'),
    );
    await expect(
      svc.create(user, 'o1', { ...base, images: [OK] } as never),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('logo du ministère par lien', () => {
  function setup() {
    const prisma = {
      organization: { update: jest.fn().mockResolvedValue({}) },
      mediaFile: {
        findUnique: jest.fn().mockResolvedValue({
          organizationId: 'o1',
          kind: 'IMAGE',
          status: 'READY',
          mimeType: 'image/png',
        }),
      },
    };
    const access = { assertOrgRole: jest.fn().mockResolvedValue(undefined) };
    const audit = { log: jest.fn() };
    const externalImages = {
      assertUsable: jest
        .fn()
        .mockImplementation((u: string) => Promise.resolve(u)),
    };
    const svc = new OrganizationsService(
      prisma as never,
      access as never,
      audit as never,
      {} as never,
      externalImages as never,
      { enforceFor: jest.fn() } as never,
    );
    jest.spyOn(svc, 'findOne').mockResolvedValue({} as never);
    return { svc, prisma, externalImages };
  }
  const MEDIA = '3f2b8c1e-5a4d-4e8f-9b7a-1c2d3e4f5a6b';

  it('un lien met logoUrl et vide logoMediaId', async () => {
    const { svc, prisma } = setup();
    await svc.update('u1', 'o1', { logoUrl: OK });
    expect(prisma.organization.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { logoUrl: OK, logoMediaId: null },
    });
  });

  it('un média met logoMediaId et vide logoUrl', async () => {
    const { svc, prisma } = setup();
    await svc.update('u1', 'o1', { logoMediaId: MEDIA });
    expect(prisma.organization.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { logoMediaId: MEDIA, logoUrl: null },
    });
  });

  it('retirer (logoMediaId null) efface aussi un lien', async () => {
    const { svc, prisma } = setup();
    await svc.update('u1', 'o1', { logoMediaId: null });
    expect(prisma.organization.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { logoMediaId: null, logoUrl: null },
    });
  });

  it('logoUrl null ou vide retire le lien', async () => {
    const { svc, prisma } = setup();
    await svc.update('u1', 'o1', { logoUrl: '  ' });
    expect(prisma.organization.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { logoUrl: null },
    });
  });

  it('refuse un lien mauvais, ou lien + média ensemble', async () => {
    const { svc, prisma, externalImages } = setup();
    externalImages.assertUsable.mockRejectedValueOnce(
      new BadRequestException('non'),
    );
    await expect(
      svc.update('u1', 'o1', { logoUrl: 'http://x.com/a.png' }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      svc.update('u1', 'o1', { logoUrl: OK, logoMediaId: MEDIA }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.organization.update).not.toHaveBeenCalled();
  });
});
