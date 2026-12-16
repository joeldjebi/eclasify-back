import {
  BRAND_BLUE,
  BRAND_TEXT,
  escapeHtml,
  markdownToHtml,
  markdownToText,
} from './markdown';
import { AppLanguage } from '../common/i18n/language';

/**
 * Modèles d'e-mails Eclesify : HTML à base de tables et de styles en ligne (compatible avec
 * les clients mail), version texte, français ou anglais. Le logo est hébergé sur eclesify.com
 * (aucune pièce jointe).
 */

export const SITE_URL = 'https://eclesify.com';
export const LOGO_URL = `${SITE_URL}/icon-192.png`;

export interface RenderedMail {
  subject: string;
  html: string;
  text: string;
}

const COPY = {
  fr: {
    hello: (name?: string | null) => (name ? `Bonjour ${name},` : 'Bonjour,'),
    footer:
      'Eclesify · Cet e-mail vous a été envoyé automatiquement, merci de ne pas y répondre',
    fallback:
      'Si le bouton ne fonctionne pas, copiez ce lien dans votre navigateur :',
    team: 'L’équipe Eclesify',
    verify: {
      subject: 'Confirmez votre adresse e-mail',
      preheader: 'Un clic pour finir la création de votre compte Eclesify.',
      title: 'Confirmez votre adresse e-mail',
      intro:
        'Bienvenue sur Eclesify. Pour terminer la création de votre compte, confirmez que cette adresse est bien la vôtre.',
      button: 'Confirmer mon adresse',
      note: (h: number) =>
        `Ce lien est valable ${h} heures et ne peut servir qu’une fois. Si vous n’êtes pas à l’origine de cette inscription, ignorez simplement cet e-mail.`,
    },
    reset: {
      subject: 'Réinitialisez votre mot de passe',
      preheader:
        'Choisissez un nouveau mot de passe pour votre compte Eclesify.',
      title: 'Réinitialisez votre mot de passe',
      intro:
        'Vous avez demandé à réinitialiser le mot de passe de votre compte Eclesify. Cliquez sur le bouton ci-dessous pour en choisir un nouveau.',
      button: 'Choisir un nouveau mot de passe',
      note: (m: number) =>
        `Ce lien est valable ${m === 60 ? '1 heure' : `${m} minutes`} et ne peut servir qu’une fois. Si vous n’avez rien demandé, ignorez cet e-mail : votre mot de passe reste inchangé.`,
    },
    changed: {
      subject: 'Votre mot de passe a été modifié',
      preheader:
        'Le mot de passe de votre compte Eclesify vient d’être modifié.',
      title: 'Votre mot de passe a été modifié',
      intro:
        'Le mot de passe de votre compte Eclesify vient d’être modifié et toutes vos sessions ont été fermées. Reconnectez-vous avec votre nouveau mot de passe.',
      note: 'Si vous n’êtes pas à l’origine de ce changement, réinitialisez votre mot de passe sans attendre avec « Mot de passe oublié ? » sur la page de connexion, puis contactez-nous.',
    },
  },
  en: {
    hello: (name?: string | null) => (name ? `Hello ${name},` : 'Hello,'),
    footer:
      'Eclesify · This email was sent automatically, please do not reply to it',
    fallback: 'If the button does not work, copy this link into your browser:',
    team: 'The Eclesify team',
    verify: {
      subject: 'Confirm your email address',
      preheader: 'One click to finish creating your Eclesify account.',
      title: 'Confirm your email address',
      intro:
        'Welcome to Eclesify. To finish creating your account, please confirm that this address is yours.',
      button: 'Confirm my address',
      note: (h: number) =>
        `This link is valid for ${h} hours and can only be used once. If you didn’t sign up, simply ignore this email.`,
    },
    reset: {
      subject: 'Reset your password',
      preheader: 'Choose a new password for your Eclesify account.',
      title: 'Reset your password',
      intro:
        'You asked to reset the password of your Eclesify account. Click the button below to choose a new one.',
      button: 'Choose a new password',
      note: (m: number) =>
        `This link is valid for ${m === 60 ? '1 hour' : `${m} minutes`} and can only be used once. If you didn’t ask for this, ignore this email: your password stays unchanged.`,
    },
    changed: {
      subject: 'Your password has been changed',
      preheader: 'The password of your Eclesify account was just changed.',
      title: 'Your password has been changed',
      intro:
        'The password of your Eclesify account was just changed and all your sessions were signed out. Sign in again with your new password.',
      note: 'If you didn’t make this change, reset your password right away with “Forgot password?” on the sign-in page, then contact us.',
    },
  },
} as const;

