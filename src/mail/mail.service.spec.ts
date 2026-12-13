import { Logger } from '@nestjs/common';
import { Transporter } from 'nodemailer';
import { maskEmail, SmtpMailSender } from './mail.service';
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
