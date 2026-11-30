// ═══════════════════════════════════════════════════════════════════════════
//  DENTAL — E-mails transactionnels (Resend, API HTTPS)
//  Porté de BackendDealPam. Envoi via https://api.resend.com (port 443, jamais
//  bloqué) — pas de SMTP. Clé dans l'environnement : RESEND_API_KEY.
//  Si la clé est absente : les e-mails sont seulement journalisés (pas d'erreur).
//  Templates personnalisés par scénario, mise en page responsive.
// ═══════════════════════════════════════════════════════════════════════════

import { sendMail as smtpSend, platformSmtp } from '../clinic/backend/src/lib/mail.js'
if (!process.env.MAIL_FROM && process.env.SMTP_FROM) process.env.MAIL_FROM = process.env.SMTP_FROM   // accepte SMTP_FROM comme alias
const B = { name: 'Dental Assist', teal: '#0ea5a4', dark: '#0d1b2a', text: '#374151', muted: '#6b7280', border: '#e5e7eb', coral: '#ff5d4d' }
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
const env = k => process.env[k]
const FROM = () => ({
  client: `"Dental Assist" <${env('MAIL_FROM') || 'dentalassist@gmail.com'}>`,
  admin: `"Dental Assist" <${env('MAIL_FROM_ADMIN') || env('MAIL_FROM') || 'dentalassist@gmail.com'}>`
})
const SUPPORT = () => env('MAIL_SUPPORT') || 'dentalassist@gmail.com'
const PHONE = () => env('CONTACT_PHONE') || '+509 3454 6896'
const SITE = () => (env('VITRINE_URL') || '').replace(/\/+$/, '')
const fdate = d => d ? new Date(d).toLocaleDateString('fr-FR', { timeZone: 'America/Port-au-Prince', dateStyle: 'long' }) : ''

// Permet d'injecter un faux "fetch" dans les tests.
let fetchImpl = (...a) => globalThis.fetch(...a)
export function _setFetch(f) { fetchImpl = f }