/** Bouton « bulletproof » : cellule colorée + lien (fonctionne aussi sous Outlook). */
function button(label: string, url: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;"><tr><td align="center" bgcolor="${BRAND_BLUE}" style="border-radius:10px;"><a href="${escapeHtml(url)}" target="_blank" style="display:inline-block;padding:14px 28px;font-family:Arial,Helvetica,sans-serif;font-size:16px;font-weight:700;line-height:1;color:#FFFFFF;text-decoration:none;border-radius:10px;">${escapeHtml(label)}</a></td></tr></table>`;
}

function paragraph(html: string, color = BRAND_TEXT, size = 16): string {
  return `<p style="margin:0 0 16px;font-size:${size}px;line-height:1.6;color:${color};">${html}</p>`;
}

interface LayoutInput {
  lang: AppLanguage;
  title: string;
  preheader: string;
  /** Contenu HTML déjà sûr */
  content: string;
}

function layout({ lang, title, preheader, content }: LayoutInput): string {
  const copy = COPY[lang];
  return `<!DOCTYPE html>
<html lang="${lang}" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light">
<title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:0;background-color:#FFFFFF;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#FFFFFF;">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;font-family:Arial,Helvetica,sans-serif;color:${BRAND_TEXT};">
<tr><td style="padding:0 0 24px;border-bottom:3px solid ${BRAND_BLUE};">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="vertical-align:middle;"><a href="${SITE_URL}" target="_blank"><img src="${LOGO_URL}" width="44" height="44" alt="Eclesify" style="display:block;border:0;border-radius:10px;"></a></td>
<td style="vertical-align:middle;padding-left:12px;font-family:Arial,Helvetica,sans-serif;font-size:22px;font-weight:700;color:${BRAND_TEXT};">Eclesify</td>
</tr></table>
</td></tr>
<tr><td style="padding:32px 0 8px;font-family:Arial,Helvetica,sans-serif;">
${content}
</td></tr>
<tr><td style="padding:24px 0 0;border-top:1px solid #E5E7EB;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.5;color:#6B7280;">
${escapeHtml(copy.footer)}<br>
<a href="${SITE_URL}" target="_blank" style="color:${BRAND_BLUE};text-decoration:underline;">eclesify.com</a>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

function textFooter(lang: AppLanguage): string {
  return ['', '--', COPY[lang].footer, SITE_URL].join('\n');
}

function actionMail(
  lang: AppLanguage,
  name: string | null | undefined,
  block: {
    subject: string;
    preheader: string;
    title: string;
    intro: string;
    button: string;
    note: string;
  },
  url: string,
): RenderedMail {
  const copy = COPY[lang];
  const content = [
    `<h1 style="margin:0 0 20px;font-size:24px;line-height:1.3;font-weight:700;color:${BRAND_TEXT};">${escapeHtml(block.title)}</h1>`,
    paragraph(escapeHtml(copy.hello(name))),
    paragraph(escapeHtml(block.intro)),
    button(block.button, url),
    paragraph(escapeHtml(block.note), '#4B5563', 14),
    paragraph(
      `${escapeHtml(copy.fallback)}<br><a href="${escapeHtml(url)}" style="color:${BRAND_BLUE};word-break:break-all;">${escapeHtml(url)}</a>`,
      '#6B7280',
      13,
    ),
    paragraph(escapeHtml(copy.team), BRAND_TEXT, 15),
  ].join('\n');
  const text = [
    copy.hello(name),
    '',
    block.intro,
    '',
    url,
    '',
    block.note,
    '',
    copy.team,
    textFooter(lang),
  ].join('\n');
  return {
    subject: block.subject,
    html: layout({
      lang,
      title: block.title,
      preheader: block.preheader,
      content,
    }),
    text,
  };
}

export const VERIFY_TTL_HOURS = 24;
export const RESET_TTL_MINUTES = 60;

export function renderVerifyEmail(input: {
  lang: AppLanguage;
  name?: string | null;
  url: string;
}): RenderedMail {
  const c = COPY[input.lang].verify;
  return actionMail(
    input.lang,
    input.name,
    { ...c, note: c.note(VERIFY_TTL_HOURS) },
    input.url,
  );
}

export function renderPasswordReset(input: {
  lang: AppLanguage;
  name?: string | null;
  url: string;
}): RenderedMail {
  const c = COPY[input.lang].reset;
  return actionMail(
    input.lang,
    input.name,
    { ...c, note: c.note(RESET_TTL_MINUTES) },
    input.url,
  );
}

export function renderPasswordChanged(input: {
  lang: AppLanguage;
  name?: string | null;
}): RenderedMail {
  const lang = input.lang;
  const c = COPY[lang].changed;
  const content = [
    `<h1 style="margin:0 0 20px;font-size:24px;line-height:1.3;font-weight:700;color:${BRAND_TEXT};">${escapeHtml(c.title)}</h1>`,
    paragraph(escapeHtml(COPY[lang].hello(input.name))),
    paragraph(escapeHtml(c.intro)),
    paragraph(escapeHtml(c.note), '#4B5563', 14),
    paragraph(escapeHtml(COPY[lang].team), BRAND_TEXT, 15),
  ].join('\n');
  const text = [
    COPY[lang].hello(input.name),
    '',
    c.intro,
    '',
    c.note,
    '',
    COPY[lang].team,
    textFooter(lang),
  ].join('\n');
  return {
    subject: c.subject,
    html: layout({ lang, title: c.title, preheader: c.preheader, content }),
    text,
  };
}

/** Gabarit des e-mails d'information du Super Admin : sujet et corps (Markdown) libres. */
export function renderInformation(input: {
  lang: AppLanguage;
  subject: string;
  bodyMarkdown: string;
}): RenderedMail {
  const lang = input.lang;
  const content = [
    `<h1 style="margin:0 0 20px;font-size:24px;line-height:1.3;font-weight:700;color:${BRAND_TEXT};">${escapeHtml(input.subject)}</h1>`,
    markdownToHtml(input.bodyMarkdown),
    paragraph(escapeHtml(COPY[lang].team), BRAND_TEXT, 15),
  ].join('\n');
  const preheader = markdownToText(input.bodyMarkdown)
    .replace(/\s+/g, ' ')
    .slice(0, 110);
  const text = [
    input.subject,
    '',
    markdownToText(input.bodyMarkdown),
    '',
    COPY[lang].team,
    textFooter(lang),
  ].join('\n');
  return {
    subject: input.subject,
    html: layout({ lang, title: input.subject, preheader, content }),
    text,
  };
}

// ── Code de connexion par e-mail ─────────────

export const LOGIN_CODE_TTL_MINUTES = 10;

const CODE_COPY = {
  fr: {
    login: {
      subject: (code: string) => `Votre code Eclesify : ${code}`,
      preheader: (code: string) =>
        `${code} est votre code de connexion Eclesify.`,
      title: 'Votre code de connexion',
      intro:
        'Saisissez ce code dans Eclesify pour vous connecter ou créer votre compte :',
    },
    change: {
      subject: (code: string) => `Votre code Eclesify : ${code}`,
      preheader: (code: string) =>
        `${code} confirme l’ajout de cette adresse à votre compte Eclesify.`,
      title: 'Confirmez votre adresse e-mail',
      intro:
        'Saisissez ce code dans Eclesify pour confirmer que cette adresse est bien la vôtre :',
    },
    validity: (m: number) =>
      `Ce code est valable ${m} minutes et ne peut servir qu’une fois.`,
    security:
      'Ne communiquez jamais ce code, à personne : l’équipe Eclesify ne vous le demandera jamais. Si vous n’êtes pas à l’origine de cette demande, ignorez simplement cet e-mail.',
  },
  en: {
    login: {
      subject: (code: string) => `Your Eclesify code: ${code}`,
      preheader: (code: string) => `${code} is your Eclesify sign-in code.`,
      title: 'Your sign-in code',
      intro:
        'Enter this code in Eclesify to sign in or to create your account:',
    },
    change: {
      subject: (code: string) => `Your Eclesify code: ${code}`,
      preheader: (code: string) =>
        `${code} confirms adding this address to your Eclesify account.`,
      title: 'Confirm your email address',
      intro:
        'Enter this code in Eclesify to confirm that this address is yours:',
    },
    validity: (m: number) =>
      `This code is valid for ${m} minutes and can only be used once.`,
    security:
      'Never share this code with anyone: the Eclesify team will never ask you for it. If you didn’t make this request, simply ignore this email.',
  },
} as const;

/** E-mail « Votre code Eclesify : 123456 » : code en grand, durée de validité et mise en garde. */
export function renderLoginCode(input: {
  lang: AppLanguage;
  code: string;
  ttlMinutes?: number;
  purpose?: 'login' | 'change';
}): RenderedMail {
  const lang = input.lang;
  const ttl = input.ttlMinutes ?? LOGIN_CODE_TTL_MINUTES;
  const c = CODE_COPY[lang][input.purpose ?? 'login'];
  const shared = CODE_COPY[lang];
  const content = [
    `<h1 style="margin:0 0 20px;font-size:24px;line-height:1.3;font-weight:700;color:${BRAND_TEXT};">${escapeHtml(c.title)}</h1>`,
    paragraph(escapeHtml(c.intro)),
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;width:100%;"><tr><td align="center" bgcolor="#EFF4FF" style="border:1px solid #D6E2FF;border-radius:12px;padding:22px 12px;font-family:'Courier New',Courier,monospace;font-size:40px;line-height:1;font-weight:700;letter-spacing:10px;color:${BRAND_BLUE};">${escapeHtml(input.code)}</td></tr></table>`,
    paragraph(escapeHtml(shared.validity(ttl)), BRAND_TEXT, 15),
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;width:100%;"><tr><td bgcolor="#FFF7E6" style="border-left:4px solid #F59E0B;border-radius:6px;padding:12px 14px;font-size:14px;line-height:1.55;color:#4B5563;">${escapeHtml(shared.security)}</td></tr></table>`,
    paragraph(escapeHtml(COPY[lang].team), BRAND_TEXT, 15),
  ].join('\n');
  const text = [
    c.intro,
    '',
    `    ${input.code}`,
    '',
    shared.validity(ttl),
    '',
    shared.security,
    '',
    COPY[lang].team,
    textFooter(lang),
  ].join('\n');
  return {
    subject: c.subject(input.code),
    html: layout({
      lang,
      title: c.title,
      preheader: c.preheader(input.code),
      content,
    }),
    text,
  };
}

