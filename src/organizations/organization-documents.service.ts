import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { extname } from 'node:path';
import { AccessService } from '../access/access.service';
import { AuditService } from '../common/audit/audit.service';
import {
  BranchRoleType,
  DocumentStatus,
  MediaKind,
  MediaStatus,
  Prisma,
  VerificationStatus,
} from '../generated/prisma/client';
import { matchesMagicBytes, MEDIA_RULES } from '../media/media-rules';
import { readHead } from '../media/media.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import {
  DocumentType,
  REQUIRED_DOCUMENT_TYPES,
  ReviewDocumentDto,
} from './dto/organization-documents.dto';

/** Les liens vers les justificatifs expirent vite (15 min). */
const DOCUMENT_URL_TTL_SEC = 15 * 60;
/** Nombre maximal de justificatifs par ministère. */
const MAX_DOCUMENTS = 20;

const documentSelect = {
  id: true,
  organizationId: true,
  type: true,
  status: true,
  note: true,
  reviewedAt: true,
  createdAt: true,
  file: {
    select: {
      originalName: true,
      mimeType: true,
      sizeBytes: true,
      originalPath: true,
    },
  },
} satisfies Prisma.OrganizationDocumentSelect;

type DocumentRow = Prisma.OrganizationDocumentGetPayload<{
  select: typeof documentSelect;
}>;

/**
 * Justificatifs de vérification d'un ministère (statuts, récépissé, pièce d'identité du responsable) :
 * envoyés par l'administrateur du ministère, examinés un par un par le Super Admin.
 */
