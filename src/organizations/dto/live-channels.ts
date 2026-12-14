import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsOptional, Matches, MaxLength } from 'class-validator';

const blankToNull = (value: unknown) => {
  if (typeof value !== 'string') return value;
  const v = value.trim();
  return v === '' ? null : v;
};

/** Ajoute https:// s'il manque. */
const withHttps = (value: unknown) => {
  const v = blankToNull(value);
  if (typeof v !== 'string') return v;
  return /^https?:\/\//i.test(v)
    ? v.replace(/^http:/i, 'https:')
    : `https://${v}`;
};

/** Lien de chaîne YouTube (youtube.com/@nom, /channel/…, /c/…) ; "" ou null le retire. */
export function YoutubeChannelField() {
  return applyDecorators(
    Transform(({ value }: { value: unknown }) => withHttps(value)),
    IsOptional(),
    MaxLength(300, { message: 'Le lien YouTube est trop long.' }),
    Matches(/^https:\/\/(www\.|m\.)?youtube\.com\/\S+$/i, {
      message:
        'Lien de chaîne YouTube invalide : collez un lien du type https://www.youtube.com/@votre-eglise.',
    }),
  );
}

/** Lien de page Facebook ; "" ou null le retire. */
export function FacebookPageField() {
  return applyDecorators(
    Transform(({ value }: { value: unknown }) => withHttps(value)),
    IsOptional(),
    MaxLength(300, { message: 'Le lien Facebook est trop long.' }),
    Matches(/^https:\/\/(www\.|m\.|web\.)?(facebook\.com|fb\.com)\/\S+$/i, {
      message:
        'Lien de page Facebook invalide : collez un lien du type https://www.facebook.com/votre-eglise.',
    }),
  );
}

/** Nom d'utilisateur TikTok, avec ou sans @, ou lien du profil ; "" ou null le retire. */
export function TiktokUsernameField() {
  return applyDecorators(
    Transform(({ value }: { value: unknown }) => {
      const v = blankToNull(value);
      if (typeof v !== 'string') return v;
      const fromUrl = /tiktok\.com\/@([^/?#\s]+)/i.exec(v);
      return (fromUrl ? fromUrl[1] : v).replace(/^@/, '');
    }),
    IsOptional(),
    Matches(/^[A-Za-z0-9._]{2,24}$/, {
      message:
        "Nom d'utilisateur TikTok invalide : 2 à 24 caractères (lettres, chiffres, points, tirets bas).",
    }),
  );
}