// ── Reçu de semence ─────────────
export function renderSeedReceipt(input: {
  lang: AppLanguage;
  name?: string | null;
  number: string;
  date: Date;
  church: string;
  target: string;
  amount: string;
}): RenderedMail {
  const fr = input.lang === 'fr';
  const hello = COPY[input.lang].hello(input.name);
  const subject = fr
    ? `Votre reçu de semence ${input.number}`
    : `Your seed receipt ${input.number}`;
  const title = fr ? 'Merci pour votre semence' : 'Thank you for your seed';
  const blessing = fr ? 'Que Dieu vous bénisse.' : 'God bless you.';
  const when = new Intl.DateTimeFormat(fr ? 'fr-FR' : 'en-GB', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: 'UTC',
  }).format(input.date);
  const rows: [string, string][] = [
    [fr ? 'Reçu n°' : 'Receipt no.', input.number],
    [fr ? 'Date (UTC)' : 'Date (UTC)', when],
    [fr ? 'Église' : 'Church', input.church],
    [fr ? 'Pour' : 'For', input.target],
    [fr ? 'Montant' : 'Amount', input.amount],
  ];
  const table = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;border:1px solid #E5E7EB;border-radius:10px;">${rows
    .map(
      ([k, v]) =>
        `<tr><td style="padding:10px 14px;font-size:14px;color:#6B7280;">${escapeHtml(k)}</td><td align="right" style="padding:10px 14px;font-size:15px;font-weight:700;color:${BRAND_TEXT};">${escapeHtml(v)}</td></tr>`,
    )
    .join('')}</table>`;
  const content = [
    `<h1 style="margin:0 0 20px;font-size:24px;line-height:1.3;font-weight:700;color:${BRAND_TEXT};">${escapeHtml(title)}</h1>`,
    paragraph(escapeHtml(hello)),
    paragraph(
      escapeHtml(
        fr
          ? 'Votre semence a bien été reçue. Voici votre reçu.'
          : 'Your seed was received. Here is your receipt.',
      ),
    ),
    table,
    paragraph(escapeHtml(blessing)),
    paragraph(escapeHtml(COPY[input.lang].team), BRAND_TEXT, 15),
  ].join('\n');
  const text = [
    hello,
    '',
    fr
      ? 'Votre semence a bien été reçue. Voici votre reçu.'
      : 'Your seed was received. Here is your receipt.',
    '',
    ...rows.map(([k, v]) => `${k} : ${v}`),
    '',
    blessing,
    COPY[input.lang].team,
    textFooter(input.lang),
  ].join('\n');
  return {
    subject,
    html: layout({ lang: input.lang, title, preheader: subject, content }),
    text,
  };
}
