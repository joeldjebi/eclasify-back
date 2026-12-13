import { ValidationError } from '@nestjs/common';
import { friendlyMessage, looksTechnical } from './friendly-messages';
import { constraintSentence, friendlyValidation } from './friendly-validation';

describe('friendlyMessage', () => {
  it('ne montre jamais de détail technique pour une erreur serveur', () => {
    expect(friendlyMessage(500, 'PrismaClientUnknownRequestError: boom')).toBe(
      'Petit contretemps de notre côté. Réessayez dans un instant.',
    );
  });

  it('remplace les messages anglais par défaut de NestJS', () => {
    expect(friendlyMessage(404, 'Cannot GET /api/v1/nope')).toMatch(
      /n’est plus disponible/,
    );
    expect(friendlyMessage(413, 'File too large')).toMatch(/un peu lourd/);
    expect(friendlyMessage(400, 'Validation failed (uuid is expected)')).toBe(
      'Certaines informations sont à vérifier. Corrigez-les puis réessayez.',
    );
    expect(
      friendlyMessage(429, 'ThrottlerException: Too Many Requests'),
    ).toMatch(/^Doucement/);
  });

  it('adoucit les messages métier du catalogue', () => {
    expect(friendlyMessage(404, 'Enseignement introuvable.')).toBe(
      'Ce message n’est plus disponible. Découvrez d’autres prédications.',
    );
    expect(friendlyMessage(401, 'Session expirée, reconnectez-vous.')).toBe(
      'Pour continuer, reconnectez-vous en un instant.',
    );
    expect(friendlyMessage(413, 'Fichier trop lourd : 300 Mo maximum.')).toBe(
      'Ce fichier est un peu lourd (max 300 Mo). Essayez une version plus légère.',
    );
    expect(
      friendlyMessage(400, 'Format non accepté pour AUDIO : text/plain.'),
    ).toMatch(/Choisissez un audio/);
  });

  it('garde les messages métier français déjà clairs', () => {
    expect(friendlyMessage(400, 'Trois thèmes au maximum.')).toBe(
      'Trois thèmes au maximum.',
    );
    expect(
      friendlyMessage(429, 'Patientez 42 s avant de demander un nouveau code.'),
    ).toBe('Patientez 42 s avant de demander un nouveau code.');
    expect(
      friendlyMessage(
        403,
        'Seul un administrateur de l’organisation peut nommer un ORG_ADMIN.',
      ),
    ).not.toMatch(/ORG_ADMIN/);
  });

  it('reconnaît les messages techniques', () => {
    expect(looksTechnical('Internal server error')).toBe(true);
    expect(looksTechnical('Code invalide.')).toBe(false);
  });
});

describe('friendlyValidation', () => {
  const err = (
    property: string,
    constraints: Record<string, string>,
  ): ValidationError => ({ property, constraints, children: [] });

  it('transforme les messages de class-validator en phrases françaises', () => {
    const { message, fields } = friendlyValidation([
      err('title', {
        maxLength: 'title must be shorter than or equal to 200 characters',
      }),
      err('description', {
        maxLength:
          'description must be shorter than or equal to 5000 characters',
      }),
    ]);
    expect(fields.title).toBe(
      'Le titre est un peu long (200 caractères maximum).',
    );
    expect(fields.description).toBe(
      'La description est un peu longue (5000 caractères maximum).',
    );
    expect(message).not.toMatch(/must|title/);
  });

  it('message engageant pour un titre manquant', () => {
    expect(
      constraintSentence('title', 'isNotEmpty', 'title should not be empty'),
    ).toBe('Ajoutez un titre pour que les fidèles trouvent votre message.');
  });

  it('propriété inattendue : pas de nom technique', () => {
    expect(
      constraintSentence(
        'foo',
        'whitelistValidation',
        'property foo should not exist',
      ),
    ).not.toMatch(/foo/);
  });

  it('garde les messages personnalisés, sans le nom technique du champ', () => {
    expect(
      constraintSentence(
        'slug',
        'matches',
        'slug : lettres minuscules, chiffres et tirets.',
      ),
    ).toBe('L’adresse web : lettres minuscules, chiffres et tirets.');
    expect(
      constraintSentence('body', 'isNotEmpty', 'Le commentaire est vide.'),
    ).toBe('Le commentaire est vide.');
  });

  it('parcourt les objets imbriqués', () => {
    const { fields } = friendlyValidation([
      {
        property: 'items',
        children: [err('name', { isString: 'name must be a string' })],
      },
    ]);
    expect(fields['items.name']).toBe(
      'Vérifiez le nom : la valeur saisie n’est pas reconnue.',
    );
  });
});