// ── Envoi bas niveau ─────────────────────────────────────────────────────────
async function send(to, subject, html, as = 'client') {
  if (!to) return { skipped: 'no_to' }
  const rt = env('MAIL_REPLY_TO') || env('MAIL_SUPPORT')
  // Repli Resend : DÉSACTIVÉ par défaut. On veut « tout en Gmail » ; basculer en douce sur
  // Resend masquerait un échec Gmail et enverrait par le mauvais expéditeur. Pour réactiver
  // le repli (ex. secours si Gmail atteint sa limite quotidienne) : MAIL_FALLBACK_RESEND=true.
  const allowResend = /^(1|true|oui|yes|on)$/i.test(env('MAIL_FALLBACK_RESEND') || '')
  // 1) SMTP plateforme (Gmail) — canal unique quand il est configuré.
  const ps = platformSmtp()
  if (ps) {
    try { await smtpSend({ ...ps, fromName: 'Dental Assist', replyTo: rt, to, subject, html }); return { ok: true, via: 'smtp' } }
    catch (e) {
      console.error('[mail] SMTP (Gmail) échec :', e.message)
      if (!allowResend) return { ok: false, via: 'smtp', error: e.message }   // Gmail uniquement : on remonte l'échec, pas de repli
      console.error('[mail] repli Resend activé (MAIL_FALLBACK_RESEND)')
    }
  }
  // 2) Resend : seulement si aucun SMTP configuré, OU si le repli a été explicitement autorisé.
  if (env('RESEND_API_KEY') && (!ps || allowResend)) {
    try {
      const payload = { from: FROM()[as], to, subject, html }; if (rt) payload.reply_to = rt
      const r = await fetchImpl('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${env('RESEND_API_KEY')}`, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      if (r.ok) return { ok: true, via: 'resend' }
      const t = await r.text().catch(() => ''); console.error('[mail] Resend échec', r.status, t)
    } catch (e) { console.error('[mail] Resend erreur', e.message) }
  }
  console.log(`[mail] (non configuré) → ${to} : ${subject}`); return { skipped: true }
}

// ── Composants de mise en page ───────────────────────────────────────────────
const layout = (preheader, body) => `<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-apple-disable-message-reformatting"></head>
<body style="margin:0;background:#f1f5f9;font-family:'Segoe UI',Arial,sans-serif">
<span style="display:none;max-height:0;overflow:hidden">${esc(preheader)}</span>
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:40px 16px"><tr><td align="center">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:580px">
  <tr><td style="padding-bottom:22px;text-align:center"><span style="font-size:24px;font-weight:800;color:${B.dark};letter-spacing:-.5px">${B.name}</span></td></tr>
  <tr><td style="background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 32px rgba(0,0,0,.07);border:1px solid ${B.border}">
    <table width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:40px 44px 36px">${body}</td></tr></table>
  </td></tr>
  <tr><td style="padding:22px 0 8px;text-align:center">
    <p style="margin:0 0 6px;color:#64748b;font-size:12.5px">© ${new Date().getFullYear()} Dental Assist · Haïti · ${PHONE()} · <a href="mailto:${SUPPORT()}" style="color:#64748b">${SUPPORT()}</a></p>
    <p style="margin:0;color:#94a3b8;font-size:11.5px">E-mail automatique — merci de ne pas répondre directement.</p>
  </td></tr>
</table></td></tr></table></body></html>`

const hero = (icon, bg, title, sub) => `<div style="text-align:center;margin-bottom:30px">
  <div style="width:70px;height:70px;background:${bg};border-radius:50%;margin:0 auto 16px;font-size:30px;line-height:70px">${icon}</div>
  <h1 style="margin:0 0 8px;color:${B.dark};font-size:23px;font-weight:800;letter-spacing:-.5px">${title}</h1>
  ${sub ? `<p style="margin:0;color:${B.muted};font-size:15px">${sub}</p>` : ''}</div>`
const greet = n => `<p style="margin:0 0 18px;color:${B.text};font-size:15.5px">Bonjour <strong>${esc(n)}</strong>,</p>`
const para = t => `<p style="margin:0 0 16px;color:${B.text};font-size:15px;line-height:1.75">${t}</p>`
const btn = (t, u, c = B.teal) => `<table cellpadding="0" cellspacing="0" style="margin:26px auto 0"><tr><td style="background:${c};border-radius:10px;padding:14px 34px"><a href="${u}" style="color:#fff;text-decoration:none;font-weight:700;font-size:15px">${t}</a></td></tr></table>`
const alertBox = (t, type = 'info') => { const C = { info: ['#eff6ff', '#1d4ed8'], warning: ['#fffbeb', '#92400e'], success: ['#f0fdf4', '#166534'], error: ['#fff1f2', '#991b1b'] }[type]; return `<div style="background:${C[0]};border-radius:10px;padding:15px 18px;margin:0 0 22px"><p style="margin:0;color:${C[1]};font-size:13.5px;line-height:1.7">${t}</p></div>` }
const codeBox = (label, code) => `<div style="background:#f0fdfb;border:2px solid ${B.teal};border-radius:14px;padding:22px;text-align:center;margin:0 0 22px">
  <p style="margin:0 0 6px;color:#64748b;font-size:11px;text-transform:uppercase;letter-spacing:2px;font-weight:700">${label}</p>
  <p style="margin:0;font-size:30px;font-weight:900;color:${B.dark};letter-spacing:4px;font-family:monospace">${esc(code)}</p></div>`
const kv = rows => `<table width="100%" cellpadding="0" cellspacing="0" style="border-radius:10px;overflow:hidden;border:1px solid ${B.border};margin:0 0 22px">${rows.map(([k, v]) => `<tr><td style="padding:10px 16px;background:#f9fafb;font-size:13px;color:${B.muted};border-bottom:1px solid ${B.border};width:42%">${k}</td><td style="padding:10px 16px;font-size:13.5px;color:${B.dark};font-weight:600;border-bottom:1px solid ${B.border}">${v}</td></tr>`).join('')}</table>`

const steps = () => `<ol style="color:${B.text};font-size:14.5px;line-height:1.9;padding-left:20px;margin:0 0 22px">
  <li>Téléchargez et installez le logiciel Dental.</li>
  <li>À l'ouverture, entrez votre <strong>code d'activation</strong>.</li>
  <li>Changez le mot de passe du propriétaire, et commencez à travailler.</li></ol>`

// ── Scénarios ────────────────────────────────────────────────────────────────

// 1) Nouvelle clinique — essai gratuit 15 jours (avec code + étapes)
export function welcomeTrial({ to, clinic, code, trialEnd }) {
  const dl = SITE() ? SITE() : (env('DOWNLOAD_URL') || '#')
  const body = `${hero('🎉', '#f0fdfb', `Bienvenue, ${esc(clinic)} !`, 'Votre essai gratuit de 15 jours a commencé')}
    ${greet(clinic)}
    ${para('Votre compte DENTAL est prêt. Voici votre code d’activation — gardez-le précieusement, il sert à activer chaque poste de votre clinique.')}
    ${codeBox("Code d'activation", code)}
    ${steps()}
    ${trialEnd ? alertBox(`Votre essai se termine le <strong>${fdate(trialEnd)}</strong>. Passez à un abonnement avant cette date pour continuer sans interruption.`, 'info') : ''}
    ${btn('Télécharger le logiciel', dl)}
    <hr style="border:none;border-top:1px solid ${B.border};margin:26px 0">
    <p style="margin:0;color:${B.muted};font-size:12.5px;text-align:center">Une question ? Écrivez-nous à <a href="mailto:${SUPPORT()}">${SUPPORT()}</a></p>`
  return send(to, `Bienvenue sur DENTAL — votre code : ${code}`, layout(`Votre essai DENTAL est prêt. Code : ${code}`, body), 'client')
}

// 2) Paiement confirmé — reçu + nouvelle échéance
export function paymentConfirmed({ to, clinic, plan, amount, currency = 'HTG', periodEnd, method }) {
  const planL = plan === '1y' ? '1 an' : '1 mois'
  const body = `${hero('✅', '#f0fdf4', 'Paiement confirmé', 'Votre abonnement est actif')}
    ${greet(clinic)}
    ${para('Merci ! Nous avons bien reçu votre paiement. Votre abonnement est prolongé.')}
    ${kv([['Formule', planL], ['Montant', `${new Intl.NumberFormat('fr-FR').format(amount)} ${currency}`], ['Méthode', { moncash: 'MonCash', nowpayments: 'Crypto (NOWPayments)', virement: 'Virement bancaire', free: 'Offert' }[method] || 'Virement'], ['Valable jusqu’au', fdate(periodEnd)]])}
    ${alertBox('La prolongation s’applique automatiquement à vos postes dès leur prochaine connexion à Internet.', 'success')}
    <p style="margin:0;color:${B.muted};font-size:12.5px;text-align:center">Un reçu officiel peut vous être fourni sur demande à <a href="mailto:${SUPPORT()}">${SUPPORT()}</a></p>`
  return send(to, `Paiement confirmé — abonnement ${planL} (DENTAL)`, layout(`Paiement reçu. Abonnement valable jusqu'au ${fdate(periodEnd)}.`, body), 'client')
}

// 3) Abonnement expire bientôt
export function expiringSoon({ to, clinic, daysLeft, periodEnd }) {
  const body = `${hero('⏳', '#fffbeb', 'Votre abonnement expire bientôt', `Plus que ${daysLeft} jour(s)`)}
    ${greet(clinic)}
    ${para(`Votre abonnement DENTAL arrive à échéance le <strong>${fdate(periodEnd)}</strong>. Renouvelez-le pour éviter toute interruption.`)}
    ${alertBox('Après l’échéance, vous disposez de <strong>3 jours de grâce</strong>, puis l’accès est bloqué jusqu’au renouvellement.', 'warning')}
    ${SITE() ? btn('Renouveler maintenant', SITE() + '/#tarifs') : ''}`
  return send(to, `Votre abonnement expire dans ${daysLeft} jour(s) — DENTAL`, layout(`Votre abonnement expire le ${fdate(periodEnd)}.`, body), 'client')
}

// 4) Blocage pour non-paiement — données conservées 90 jours
export function blocked({ to, clinic, retentionUntil }) {
  const body = `${hero('🔒', '#fff1f2', 'Accès suspendu', 'Abonnement non renouvelé')}
    ${greet(clinic)}
    ${para('Faute de renouvellement, l’accès à DENTAL a été suspendu sur vos postes.')}
    ${alertBox(`<strong>Vos données ne sont pas perdues.</strong> Elles restent sur votre ordinateur et sont conservées${retentionUntil ? ` jusqu’au <strong>${fdate(retentionUntil)}</strong>` : ' pendant 90 jours'}. Dès votre paiement, tout est rétabli immédiatement, sans aucune perte.`, 'info')}
    ${SITE() ? btn('Renouveler et débloquer', SITE() + '/#tarifs', B.coral) : ''}
    <p style="margin:18px 0 0;color:${B.muted};font-size:12.5px;text-align:center">Besoin d’aide ? <a href="mailto:${SUPPORT()}">${SUPPORT()}</a></p>`
  return send(to, 'Accès suspendu — vos données sont conservées (DENTAL)', layout('Accès suspendu. Vos données sont conservées 90 jours.', body), 'client')
}

// 5) Alerte interne (équipe)
export function teamAlert({ subject, html, to }) {
  const dest = to || env('MAIL_FROM_ADMIN') || env('MAIL_FROM') || SUPPORT()
  return send(dest, `[DENTAL] ${subject}`, layout(subject, `${hero('🔔', '#eff6ff', subject)}<div style="color:${B.text};font-size:14.5px;line-height:1.75">${html}</div>`), 'admin')
}

// Rappel du code d'activation (récupération depuis la vitrine)
export function codeReminder({ to, clinic, code }) {
  const body = `${hero('🔑', '#f0fdfb', 'Votre code d’activation', esc(clinic))}
    ${greet(clinic)}
    ${para('Voici le code d’activation de votre clinique. Entrez-le dans le logiciel DENTAL pour activer chaque poste.')}
    ${codeBox("Code d'activation", code)}
    ${SITE() ? btn('Télécharger le logiciel', (env('DOWNLOAD_URL') || SITE())) : ''}
    <p style="margin:18px 0 0;color:${B.muted};font-size:12.5px;text-align:center">Vous n’êtes pas à l’origine de cette demande ? Ignorez cet e-mail.</p>`
  return send(to, 'Votre code d’activation DENTAL', layout('Votre code d’activation DENTAL', body), 'client')
}

// 6) Clé de licence remise au client (après paiement OU essai gratuit)
export function licenseKey({ to, clinic, key, plan, startsAt, endsAt }) {
  const planL = plan === '1y' ? 'Abonnement 1 an' : plan === '1m' ? 'Abonnement 1 mois' : 'Essai gratuit 15 jours'
  const dl = env('DOWNLOAD_URL') || SITE() || '#'
  const body = `${hero('🔑', '#f0fdfb', 'Votre clé de licence', esc(clinic))}
    ${greet(clinic)}
    ${para('Voici votre clé de licence DENTAL. Saisissez-la dans le logiciel pour activer vos postes. Elle est unique à votre clinique — gardez-la confidentielle.')}
    ${codeBox('Clé de licence', key)}
    ${kv([['Formule', planL], ['Valable du', fdate(startsAt)], ['Jusqu’au', fdate(endsAt)]])}
    ${steps()}
    ${btn('Télécharger le logiciel', dl)}
    <p style="margin:18px 0 0;color:${B.muted};font-size:12.5px;text-align:center">Besoin d’aide ? <a href="mailto:${SUPPORT()}">${SUPPORT()}</a></p>`
  return send(to, `Votre clé de licence DENTAL — ${planL}`, layout(`Votre clé DENTAL : ${key}`, body), 'client')
}

// 7) Code OTP de connexion (licence → code email, avant tout accès)
export function otpCode({ to, clinic, code, minutes = 10 }) {
  const body = `${hero('🔐', '#eef2ff', 'Votre code de connexion', esc(clinic))}
    ${greet(clinic)}
    ${para(`Voici votre code pour vous connecter à <strong>Dental</strong>. Saisissez-le dans l'application. Il expire dans <strong>${minutes} minutes</strong>.`)}
    ${codeBox('Code de connexion', code)}
    ${alertBox("Si vous n'êtes pas à l'origine de cette connexion, ignorez cet e-mail — personne ne peut entrer sans ce code.", 'info')}`
  return send(to, `Votre code de connexion Dental : ${code}`, layout(`Code de connexion : ${code}`, body), 'client')
}

// Bienvenue après création du compte abonné (explique les 3 étapes).
export function accountWelcome({ to, clinic }) {
  const app = env('PUBLIC_APP_URL') || SITE() || '#'
  const body = `${hero('👋', '#eff6ff', 'Bienvenue sur Dental Assist', esc(clinic))}
    ${greet(clinic)}
    ${para('Votre compte est créé. Voici les 3 étapes pour ouvrir votre clinique :')}
    ${kv([['1. Activer une licence', 'Essai gratuit 15 jours ou abonnement'], ['2. Créer le super-admin', 'Le compte propriétaire du logiciel'], ['3. Accéder à la clinique', 'Connexion avec votre clé de licence']])}
    ${btn('Ouvrir mon espace abonnement', app + '#abonnement')}
    <p style="margin:18px 0 0;color:${B.muted};font-size:12.5px;text-align:center">Besoin d'aide ? <a href="mailto:${SUPPORT()}">${SUPPORT()}</a></p>`
  return send(to, 'Bienvenue sur Dental Assist — vos 3 étapes', layout('Votre compte Dental Assist est prêt.', body), 'client')
}

// Code de réinitialisation du mot de passe (compte abonné, en libre-service).
export function passwordReset({ to, clinic, code, minutes = 15 }) {
  const body = `${hero('🔑', '#fff7ed', 'Réinitialisation du mot de passe', esc(clinic))}
    ${greet(clinic)}
    ${para(`Vous avez demandé à réinitialiser le mot de passe de votre espace abonnement. Saisissez ce code pour choisir un nouveau mot de passe. Il expire dans <strong>${minutes} minutes</strong>.`)}
    ${codeBox('Code de réinitialisation', code)}
    ${alertBox("Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail : votre mot de passe reste inchangé.", 'info')}`
  return send(to, `Code de réinitialisation Dental : ${code}`, layout(`Code de réinitialisation : ${code}`, body), 'client')
}

// Envoi « brut » (relais depuis l'app clinique : codes de connexion, etc.) — garde le HTML de l'app.
export async function sendRaw({ to, subject, html, text }) {
  return send(to, subject, html || esc(text || '').replace(/\n/g, '<br>'), 'client')
}

// Diagnostic d'envoi (admin) : dit, en production, POURQUOI un e-mail n'arrive pas.
// Ne révèle aucun secret ; si { to } est fourni, fait un vrai essai SMTP direct
// (pour remonter l'erreur exacte, que send() masquerait par son repli) puis un
// envoi par le chemin de production (pour montrer le canal réellement utilisé).
export async function diagnose({ to } = {}) {
  const ps = platformSmtp()
  const pass = process.env.SMTP_PASS || ''
  const info = {
    smtp_configured: !!ps,
    smtp_host: process.env.SMTP_HOST || null,
    smtp_port: Number(process.env.SMTP_PORT) || (ps ? 465 : null),
    smtp_from: ps ? ps.from : null,
    pass_present: !!pass,
    pass_has_spaces: /\s/.test(pass),           // espaces dans la variable brute (retirés automatiquement pour Gmail)
    pass_length: pass.length,                    // longueur brute (telle que saisie sur Render)
    pass_effective_length: ps ? ps.pass.length : null, // longueur réellement envoyée (16 attendu pour Gmail)
    resend_configured: !!env('RESEND_API_KEY'),
    resend_fallback_enabled: /^(1|true|oui|yes|on)$/i.test(env('MAIL_FALLBACK_RESEND') || ''), // repli désactivé par défaut (Gmail uniquement)
    mail_from: process.env.MAIL_FROM || process.env.SMTP_FROM || null,
    resend_test_sender: (process.env.MAIL_FROM || '').includes('resend.dev'), // mode test : ne livre qu'au propriétaire Resend
  }
  if (!to) return { ...info, note: 'Ajoutez { to } pour effectuer un envoi de test réel.' }
  // 1) Essai SMTP direct : révèle l'erreur exacte (identifiants refusés, injoignable…).
  if (ps) {
    try { await smtpSend({ ...ps, fromName: 'Dental Assist', to, subject: 'Diagnostic SMTP — Dental', text: 'Essai SMTP direct.', html: '<p>Essai SMTP direct.</p>' }); info.smtp_test = { ok: true } }
    catch (e) { info.smtp_test = { ok: false, error: e.message } }
  } else info.smtp_test = { skipped: 'SMTP non configuré' }
  // 2) Chemin de production : montre le canal réellement emprunté (smtp / resend / skipped).
  try { info.prod = await sendRaw({ to, subject: 'Diagnostic e-mail — Dental', html: '<p>Diagnostic du canal d\'envoi (chemin de production).</p>' }) }
  catch (e) { info.prod = { ok: false, error: e.message } }
  return info
}

export const mail = { welcomeTrial, paymentConfirmed, expiringSoon, blocked, teamAlert, sendRaw, codeReminder, licenseKey, otpCode, accountWelcome, passwordReset, diagnose }
