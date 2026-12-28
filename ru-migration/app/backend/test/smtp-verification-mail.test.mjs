import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSmtpVerificationSender } from '../services/smtp-verification-mail.mjs';
import { createStepUpEmailVerification } from '../services/step-up-email-verification.mjs';
import { createRoleEmailVerification } from '../services/role-email-verification.mjs';

test('SMTP enforces TLS, private credentials and bounded messages', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'volna-smtp-'));
  const passwordFile = join(dir, 'password');
  try {
    await writeFile(passwordFile, 'synthetic-password', { mode: 0o600 });
    const options = { host:'mail.example.test', port:'465', user:'synthetic', passwordFile, from:'sender@example.test' };
    let config, message, closed = 0;
    const sender = createSmtpVerificationSender({ ...options, createTransport: c => {
      config = c;
      return { sendMail: async m => { message = m; return { accepted:[m.to], rejected:[] }; }, close: () => closed++ };
    } });
    assert.equal(await sender.hasCredential(), true);
    await sender({ to:'user@example.test', code:'123456', purpose:'step_up' });
    assert.equal(config.secure, true);
    assert.deepEqual(config.tls, { rejectUnauthorized:true, servername:options.host, minVersion:'TLSv1.2' });
    assert.equal(config.auth.pass, 'synthetic-password');
    assert.equal(config.disableFileAccess, true);
    assert.equal(message.to, 'user@example.test');
    assert.equal(closed, 1);
    await writeFile(passwordFile, 'rotated');
    await sender({ to:'user@example.test', code:'654321' });
    assert.equal(config.auth.pass, 'rotated');
    await assert.rejects(sender({ to:'user@example.test\\r\\nBcc: other', code:'123456' }), /invalid_verification_message/);
    await chmod(passwordFile, 0o644);
    assert.equal(await sender.hasCredential(), false);
    await assert.rejects(sender({ to:'user@example.test', code:'123456' }), /smtp_credentials_unavailable/);
    await chmod(passwordFile, 0o600);
    const link = join(dir, 'link'); await symlink(passwordFile, link);
    assert.equal(await createSmtpVerificationSender({ ...options, passwordFile:link }).hasCredential(), false);
    assert.throws(() => createSmtpVerificationSender({ ...options, port:'25' }), /invalid_smtp_configuration/);
    const failing = createSmtpVerificationSender({ ...options, createTransport: () => ({
      sendMail: async () => { throw Error('secret'); }, close: () => closed++ }) });
    await assert.rejects(failing({ to:'user@example.test', code:'123456' }), /^Error: smtp_delivery_unavailable$/);
  } finally { await rm(dir, { recursive:true, force:true }); }
});

test('SMTP challenge does not require a cloud IAM token; Postbox still does', async () => {
  let sent = 0;
  const sendEmail = async () => { sent++; };
  sendEmail.requiresAccessToken = false;
  const repository = {
    startStepUpEmailChallenge: async () => ({ ok:true }),
    verifyStepUpEmailChallenge: async () => ({}), clearStepUpEmailChallenge: async () => {},
    startRoleEmailVerification: async () => ({ ok:true }),
    verifyRoleEmailVerification: async () => ({}), isRoleEmailVerified: async () => false, clearRoleEmailChallenge: async () => {},
  };
  const identity = { issuer:'issuer', subject:'subject', email:'user@example.test', emailVerified:true };
  const options = { repository, verificationKey:'a'.repeat(32), sendEmail, createCode: () => '123456' };
  const step = createStepUpEmailVerification(options);
  assert.equal((await step.start(identity)).ok, true);
  assert.equal(sent, 1);
  const role = createRoleEmailVerification(options);
  assert.equal((await role.start(identity, { id:'student', school_id:'school', role:'student' })).ok, true);
  assert.equal(sent, 2);
  delete sendEmail.requiresAccessToken;
  assert.equal((await step.start(identity)).code, 'email_delivery_unavailable');
  assert.equal(sent, 2);
});
