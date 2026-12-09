import fs from 'node:fs';
import path from 'node:path';

/**
 * SMTP when configured. Otherwise a local development mail catcher writes to
 * data/dev-mail.log. Nothing is ever returned to the browser, and the log is
 * gitignored. Production without SMTP simply cannot deliver mail.
 */
export function createMailer(config, logger = console) {
  if (config.smtp.configured) {
    let transporter = null;
    const load = async () => {
      if (!transporter) {
        const nodemailer = await import('nodemailer');
        transporter = nodemailer.default.createTransport({
          host: config.smtp.host,
          port: config.smtp.port,
          secure: config.smtp.secure,
          auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
          connectionTimeout: 10_000,
        });
      }
      return transporter;
    };
    return {
      mode: 'smtp',
      async send({ to, subject, text }) {
        const transport = await load();
        await transport.sendMail({ from: config.smtp.from, to, subject, text });
        return { delivered: true, channel: 'smtp' };
      },
    };
  }

  if (config.isProduction) {
    // Never write verification codes to disk in production; fail closed instead.
    logger.error('SMTP is not configured in production; email delivery is unavailable.');
    return {
      mode: 'unavailable',
      async send() {
        throw new Error('Email delivery is not configured in production.');
      },
    };
  }

  const file = path.join(config.dataDir, 'dev-mail.log');
  return {
    mode: 'file',
    async send({ to, subject, text }) {
      const entry = {
        at: new Date().toISOString(),
        to,
        from: config.smtp.from,
        subject,
        text,
        note: 'Development mail catcher. This file is local, gitignored and never served by the API.',
      };
      fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
      return { delivered: false, channel: 'dev-file' };
    },
  };
}
