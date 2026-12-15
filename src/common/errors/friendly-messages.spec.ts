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

describe('friendlyMessage en anglais', () => {
  it('traduit les messages du catalogue', () => {
    expect(friendlyMessage(404, 'Enseignement introuvable.', 'en')).toBe(
      'This message is no longer available. Discover other messages.',
    );
    expect(friendlyMessage(401, 'Code invalide ou expiré.', 'en')).toMatch(
      /^This code doesn’t match/,
    );
    expect(
      friendlyMessage(
        429,
        'Patientez 42 s avant de demander un nouveau code.',
        'en',
      ),
    ).toBe('Wait 42 s before requesting a new code.');
    expect(
      friendlyMessage(
        429,
        'Trop de commentaires : 5 par minute au maximum. Réessayez plus tard.',
        'en',
      ),
    ).toBe(
      'Easy there 🙂 5 comments per minute at most. Wait a little before the next one.',
    );
  });

  it('remplace un message technique ou non traduit par le message par défaut', () => {
    expect(friendlyMessage(500, 'boom', 'en')).toBe(
      'Something went wrong on our side. Please try again in a moment.',
    );
    expect(
      friendlyMessage(400, 'Un message métier pas encore traduit.', 'en'),
    ).toBe('Some details need checking. Please correct them and try again.');
  });

  it('a une traduction pour chaque message par défaut', () => {
    for (const status of [400, 401, 403, 404, 409, 413, 415, 429, 500, 503]) {
      expect(friendlyMessage(status, '', 'en')).not.toMatch(/[éèàùç]/);
    }
  });
});

describe('friendlyValidation en anglais', () => {
  it('écrit les phrases en anglais', () => {
    const errors = [
      {
        property: 'title',
        constraints: { isNotEmpty: 'title should not be empty' },
      },
      {
        property: 'language',
        constraints: { isIn: 'language must be one of the following values' },
      },
    ] as ValidationError[];
    const { message, fields } = friendlyValidation(errors, 'en');
    expect(fields.title).toBe('Add a title so people can find your message.');
    expect(fields.language).toBe(
      'Choose the message language from the options provided.',
    );
    expect(message).toMatch(/^Add a title/);
  });
});
