import { markdownToHtml, markdownToText } from './markdown';
import {
  renderInformation,
  renderLoginCode,
  renderPasswordChanged,
  renderPasswordReset,
  renderVerifyEmail,
} from './templates';

describe('markdownToHtml', () => {
  it('échappe tout HTML libre', () => {
    const html = markdownToHtml(
      '<script>alert(1)</script> <img src=x onerror=alert(1)> "quote"',
    );
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;');
  });

  it('met en forme gras, italique, titres et listes', () => {
    const html = markdownToHtml(
      '## Titre\n\nUn **gras** et un *italique*.\n\n- un\n- deux\n\n1. a\n2. b',
    );
    expect(html).toContain('<strong>gras</strong>');
    expect(html).toContain('<em>italique</em>');
    expect(html).toContain('<h2');
    expect(html).toContain('<ul');
    expect(html).toContain('<ol');
  });

  it('n’accepte que les liens http(s) et mailto', () => {
    const html = markdownToHtml(
      '[ok](https://eclesify.com/a_b_c) [mal](javascript:alert(1)) [m](mailto:a@b.co)',
    );
    expect(html).toContain('href="https://eclesify.com/a_b_c"');
    expect(html).toContain('href="mailto:a@b.co"');
    expect(html).not.toContain('href="javascript');
  });

  it('ne laisse pas une adresse sortir de l’attribut href', () => {
    const html = markdownToHtml('[x](https://a.co/"onmouseover="alert(1))');
    expect(html).not.toMatch(/"onmouseover=/);
  });

  it('produit une version texte lisible', () => {
    expect(markdownToText('## Salut\n\n**fort** [lien](https://a.co)')).toBe(
      'Salut\n\nfort lien (https://a.co)',
    );
  });
});

describe('modèles d’e-mails', () => {
  const url = 'https://pro.eclesify.com/reinitialiser?token=abc';

  it('vérification : français et anglais, HTML et texte', () => {
    const fr = renderVerifyEmail({ lang: 'fr', name: 'Awa', url });
    expect(fr.subject).toBe('Confirmez votre adresse e-mail');
    expect(fr.html).toContain(url);
    expect(fr.html).toContain('#2563EB');
    expect(fr.text).toContain('Bonjour Awa,');
    expect(fr.text).toContain(url);
    const en = renderVerifyEmail({ lang: 'en', name: 'Awa', url });
    expect(en.subject).toBe('Confirm your email address');
    expect(en.text).toContain('Hello Awa,');
    expect(en.html).toContain('please do not reply');
  });

  it('pied de page et logo hébergé sur eclesify.com', () => {
    const mail = renderPasswordReset({ lang: 'fr', url });
    expect(mail.html).toContain(
      'Cet e-mail vous a été envoyé automatiquement, merci de ne pas y répondre',
    );
    expect(mail.html).toContain('https://eclesify.com/icon-192.png');
    expect(mail.text).toContain('eclesify.com');
  });

  it('échappe le prénom et le sujet', () => {
    const mail = renderInformation({
      lang: 'fr',
      subject: '<b>Hé</b>',
      bodyMarkdown: 'Texte',
    });
    expect(mail.html).not.toContain('<b>Hé</b>');
    expect(
      renderPasswordChanged({ lang: 'fr', name: '<i>x</i>' }).html,
    ).not.toContain('<i>x</i>');
  });
});

describe('renderLoginCode', () => {
  it('met le code dans le sujet et en grand, avec durée et mise en garde (FR)', () => {
    const m = renderLoginCode({ lang: 'fr', code: '123456' });
    expect(m.subject).toBe('Votre code Eclesify : 123456');
    expect(m.html).toContain('>123456</td>');
    expect(m.html).toContain('10 minutes');
    expect(m.text).toContain('Ne communiquez jamais ce code');
  });

  it('existe en anglais', () => {
    const m = renderLoginCode({ lang: 'en', code: '654321' });
    expect(m.subject).toBe('Your Eclesify code: 654321');
    expect(m.text).toContain('Never share this code');
  });
});
