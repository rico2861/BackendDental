// Test e2e RÉEL de la vérification d'e-mail des comptes créés par un administrateur.
// Un serveur SMTP factice local capte les e-mails sortants ; on en extrait le vrai
// mot de passe temporaire (e-mail de bienvenue) puis le vrai code de vérification.
// Aucun mock du code applicatif : transaction SMTP réelle + endpoints réels.
import '../src/config/env.js'
import { spawn } from 'child_process'
import net from 'net'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'

const here = path.dirname(fileURLToPath(import.meta.url)), PORT = 3997
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dlev-'))
const dbdir = path.join(tmpRoot, 'db'); fs.mkdirSync(dbdir, { recursive: true }); process.env.DB_DIR = dbdir

// ── licence réelle (comme en prod) ──
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
const LIC_PUB = publicKey.export({ type: 'spki', format: 'pem' }); process.env.LICENSE_PUBLIC_KEY = LIC_PUB
const { issueLicense } = await import('../../../shared/license.js')
const { token: licToken } = issueLicense(privateKey.export({ type: 'pkcs8', format: 'pem' }), { clinic_id: 'test', clinic: 'Clinique de test', plan: '1y', machine_id: null })
const { installKey } = await import('../src/lib/license.js'); installKey(licToken)
const { pool } = await import('../src/db/pool.js')
const { migrate, ensureOwner } = await import('../src/db/migrate.js')
const c = await pool.connect(); await migrate(c, () => {}); await ensureOwner(c, 'owner@test.com', 'Temp#Passw0rd2026', () => {})
await c.query('update clinics set require_2fa=false'); c.release(); await pool.end()

// ── serveur SMTP factice : capture les e-mails ──
const inbox = []
const grabBodies = lines => { const runs = []; let cur = []
  for (const l of lines) { if (/^[A-Za-z0-9+/=]+$/.test(l) && l.length > 3) cur.push(l); else { if (cur.length) runs.push(cur.join('')); cur = [] } }
  if (cur.length) runs.push(cur.join(''))
  return runs.map(r => { try { return Buffer.from(r, 'base64').toString('utf8') } catch { return '' } }).join('\n') }
const smtp = net.createServer(s => { let buf = '', inData = false, dataLines = [], authStep = 0
  s.write('220 fake\r\n')
  s.on('data', d => { buf += d.toString('utf8'); let i
    while ((i = buf.indexOf('\r\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 2)
      if (inData) { if (line === '.') { inData = false; inbox.push(grabBodies(dataLines)); dataLines = []; s.write('250 ok\r\n') } else dataLines.push(line); continue }
      const up = line.toUpperCase()
      if (authStep === 1) { authStep = 2; s.write('334 UGFzc3dvcmQ6\r\n') }
      else if (authStep === 2) { authStep = 0; s.write('235 ok\r\n') }
      else if (up.startsWith('EHLO') || up.startsWith('HELO')) s.write('250 ok\r\n')
      else if (up.startsWith('AUTH LOGIN')) { authStep = 1; s.write('334 VXNlcm5hbWU6\r\n') }
      else if (up.startsWith('MAIL') || up.startsWith('RCPT')) s.write('250 ok\r\n')
      else if (up === 'DATA') { s.write('354 go\r\n'); inData = true }
      else if (up === 'QUIT') { s.write('221 bye\r\n'); s.end() }
      else s.write('250 ok\r\n') } }) })
await new Promise(r => smtp.listen(0, '127.0.0.1', r))
const smtpPort = smtp.address().port

// ── serveur applicatif, pointé sur le SMTP factice ──
const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'dlevst-'))
const server = spawn(process.execPath, [path.join(here, '../src/server.js')], { env: { ...process.env, DB_DIR: dbdir, LICENSE_PUBLIC_KEY: LIC_PUB, OWNER_EMAIL: '', OWNER_PASSWORD: '', PORT: String(PORT), STORAGE_DIR: storage, NODE_ENV: 'test', JWT_SECRET: crypto.randomBytes(48).toString('hex'), SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtpPort), SMTP_USER: 'x', SMTP_PASS: 'y', MAIL_FROM: 'Dental Assist <noreply@dental.test>', SAAS_URL: '' }, stdio: ['ignore', 'inherit', 'inherit'] })
const stop = () => { try { server.kill('SIGTERM') } catch {} try { smtp.close() } catch {} fs.rmSync(storage, { recursive: true, force: true }); setTimeout(() => fs.rmSync(tmpRoot, { recursive: true, force: true }), 300) }

let up = false
for (let i = 0; i < 60 && !up; i++) { try { up = (await fetch(`http://localhost:${PORT}/api/health`)).ok } catch {} if (!up) await new Promise(r => setTimeout(r, 200)) }
if (!up) { console.error('serveur KO'); stop(); process.exit(1) }

// ── petit client HTTP avec cookie ──
let jar = ''
const api = async (p, opt = {}) => { const r = await fetch(`http://localhost:${PORT}${p}`, { ...opt, headers: { 'Content-Type': 'application/json', ...(jar ? { Cookie: jar } : {}), ...(opt.headers || {}) } })
  const sc = r.headers.get('set-cookie'); if (sc) jar = sc.split(';')[0]
  let j = null; try { j = await r.json() } catch {} return { s: r.status, j } }
