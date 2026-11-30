// Envoi d'e-mails par SMTP, sans dépendance : TLS direct (port 465) ou STARTTLS (port 587/25), authentification LOGIN.
// Utilisé pour les codes de connexion à usage unique. Sans Internet, l'envoi échoue proprement (délai de 15 s).
import net from 'net'
import tls from 'tls'
import crypto from 'crypto'

// Alias : certains .env définissent SMTP_FROM au lieu de MAIL_FROM. On accepte les deux.
if (!process.env.MAIL_FROM && process.env.SMTP_FROM) process.env.MAIL_FROM = process.env.SMTP_FROM

const b64 = s => Buffer.from(String(s), 'utf8').toString('base64')
const hdr = s => /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`
export function sendMail({ host, port = 587, user, pass, from, fromName, replyTo, to, subject, text, html, timeout = 15000 }) {
  return new Promise((resolve, reject) => {
    let sock = null, buf = '', step = 0, done = false, timer = null
    const fail = e => { if (done) return; done = true; clearTimeout(timer); try { sock?.destroy() } catch {} reject(e instanceof Error ? e : new Error(String(e))) }
    timer = setTimeout(() => fail(new Error('Serveur e-mail injoignable (pas de connexion Internet ?)')), timeout)
    const send = l => sock.write(l + '\r\n')
    const boundary = 'dl' + crypto.randomBytes(8).toString('hex'), dom = String(from).split('@')[1] || 'localhost'
    const body = [`From: ${hdr(fromName || 'DENTAL')} <${from}>`, `To: <${to}>`, ...(replyTo ? [`Reply-To: <${replyTo}>`] : []), `Subject: ${hdr(subject)}`, `Date: ${new Date().toUTCString()}`, `Message-ID: <${crypto.randomUUID()}@${dom}>`, 'MIME-Version: 1.0', `Content-Type: multipart/alternative; boundary="${boundary}"`, '',
      `--${boundary}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64(text).replace(/.{76}/g, '$&\r\n'), `--${boundary}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64(html || text).replace(/.{76}/g, '$&\r\n'), `--${boundary}--`].join('\r\n').replace(/\r\n\./g, '\r\n..')
    const seq = [['EHLO dental-light', 250], ...(Number(port) === 587 ? [['STARTTLS', 220, 'tls'], ['EHLO dental-light', 250]] : []), ...(user ? [['AUTH LOGIN', 334], [b64(user), 334], [b64(pass), 235]] : []), [`MAIL FROM:<${from}>`, 250], [`RCPT TO:<${to}>`, 250], ['DATA', 354], [body + '\r\n.', 250], ['QUIT', 221]]
    const onLine = line => { const code = Number(line.slice(0, 3)); if (line[3] === '-') return   // réponse multiligne
      if (step === 0) { if (code !== 220) return fail(new Error('Serveur e-mail : ' + line)); send(seq[0][0]); step = 1; return }
      const [cmd, want, mode] = seq[step - 1]; if (code !== want) return fail(new Error(cmd.startsWith('AUTH') || want === 235 ? 'Identifiants e-mail refusés par le serveur' : 'Serveur e-mail : ' + line))
      if (mode === 'tls') { sock.removeAllListeners('data'); sock = tls.connect({ socket: sock, servername: host }, () => { send(seq[step][0]); step++ }); sock.on('data', onData); sock.on('error', fail); return }
      if (step >= seq.length) { done = true; clearTimeout(timer); sock.end(); return resolve({ ok: true }) }
      send(seq[step][0]); step++ }
    const onData = d => { buf += d.toString('utf8'); let i; while ((i = buf.indexOf('\r\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 2); onLine(l) } }
    sock = Number(port) === 465 ? tls.connect({ host, port: 465, servername: host }) : net.connect({ host, port: Number(port) })
    sock.on('data', onData); sock.on('error', e => fail(new Error(e.code === 'ENOTFOUND' || e.code === 'EAI_AGAIN' ? 'Serveur e-mail introuvable (pas de connexion Internet ?)' : 'Serveur e-mail : ' + e.message))); sock.on('close', () => { if (!done) fail(new Error('Connexion au serveur e-mail interrompue')) })
  }) }

// ── Secours sans configuration : Resend (HTTPS, port 443) ou relais via le backend SaaS ──
const SAAS_URL = () => (process.env.SAAS_URL || '').replace(/\/+$/, '')
export const resendReady = () => !!process.env.RESEND_API_KEY
// SMTP de la plateforme (env) : expéditeur unique pour toute l'application (ex. Hostinger)
export const platformSmtp = () => {
  const host = process.env.SMTP_HOST; if (!host) return null
  const user = process.env.SMTP_USER || ''
  let pass = process.env.SMTP_PASS || ''
  // Gmail affiche le mot de passe d'application en 4 groupes séparés par des espaces
  // (ex. « hebs vqmy hdeq caqo »), mais ceux-ci sont DÉCORATIFS : le serveur attend
  // 16 caractères sans espace, sinon l'authentification est refusée. On les retire
  // automatiquement pour Gmail afin que la valeur copiée-collée fonctionne telle quelle.
  if (/gmail\.com|googlemail/i.test(host)) pass = pass.replace(/\s+/g, '')
  if (!user || !pass) return null
  // Expéditeur de l'enveloppe SMTP : on privilégie SMTP_FROM (ex. Gmail), car un serveur
  // comme Gmail n'accepte d'envoyer qu'au nom du compte authentifié. Repli : MAIL_FROM, puis l'utilisateur.
  const src = process.env.SMTP_FROM || process.env.MAIL_FROM
  const from = (src && (src.match(/<([^>]+)>/)?.[1] || src.trim())) || user
  return { host, port: Number(process.env.SMTP_PORT) || 465, user, pass, from }
}
const smtpReady = () => !!platformSmtp()

async function post(url, body, headers = {}) {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 15000)
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctrl.signal })
    if (!r.ok) throw new Error((await r.text().catch(() => '')).slice(0, 140) || ('HTTP ' + r.status))
    return r
  } finally { clearTimeout(t) }
}

export async function sendViaResend({ to, subject, text, html, fromName, replyTo }) {
  const addr = process.env.MAIL_FROM ? (process.env.MAIL_FROM.match(/<([^>]+)>/)?.[1] || process.env.MAIL_FROM.trim()) : 'onboarding@resend.dev'
  const base = process.env.MAIL_FROM && process.env.MAIL_FROM.includes('<') ? process.env.MAIL_FROM.replace(/<.*/, '').trim().replace(/^"|"$/g, '') : 'Dental Assist'
  const name = (fromName || base).replace(/[<>"\r\n]/g, '').trim() || 'Dental Assist'
  const from = `${name} <${addr}>`
  const payload = { from, to, subject, html: html || text, text }
  const rt = replyTo || process.env.MAIL_REPLY_TO; if (rt) payload.reply_to = rt
  await post('https://api.resend.com/emails', payload, { Authorization: `Bearer ${process.env.RESEND_API_KEY}` })
  return { ok: true }
}

// Relais : l'app demande au backend SaaS d'envoyer (la clé e-mail reste sur le serveur).
export async function relayMail({ clinic_id, fingerprint, to, subject, text, html, fromName, replyTo }) {
  if (!SAAS_URL()) throw new Error('Relais e-mail indisponible (SAAS_URL non défini)')
  await post(SAAS_URL() + '/api/relay-mail', { clinic_id, fingerprint, to, subject, text, html, fromName, replyTo })
  return { ok: true }
}

// Choisit automatiquement : SMTP de la clinique → Resend local → relais SaaS.
export async function deliver({ cfg, relay, to, subject, text, html, fromName, replyTo }) {
  if (cfg?.host) { try { return await sendMail({ ...cfg, fromName, replyTo, to, subject, text, html }) } catch (e) { if (!smtpReady() && !resendReady() && !SAAS_URL()) throw e } }
  // SMTP plateforme (Hostinger…) : prioritaire s'il est configuré — fiable même si la clé Resend est absente/invalide
  const ps = platformSmtp()
  if (ps) { try { return await sendMail({ ...ps, fromName, replyTo, to, subject, text, html }) } catch (e) { if (!resendReady() && !SAAS_URL()) throw e } }
  if (resendReady()) return await sendViaResend({ to, subject, text, html, fromName, replyTo })
  if (relay && SAAS_URL()) return await relayMail({ ...relay, fromName, replyTo, to, subject, text, html })
  throw new Error("Aucun moyen d'envoi d'e-mail (SMTP de la clinique, Resend ou relais SaaS)")
}
