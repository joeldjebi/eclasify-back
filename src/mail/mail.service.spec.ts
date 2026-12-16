import { Logger } from '@nestjs/common';
import { Transporter } from 'nodemailer';
import { createServer, Server } from 'node:net';
import { AuditService } from '../common/audit/audit.service';
import {
  MailService,
  MailTimeoutError,
  maskEmail,
  SmtpMailSender,
  withTimeout,
} from './mail.service';
import { otpMessage } from '../auth/otp.service';

describe('SmtpMailSender', () => {
  it('envoie avec l’expéditeur configuré (transport simulé)', async () => {
    const sendMail = jest.fn().mockResolvedValue({ messageId: '1' });
    const sender = new SmtpMailSender(
      { host: 'smtp.test', port: 587, from: 'Eclesify <no-reply@x.test>' },
      { sendMail } as unknown as Transporter,
    );
    await sender.send({ to: 'a@x.test', subject: 'Sujet', text: 'Corps' });
    expect(sendMail).toHaveBeenCalledWith({
      from: 'Eclesify <no-reply@x.test>',
      to: 'a@x.test',
      subject: 'Sujet',
      text: 'Corps',
    });
  });

  it('masque les adresses dans les journaux', () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    expect(maskEmail('awa@exemple.com')).toBe('a•••@exemple.com');
  });
});

describe('otpMessage', () => {
  it('suit le texte validé et tient dans un SMS', () => {
    const text = otpMessage('123456', 5);
    expect(text).toBe(
      'Eclesify : votre code est 123456. Il expire dans 5 min. Ne le partagez avec personne.',
    );
    expect(text.length).toBeLessThanOrEqual(160);
  });
});

/**
 * Reproduit le blocage de l'e-mail de test : un SMTP qui accepte le message mais ne confirme
 * jamais (ou très tard) la fin du DATA. L'envoi doit se terminer dans le délai, jamais pendre.
 */
describe('Envoi immédiat borné dans le temps', () => {
  let server: Server;
  let port: number;
  const sockets = new Set<import('node:net').Socket>();

  beforeAll(async () => {
    server = createServer((socket) => {
      sockets.add(socket);
      socket.on('error', () => undefined);
      let inData = false;
      let buffer = '';
      socket.write('220 silencieux ESMTP\r\n');
      socket.on('data', (chunk) => {
        buffer += chunk.toString();
        let i: number;
        while ((i = buffer.indexOf('\r\n')) >= 0) {
          const line = buffer.slice(0, i).toUpperCase();
          buffer = buffer.slice(i + 2);
          if (inData) {
            if (line === '.') inData = false; // message reçu, jamais de réponse finale
          } else if (line.startsWith('EHLO')) socket.write('250 ok\r\n');
          else if (line.startsWith('DATA')) {
            inData = true;
            socket.write('354 go\r\n');
          } else socket.write('250 ok\r\n');
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as import('node:net').AddressInfo).port;
  });

  afterAll(async () => {
    sockets.forEach((s) => s.destroy());
    await new Promise((r) => server.close(r));
  });

  const audit = { log: jest.fn() } as unknown as AuditService;

  it('SmtpMailSender abandonne via socketTimeout quand le DATA n’est jamais confirmé', async () => {
    const sender = new SmtpMailSender({
      host: '127.0.0.1',
      port,
      from: 'a@x.test',
      socketTimeout: 600,
    });
    const started = Date.now();
    await expect(
      sender.send({ to: 'b@x.test', subject: 'S', text: 'T' }),
    ).rejects.toBeDefined();
    expect(Date.now() - started).toBeLessThan(5_000);
    sender.close();
  });

  it('sendNow rend la main au délai fixé même si le pilote ne répond jamais', async () => {
    const service = new MailService(
      { name: 'muet', send: () => new Promise<void>(() => undefined) },
      audit,
    );
    const started = Date.now();
    await expect(
      service.sendNow({ to: 'b@x.test', subject: 'S', text: 'T' }, 300),
    ).rejects.toBeInstanceOf(MailTimeoutError);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('withTimeout laisse passer un envoi rapide et libère le minuteur', async () => {
    await expect(withTimeout(Promise.resolve(7), 10_000)).resolves.toBe(7);
  });

  it('ferme le transport à l’arrêt du serveur', async () => {
    const close = jest.fn();
    const service = new MailService(
      { name: 'x', send: () => Promise.resolve(), close },
      audit,
    );
    await service.onApplicationShutdown();
    expect(close).toHaveBeenCalledTimes(1);
  });
});