let pass = 0, fail = 0
const ok = (cond, name, info = '') => { if (cond) { pass++; console.log('PASS', name) } else { fail++; console.log('FAIL', name, info) } }
const waitMail = async n => { for (let i = 0; i < 50 && inbox.length < n; i++) await new Promise(r => setTimeout(r, 100)); return inbox.length >= n }

// 1) owner se connecte, change son mot de passe
let r = await api('/api/login', { method: 'POST', body: JSON.stringify({ email: 'owner@test.com', password: 'Temp#Passw0rd2026' }) })
ok(r.s === 200, 'owner: connexion', JSON.stringify(r.j))
r = await api('/api/change-password', { method: 'POST', body: JSON.stringify({ current: 'Temp#Passw0rd2026', next: 'Zx9qwPlm42Kd#' }) })
ok(r.s === 200, 'owner: mot de passe changé', JSON.stringify(r.j))

// 2) owner crée un compte personnel → e-mail de bienvenue capté (mot de passe temporaire)
r = await api('/api/users', { method: 'POST', headers: { 'x-confirm-password': 'Zx9qwPlm42Kd#' }, body: JSON.stringify({ role: 'SECRETARY', email: 'staff@test.com', first_name: 'Sara', last_name: 'Pierre', base_salary: 25000, commission_pct: 0 }) })
ok(r.s === 200, 'owner: compte personnel créé', JSON.stringify(r.j))
ok(await waitMail(1), 'e-mail de bienvenue reçu')
const welcome = inbox.join('\n')
const tmpPw = (welcome.match(/[A-Za-z0-9]{10,}aA7#/) || [])[0]
ok(!!tmpPw, 'mot de passe temporaire extrait de l’e-mail', tmpPw ? '' : welcome.slice(0, 200))

// 3) le personnel se connecte avec le mot de passe temporaire
jar = ''
r = await api('/api/login', { method: 'POST', body: JSON.stringify({ email: 'staff@test.com', password: tmpPw }) })
ok(r.s === 200 && !r.j.need_otp, 'personnel: connexion', JSON.stringify(r.j))
r = await api('/api/change-password', { method: 'POST', body: JSON.stringify({ current: tmpPw, next: 'Qm7vLkRp93Tz#' }) })
ok(r.s === 200, 'personnel: mot de passe changé', JSON.stringify(r.j))

// 4) /api/me signale la vérification requise
r = await api('/api/me')
ok(r.j && r.j.email_verify_required === true, 'me: email_verify_required=true', JSON.stringify(r.j))
ok(r.j && /[•*].*@/.test(r.j.email_masked || ''), 'me: email masqué fourni', JSON.stringify(r.j?.email_masked))

// 5) une action protégée est bloquée tant que l’e-mail n’est pas vérifié
r = await api('/api/patients', { method: 'POST', body: JSON.stringify({ first_name: 'Jean', last_name: 'Baptiste', phone: '+50937000000', address: 'Port-au-Prince', emergency_contact: 'Marc', emergency_phone: '+50938000000' }) })
ok(r.s === 403 && r.j.code === 'EMAIL_VERIFY_REQUIRED', 'action bloquée avant vérification', JSON.stringify(r.j))

// 6) demande du code → e-mail de vérification capté
const before = inbox.length
r = await api('/api/email/verify/start', { method: 'POST', body: JSON.stringify({}) })
ok(r.s === 200 && r.j.sent, 'code de vérification envoyé', JSON.stringify(r.j))
ok(await waitMail(before + 1), 'e-mail de vérification reçu')
const vmail = inbox.slice(before).join('\n')
const code = (vmail.match(/code de connexion à usage unique\s*:?\s*(\d{6})/) || vmail.match(/(?<!\d)(\d{6})(?!\d)/) || [])[1] || (vmail.match(/(?<!\d)(\d{6})(?!\d)/) || [])[1]
ok(!!code, 'code de vérification extrait', code ? '' : vmail.slice(0, 200))

// 7) mauvais code refusé, bon code accepté
r = await api('/api/email/verify/confirm', { method: 'POST', body: JSON.stringify({ code: '000000' }) })
ok(r.s === 400, 'mauvais code refusé', JSON.stringify(r.j))
r = await api('/api/email/verify/confirm', { method: 'POST', body: JSON.stringify({ code }) })
ok(r.s === 200 && r.j.ok, 'bon code accepté', JSON.stringify(r.j))

// 8) après vérification : plus de blocage, action autorisée
r = await api('/api/me')
ok(r.j && !r.j.email_verify_required, 'me: vérification levée', JSON.stringify(r.j))
r = await api('/api/patients', { method: 'POST', body: JSON.stringify({ first_name: 'Jean', last_name: 'Baptiste', phone: '+50937000000', address: 'Port-au-Prince', emergency_contact: 'Marc', emergency_phone: '+50938000000' }) })
ok(r.s === 200 || r.s === 201, 'action autorisée après vérification', JSON.stringify(r.j))

console.log(`\n${pass} réussis, ${fail} échoués`)
stop(); setTimeout(() => process.exit(fail ? 1 : 0), 400)
