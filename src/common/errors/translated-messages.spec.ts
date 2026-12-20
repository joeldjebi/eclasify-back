import { HttpStatus } from '@nestjs/common';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as ts from 'typescript';
import { friendlyMessage, hasEnglish } from './friendly-messages';
import {
  constraintSentence,
  FIELD_LABELS,
  FIELD_LABELS_EN,
} from './friendly-validation';

/**
 * Garde-fou de maintenance : chaque message d'erreur écrit en français dans le code (services,
 * gardes, DTO) doit avoir sa traduction anglaise dans friendly-messages.en.ts. Un message ajouté
 * sans traduction fait échouer ce test (en anglais, il serait remplacé par le message générique
 * du statut).
 *
 * Hors périmètre : la console Super Admin (src/admin, gestion des besoins et des serviteurs),
 * toujours en français.
 */

const SRC = join(__dirname, '..', '..');
const EXCLUDED = [
  /^admin\//,
  /^generated\//,
  /^testimonies\/needs-admin\.service\.ts$/,
  /^testimonies\/admin-needs\.controller\.ts$/,
  /^testimonies\/dto\/need\.dto\.ts$/,
  /^servants\/admin-servants\.service\.ts$/,
  /^servants\/servant-types\.service\.ts$/,
];

function sourceFiles(dir = SRC, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const rel = relative(SRC, path);
    if (EXCLUDED.some((re) => re.test(rel))) continue;
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (path.endsWith('.ts') && !path.endsWith('.spec.ts')) out.push(path);
  }
  return out;
}

const STATUS_BY_CLASS: Record<string, number> = {
  BadRequestException: 400,
  UnauthorizedException: 401,
  ForbiddenException: 403,
  NotFoundException: 404,
  ConflictException: 409,
  PayloadTooLargeException: 413,
  UnsupportedMediaTypeException: 415,
  UnprocessableEntityException: 422,
  TooManyCodesException: 429,
};

interface Thrown {
  where: string;
  status: number;
  /** Exemple de message (valeurs variables remplacées par « 3 ») */
  sample: string;
}

const files = sourceFiles().map((path) => ({
  path,
  source: ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  ),
}));

/** Constantes texte de premier niveau (`const MESSAGE = '…'`), tous fichiers confondus. */
const constants = new Map<string, string>();
for (const { source } of files) {
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const d of statement.declarationList.declarations) {
      if (
        ts.isIdentifier(d.name) &&
        d.initializer &&
        ts.isStringLiteralLike(d.initializer)
      ) {
        constants.set(d.name.text, d.initializer.text);
      }
    }
  }
}

/** Textes possibles d'une expression (littéral, gabarit, condition, constante). */
function texts(node: ts.Expression | undefined): string[] {
  if (!node) return [];
  if (ts.isParenthesizedExpression(node)) return texts(node.expression);
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isTemplateExpression(node)) {
    return [
      node.head.text +
        node.templateSpans.map((s) => `3${s.literal.text}`).join(''),
    ];
  }
  if (ts.isConditionalExpression(node)) {
    return [...texts(node.whenTrue), ...texts(node.whenFalse)];
  }
  if (ts.isIdentifier(node) && constants.has(node.text)) {
    return [constants.get(node.text)!];
  }
  if (ts.isObjectLiteralExpression(node)) {
    const message = node.properties.find(
      (p): p is ts.PropertyAssignment =>
        ts.isPropertyAssignment(p) && p.name.getText() === 'message',
    );
    return texts(message?.initializer);
  }
  return [];
}

function statusOf(node: ts.NewExpression, sf: ts.SourceFile): number {
  const name = node.expression.getText(sf);
  if (STATUS_BY_CLASS[name]) return STATUS_BY_CLASS[name];
  const second = node.arguments?.[1];
  const match = second && /HttpStatus\.(\w+)/.exec(second.getText(sf));
  if (match) return HttpStatus[match[1] as keyof typeof HttpStatus];
  return 400;
}

const thrown: Thrown[] = [];
const dtoMessages: Thrown[] = [];
for (const { path, source } of files) {
  const rel = relative(SRC, path);
  const visit = (node: ts.Node) => {
    if (
      ts.isNewExpression(node) &&
      /Exception$/.test(node.expression.getText(source))
    ) {
      const where = `${rel}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
      for (const sample of texts(node.arguments?.[0])) {
        thrown.push({ where, status: statusOf(node, source), sample });
      }
    }
    // Messages personnalisés des DTO : @MinLength(2, { message: '…' })
    if (
      rel.includes('/dto/') &&
      ts.isPropertyAssignment(node) &&
      node.name.getText(source) === 'message' &&
      ts.isDecorator(node.parent.parent?.parent)
    ) {
      const where = `${rel}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
      for (const sample of texts(node.initializer)) {
        dtoMessages.push({ where, status: 400, sample });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

/** Indices d'une phrase française (accents, mots courants). */
const FRENCH =
  /[àâçéèêëîïôûùœ]|\b(le|la|les|des|du|une|vous|votre|est|pas|ce|cette|introuvable|invalide|manquant|incorrect|requise)\b/i;

describe('messages d’erreur traduits en anglais', () => {
  it('trouve les messages du code', () => {
    expect(thrown.length).toBeGreaterThan(150);
    expect(dtoMessages.length).toBeGreaterThan(10);
  });

  it('chaque message lancé par un service a sa traduction anglaise', () => {
    const missing = thrown
      .filter(({ sample }) => sample.trim())
      .filter(
        ({ status, sample }) => !hasEnglish(friendlyMessage(status, sample)),
      )
      .map(
        ({ where, status, sample }) =>
          `${where} (${status}) ${friendlyMessage(status, sample)}`,
      );
    expect(missing).toEqual([]);
  });

  it('aucune phrase française dans les messages anglais', () => {
    const french = thrown
      .map(({ where, status, sample }) => ({
        where,
        en: friendlyMessage(status, sample, 'en'),
      }))
      .filter(({ en }) => FRENCH.test(en))
      .map(({ where, en }) => `${where} ${en}`);
    expect(french).toEqual([]);
  });

  it('chaque message personnalisé d’un DTO a sa traduction anglaise', () => {
    const missing = dtoMessages
      .filter(({ sample }) => sample.trim() && !hasEnglish(sample))
      .map(({ where, sample }) => `${where} ${sample}`);
    expect(missing).toEqual([]);
  });
});

describe('validation des DTO en anglais', () => {
  it('chaque champ nommé en français l’est aussi en anglais', () => {
    const missing = Object.keys(FIELD_LABELS).filter(
      (k) => !FIELD_LABELS_EN[k],
    );
    expect(missing).toEqual([]);
  });

  it('traduit les messages personnalisés des DTO', () => {
    expect(
      constraintSentence(
        'title',
        'minLength',
        'Donnez un titre au live (2 caractères minimum).',
        'en',
      ),
    ).toBe('Give the live a title (at least 2 characters).');
    expect(
      constraintSentence(
        'body',
        'maxLength',
        'Le commentaire ne peut pas dépasser 2000 caractères.',
        'en',
      ),
    ).toBe('The comment can’t be longer than 2000 characters.');
  });

  it('nomme les champs du back-office en anglais', () => {
    expect(
      constraintSentence('branchId', 'isUUID', 'branchId must be a UUID', 'en'),
    ).toBe(
      'The branch is no longer available. Refresh the page and try again.',
    );
    expect(
      constraintSentence(
        'scheduledAt',
        'isDateString',
        'scheduledAt must be a valid ISO 8601 date string',
        'en',
      ),
    ).toBe('The publication date isn’t a recognized date. Please check it.');
  });
});
