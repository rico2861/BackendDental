#!/usr/bin/env node
// ════════════════════════════════════════════════════════════════════════════
//  TEST E-MAIL DE BOUT EN BOUT  —  inscription → réception
//
//  But : vérifier qu'un e-mail part RÉELLEMENT (et par quel canal) avec la
//  configuration actuelle, puis, en option, que l'inscription en ligne
//  déclenche bien l'e-mail de bienvenue.
//
//  Il réutilise le VRAI code d'envoi de la plateforme (src/mail.js), donc il
//  teste exactement ce qui tourne en production — pas une imitation.
//
//  ─ UTILISATION ─────────────────────────────────────────────────────────────
//   # 1) Préflight SMTP + e-mail de bienvenue réel, avec les variables Render/.env
//   node scripts/test-email-e2e.mjs --env ./.env --to vous@gmail.com
//
//   # 2) En plus, test complet via l'API en ligne (crée un vrai compte d'essai)
//   node scripts/test-email-e2e.mjs --env ./.env --to vous@gmail.com --api
//
//   Options :
//     --env <chemin>   charge un fichier .env (SMTP_*, RESEND_API_KEY, MAIL_*)
//     --to <e-mail>    destinataire du test (défaut : SMTP_USER / MAIL_FROM)
//     --api            exécute aussi l'inscription réelle via l'API
//     --url <url>      base de l'API (défaut : https://backenddental.onrender.com/saas)
//
//  ⚠ Secrets : ce script NE CONTIENT aucun secret. Il lit SMTP_PASS etc. depuis
//    l'environnement ou le fichier --env. Ne committez jamais votre .env.
//
//  ⚠ Gmail n'envoie qu'au nom du compte authentifié : SMTP_FROM doit être
//    l'adresse Gmail, et SMTP_PASS un « mot de passe d'application » (16 car.).
// ════════════════════════════════════════════════════════════════════════════

import fs from 'fs'

// ── petit lecteur d'arguments ────────────────────────────────────────────────
const args = process.argv.slice(2)
const opt = (name, def = null) => { const i = args.indexOf(name); return i >= 0 ? (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true) : def }
const has = name => args.includes(name)

// ── chargement optionnel d'un .env ──────────────────────────────────────────
function loadEnv(path) {
  if (!fs.existsSync(path)) { console.error(`✗ Fichier introuvable : ${path}`); process.exit(1) }
  const txt = fs.readFileSync(path, 'utf8')
  let n = 0
  for (const raw of txt.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('='); if (eq < 0) continue
    const key = line.slice(0, eq).trim()
    let val = line.slice(eq + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1)
    process.env[key] = val; n++
  }
  console.log(`• ${n} variables chargées depuis ${path}`)
}

const envPath = opt('--env')
if (envPath && typeof envPath === 'string') loadEnv(envPath)

// ── import du vrai module d'envoi (après avoir peuplé process.env) ───────────
const { mail } = await import('../src/mail.js')
const { platformSmtp, sendMail } = await import('../clinic/backend/src/lib/mail.js')

const to = (typeof opt('--to') === 'string' && opt('--to')) ||
  process.env.SMTP_USER || process.env.SMTP_FROM || process.env.MAIL_FROM
const stamp = new Date().toISOString().replace(/[:.]/g, '-')

console.log('\n══════════════════════════════════════════════════════')
console.log('  TEST E-MAIL — Dental Assist')
console.log('══════════════════════════════════════════════════════')

// ── Résumé de la configuration (sans jamais afficher les secrets) ───────────
const ps = platformSmtp()
console.log('\n[Configuration détectée]')
console.log('  SMTP_HOST :', process.env.SMTP_HOST || '(absent)')
console.log('  SMTP_PORT :', process.env.SMTP_PORT || '(défaut 465)')
console.log('  SMTP_USER :', process.env.SMTP_USER ? mask(process.env.SMTP_USER) : '(absent)')
console.log('  SMTP_PASS :', process.env.SMTP_PASS ? `défini (${process.env.SMTP_PASS.length} car.)` : '(absent)')
console.log('  SMTP_FROM :', process.env.SMTP_FROM || process.env.MAIL_FROM || '(absent)')
console.log('  RESEND    :', process.env.RESEND_API_KEY ? 'clé présente (repli)' : 'absent')
console.log('  → Expéditeur effectif :', ps ? ps.from : '(SMTP non configuré)')
console.log('  → Destinataire du test :', to || '(AUCUN — précisez --to)')

if (!to) { console.error('\n✗ Aucun destinataire. Ajoutez --to vous@gmail.com'); process.exit(1) }

let okCount = 0, failCount = 0
const pass = m => { okCount++; console.log('  ✓', m) }
const fail = m => { failCount++; console.log('  ✗', m) }