@Injectable()
export class OrganizationDocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
  ) {}

  private async present(d: DocumentRow) {
    const { file, ...rest } = d;
    return {
      ...rest,
      fileName: file.originalName,
      mimeType: file.mimeType,
      sizeBytes: Number(file.sizeBytes),
      /** Lien temporaire (15 min) pour voir ou télécharger la pièce */
      url: await this.storage.signedUrl(
        file.originalPath,
        DOCUMENT_URL_TTL_SEC,
      ),
    };
  }

  /** Pièces et liste de contrôle (une ligne par pièce attendue). */
  private async summary(organizationId: string) {
    const [org, rows] = await Promise.all([
      this.prisma.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { verificationStatus: true, verificationNote: true },
      }),
      this.prisma.organizationDocument.findMany({
        where: { organizationId },
        select: documentSelect,
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    const documents = await Promise.all(rows.map((d) => this.present(d)));
    const checklist = REQUIRED_DOCUMENT_TYPES.map((type) => {
      const ofType = documents.filter((d) => d.type === type);
      const status: DocumentStatus | 'MISSING' = ofType.some(
        (d) => d.status === DocumentStatus.ACCEPTED,
      )
        ? DocumentStatus.ACCEPTED
        : ofType.some((d) => d.status === DocumentStatus.PENDING)
          ? DocumentStatus.PENDING
          : ofType.length > 0
            ? DocumentStatus.REJECTED
            : 'MISSING';
      return { type, status };
    });
    return {
      verificationStatus: org.verificationStatus,
      verificationNote: org.verificationNote,
      checklist,
      /** Toutes les pièces attendues sont acceptées */
      complete: checklist.every((c) => c.status === DocumentStatus.ACCEPTED),
      documents,
    };
  }

  // ── Côté ministère (administrateur) ─────────

  async list(userId: string, organizationId: string) {
    await this.access.assertOrgRole(userId, organizationId, [
      BranchRoleType.ORG_ADMIN,
    ]);
    return this.summary(organizationId);
  }

  async upload(
    userId: string,
    organizationId: string,
    type: DocumentType,
    file: Express.Multer.File | undefined,
  ) {
    if (!file) throw new BadRequestException('Fichier manquant.');
    try {
      await this.access.assertOrgRole(userId, organizationId, [
        BranchRoleType.ORG_ADMIN,
      ]);
      const rules = MEDIA_RULES[MediaKind.DOCUMENT];
      if (!rules.mimeTypes.includes(file.mimetype)) {
        throw new BadRequestException(
          'Format non accepté : envoyez un PDF ou une photo (JPEG ou PNG).',
        );
      }
      if (file.size > rules.maxBytes) {
        throw new PayloadTooLargeException(
          `Fichier trop lourd : ${Math.round(rules.maxBytes / 1024 / 1024)} Mo maximum.`,
        );
      }
      if (!matchesMagicBytes(file.mimetype, await readHead(file.path))) {
        throw new BadRequestException(
          'Le contenu du fichier ne correspond pas à son type.',
        );
      }
      const count = await this.prisma.organizationDocument.count({
        where: { organizationId },
      });
      if (count >= MAX_DOCUMENTS) {
        throw new ConflictException(
          `Vous avez déjà envoyé ${MAX_DOCUMENTS} pièces : supprimez-en une avant d'en ajouter.`,
        );
      }
      const mediaId = randomUUID();
      const ext = extname(file.originalname)
        .toLowerCase()
        .replace(/[^.a-z0-9]/g, '');
      const key = `organizations/${organizationId}/documents/${mediaId}/original${ext}`;
      await this.storage.put(key, file.path, file.mimetype);
      const doc = await this.prisma.organizationDocument.create({
        data: {
          organization: { connect: { id: organizationId } },
          type,
          file: {
            create: {
              id: mediaId,
              kind: MediaKind.DOCUMENT,
              organization: { connect: { id: organizationId } },
              uploadedBy: { connect: { id: userId } },
              originalName: file.originalname.slice(0, 255),
              originalPath: key,
              mimeType: file.mimetype,
              sizeBytes: file.size,
              status: MediaStatus.READY,
            },
          },
        },
        select: documentSelect,
      });
      await this.audit.log({
        actorId: userId,
        action: 'organization_document.upload',
        entityType: 'organization_document',
        entityId: doc.id,
        data: { organizationId, type },
      });
      return this.present(doc);
    } finally {
      await rm(file.path, { force: true });
    }
  }

  /** Supprimer une pièce : seulement tant que le ministère n'est pas vérifié et la pièce pas acceptée. */
  async remove(userId: string, organizationId: string, documentId: string) {
    await this.access.assertOrgRole(userId, organizationId, [
      BranchRoleType.ORG_ADMIN,
    ]);
    const doc = await this.prisma.organizationDocument.findFirst({
      where: { id: documentId, organizationId },
      select: {
        id: true,
        type: true,
        status: true,
        fileId: true,
        file: { select: { originalPath: true } },
        organization: { select: { verificationStatus: true } },
      },
    });
    if (!doc) throw new NotFoundException('Pièce introuvable.');
    if (doc.organization.verificationStatus === VerificationStatus.VERIFIED) {
      throw new ConflictException(
        'Votre ministère est vérifié : ses pièces ne peuvent plus être supprimées.',
      );
    }
    if (doc.status === DocumentStatus.ACCEPTED) {
      throw new ConflictException(
        'Cette pièce a été acceptée : elle ne peut plus être supprimée.',
      );
    }
    await this.prisma.$transaction([
      this.prisma.organizationDocument.delete({ where: { id: doc.id } }),
      this.prisma.mediaFile.delete({ where: { id: doc.fileId } }),
    ]);
    await this.storage.delete(doc.file.originalPath).catch(() => undefined);
    await this.audit.log({
      actorId: userId,
      action: 'organization_document.delete',
      entityType: 'organization_document',
      entityId: doc.id,
      data: { organizationId, type: doc.type },
    });
  }

  // ── Super Admin ─────────────────────────────

  async adminList(organizationId: string) {
    const exists = await this.prisma.organization.count({
      where: { id: organizationId },
    });
    if (!exists) throw new NotFoundException('Ministère introuvable.');
    return this.summary(organizationId);
  }

  /** Accepter ou refuser (motif) une pièce, ou la remettre en attente. */
  async review(
    adminId: string,
    organizationId: string,
    documentId: string,
    dto: ReviewDocumentDto,
  ) {
    const doc = await this.prisma.organizationDocument.findFirst({
      where: { id: documentId, organizationId },
      select: { id: true, type: true },
    });
    if (!doc) throw new NotFoundException('Pièce introuvable.');
    const updated = await this.prisma.organizationDocument.update({
      where: { id: doc.id },
      data: {
        status: dto.status,
        note: dto.note ?? null,
        reviewedAt: dto.status === DocumentStatus.PENDING ? null : new Date(),
      },
      select: documentSelect,
    });
    await this.audit.log({
      actorId: adminId,
      action: 'organization_document.review',
      entityType: 'organization_document',
      entityId: doc.id,
      data: {
        organizationId,
        type: doc.type,
        status: dto.status,
        note: dto.note ?? null,
      },
    });
    return this.present(updated);
  }
}
