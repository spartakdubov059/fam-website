import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:tls';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import nodemailer from 'nodemailer';
import { createSmtpVerificationSender } from '../services/smtp-verification-mail.mjs';

// A disposable loopback SMTP peer. The test trusts only its temporary CA.
test('verification codes traverse authenticated TLS and reject untrusted peers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'volna-smtp-tls-'));
  let server;
  const sockets = new Set(), messages = [];
  try {
    const config = join(dir, 'openssl.cnf'), keyFile = join(dir, 'key.pem'), certFile = join(dir, 'cert.pem');
    await writeFile(config, '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=localhost\n[ext]\nbasicConstraints=critical,CA:TRUE\nsubjectAltName=DNS:localhost\n');
    await writeFile(join(dir, 'password'), 'synthetic-password', { mode: 0o600 });
    execFileSync('openssl', ['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1',
      '-nodes','-days','1','-config',config,'-keyout',keyFile,'-out',certFile], { stdio:'ignore' });
    const key = await readFile(keyFile), cert = await readFile(certFile);
    server = createServer({ key, cert, minVersion:'TLSv1.2' }, socket => {
      sockets.add(socket); socket.once('close', () => sockets.delete(socket));
      socket.on('error', () => {});
      socket.write('220 localhost ESMTP\r\n');
      let buffer = '', authenticated = false, data = null;
      socket.on('data', chunk => {
        buffer += chunk.toString('utf8');
        while (buffer.includes('\r\n')) {
          const end = buffer.indexOf('\r\n'), line = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (data !== null) {
            if (line === '.') { messages.push(data.join('\n')); data = null; socket.write('250 queued\r\n'); }
            else data.push(line);
          } else if (/^EHLO /i.test(line)) socket.write('250-localhost\r\n250 AUTH PLAIN\r\n');
          else if (/^AUTH PLAIN /i.test(line)) {
            const credentials = Buffer.from(line.split(' ')[2], 'base64').toString();
            authenticated = credentials === '\0synthetic\0synthetic-password';
            socket.write(authenticated ? '235 authenticated\r\n' : '535 denied\r\n');
          } else if (/^MAIL FROM:/i.test(line)) socket.write(authenticated ? '250 sender ok\r\n' : '530 auth required\r\n');
          else if (/^RCPT TO:/i.test(line)) socket.write('250 recipient ok\r\n');
          else if (line === 'DATA') { data = []; socket.write('354 send data\r\n'); }
          else if (line === 'QUIT') socket.end('221 bye\r\n');
          else socket.write('500 unsupported\r\n');
        }
      });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const options = { host:'localhost', port:465, user:'synthetic', passwordFile:join(dir,'password'), from:'sender@example.test' };
    const transport = trusted => config => nodemailer.createTransport({ ...config, host:'127.0.0.1',
      port:server.address().port, tls:{ ...config.tls, ...(trusted ? { ca:cert } : {}) } });
    await createSmtpVerificationSender({ ...options, createTransport:transport(true) })({
      to:'student@example.test', code:'123456', purpose:'step_up' });
    assert.equal(messages.length, 1);
    const body = messages[0].split('\n\n')[1];
    assert.match(Buffer.from(body.replace(/\s/g, ''), 'base64').toString('utf8'), /123456/);
    await assert.rejects(createSmtpVerificationSender({ ...options, createTransport:transport(false) })({
      to:'student@example.test', code:'654321' }), /smtp_delivery_unavailable/);
    assert.equal(messages.length, 1);
    await writeFile(join(dir, 'password'), 'incorrect-synthetic-password');
    await assert.rejects(createSmtpVerificationSender({ ...options, createTransport:transport(true) })({
      to:'student@example.test', code:'654321' }), /smtp_delivery_unavailable/);
    assert.equal(messages.length, 1);
  } finally {
    for (const socket of sockets) socket.destroy();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive:true, force:true });
  }
});