// ════════════════════════════════════════════════════════════════════════════
//  ÉTAPE 1 — Préflight SMTP brut (décisif : montre l'erreur exacte si échec)
// ════════════════════════════════════════════════════════════════════════════
console.log('\n[1/3] Préflight SMTP (connexion + authentification + envoi réel)')
if (!ps) {
  fail('SMTP non configuré (SMTP_HOST/USER/PASS manquants). Les e-mails passeront par Resend s\'il est configuré, sinon rien ne part.')
} else {
  try {
    await sendMail({
      ...ps, fromName: 'Dental Assist', to,
      subject: `✅ Test SMTP Dental — ${stamp}`,
      text: 'Ceci est un test SMTP brut de Dental Assist. Si vous lisez ce message, le serveur e-mail accepte vos identifiants et la livraison fonctionne.',
      html: '<p>Ceci est un <b>test SMTP brut</b> de Dental Assist.</p><p>Si vous lisez ce message, le serveur e-mail accepte vos identifiants et la livraison fonctionne.</p>'
    })
    pass(`SMTP accepté et message remis au serveur pour ${to}. Vérifiez la boîte de réception (et les spams).`)
  } catch (e) {
    fail(`SMTP a échoué : ${e.message}`)
    console.log('     → Causes fréquentes : mot de passe d\'application Gmail manquant/incorrect,')
    console.log('       « accès applications moins sécurisées » requis, ou SMTP_FROM ≠ compte authentifié.')
  }
}

// ════════════════════════════════════════════════════════════════════════════
//  ÉTAPE 2 — Vrai modèle « bienvenue » via le chemin de production (send())
//            Indique le canal réellement utilisé : smtp / resend / skipped
// ════════════════════════════════════════════════════════════════════════════
console.log('\n[2/3] E-mail de bienvenue réel (modèle de production, via send())')
try {
  const r = await mail.accountWelcome({ to, clinic: 'Cabinet Test E2E' })
  if (r?.ok && r.via === 'smtp') pass('Bienvenue envoyée via SMTP (Gmail). C\'est le comportement attendu.')
  else if (r?.ok && r.via === 'resend') { pass('Bienvenue envoyée via Resend (repli).'); warnResend() }
  else if (r?.skipped) fail(`Bienvenue NON envoyée (skipped=${JSON.stringify(r.skipped || true)}). Aucun canal opérationnel.`)
  else fail(`Résultat inattendu : ${JSON.stringify(r)}`)
} catch (e) {
  fail(`Envoi du modèle bienvenue impossible : ${e.message}`)
}

// ════════════════════════════════════════════════════════════════════════════
//  ÉTAPE 3 — (option --api) Inscription réelle en ligne → déclenche l'e-mail
// ════════════════════════════════════════════════════════════════════════════
console.log('\n[3/3] Inscription via l\'API en ligne', has('--api') ? '' : '(ignorée — ajoutez --api)')
if (has('--api')) {
  const base = (typeof opt('--url') === 'string' && opt('--url')) || 'https://backenddental.onrender.com/saas'
  // adresse unique pour éviter « un compte existe déjà » ; alias +e2e si Gmail
  const [u, d] = to.split('@')
  const regEmail = d ? `${u}+e2e-${Date.now()}@${d}` : to
  console.log('  URL     :', base + '/api/account/register')
  console.log('  E-mail  :', regEmail, '(alias — arrive dans la même boîte que', to + ')')
  try {
    const res = await fetch(base + '/api/account/register', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Cabinet Test E2E', email: regEmail, password: 'Test1234!', city: 'Port-au-Prince', phone: '+509 0000 0000' })
    })
    const j = await res.json().catch(() => ({}))
    if (res.ok && j.token) {
      pass(`Compte créé en ligne (clinic ${j.clinic?.id || '?'}). L'e-mail de bienvenue a été déclenché côté serveur.`)
      console.log('     → Confirmez la réception dans la boîte de', to)
      console.log('     ⚠ Pensez à supprimer ce compte de test ensuite (ou lancez une réinitialisation DB).')
    } else if (res.status === 503) {
      fail('Serveur en démarrage (503 WARMING). Réessayez dans ~30 s (cold start Render).')
    } else {
      fail(`Inscription refusée (HTTP ${res.status}) : ${j.error || JSON.stringify(j)}`)
    }
  } catch (e) {
    fail(`Appel API impossible : ${e.message}`)
  }
}

// ── Bilan ───────────────────────────────────────────────────────────────────
console.log('\n══════════════════════════════════════════════════════')
console.log(`  BILAN : ${okCount} ✓   ${failCount} ✗`)
console.log('══════════════════════════════════════════════════════')
if (failCount === 0) {
  console.log('  Tout est vert côté envoi. Confirmez visuellement la réception')
  console.log(`  de 1 à 3 e-mails dans la boîte de ${to} (pensez aux spams).`)
} else {
  console.log('  Des envois ont échoué — voir les messages ci-dessus.')
  console.log('  Rappel : sur Render, renseignez SMTP_HOST/PORT/USER/PASS/SMTP_FROM')
  console.log('  (fichier BackendDental-FINAL.env) puis redéployez.')
}
process.exit(failCount === 0 ? 0 : 1)

// ── utilitaires ──────────────────────────────────────────────────────────────
function mask(s) { const [u, d] = String(s).split('@'); if (!d) return s[0] + '***'; return u.slice(0, 2) + '***@' + d }
function warnResend() {
  console.log('     ⚠ Via Resend : si MAIL_FROM = onboarding@resend.dev (mode test),')
  console.log('       seul le propriétaire du compte Resend reçoit. Préférez Gmail SMTP.')
}
