import nodemailer from 'nodemailer';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

const email = value => typeof value === 'string' && value.length <= 254
  && /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?\.[a-zA-Z]{2,63}$/.test(value);

export function createSmtpVerificationSender({ host, port, user, passwordFile, from,
  createTransport = nodemailer.createTransport } = {}) {
  if (typeof host !== 'string' || !/^(?=.{1,253}$)[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(host)
      || String(port) !== '465' || typeof user !== 'string' || !user || user.length > 254
      || /[\x00-\x1f\x7f]/.test(user) || typeof passwordFile !== 'string' || !isAbsolute(passwordFile)
      || !email(from) || typeof createTransport !== 'function') throw new TypeError('invalid_smtp_configuration');

  async function password() {
    let file;
    try {
      file = await open(passwordFile, constants.O_RDONLY | constants.O_NOFOLLOW);
      const info = await file.stat();
      if (!info.isFile() || (info.mode & 0o077) || info.size < 1 || info.size > 4096) throw Error();
      const value = (await file.readFile('utf8')).replace(/\r?\n$/, '');
      if (!value || /[\x00-\x1f\x7f]/.test(value)) throw Error();
      return value;
    } catch { throw Error('smtp_credentials_unavailable'); }
    finally { await file?.close().catch(() => {}); }
  }
  async function send({ to, code, purpose = 'verification' } = {}) {
    if (!email(to) || !/^\d{6}$/.test(code || '') || !['verification','step_up'].includes(purpose))
      throw new TypeError('invalid_verification_message');
    const pass = await password();
    let transport;
    try {
      transport = createTransport({ host, port: 465, secure: true,
      auth: { user, pass }, tls: { rejectUnauthorized: true, servername: host, minVersion: 'TLSv1.2' },
      connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 8000,
      disableFileAccess: true, disableUrlAccess: true, logger: false, debug: false });
      const result = await transport.sendMail({ from, to,
        subject: purpose === 'step_up' ? 'Код подтверждения входа' : 'Код подтверждения',
        text: 'Код: ' + code + '\nДействует 10 минут. Не сообщайте код другим людям.' });
      if (result?.accepted?.length !== 1 || String(result.accepted[0]).toLowerCase() !== to.toLowerCase() || result.rejected?.length) throw Error();
    } catch { throw Error('smtp_delivery_unavailable'); }
    finally { transport?.close?.(); }
  }
  // Existing Postbox adapters require an IAM token. SMTP authenticates separately.
  send.requiresAccessToken = false;
  send.hasCredential = async () => { try { return Boolean(await password()); } catch { return false; } };
  return send;
}
