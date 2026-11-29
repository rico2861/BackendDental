// ═══════════════════════════════════════════════════════════════════════════
//  NOWPayments — paiement par crypto-monnaie (intégration serveur).
//  Flux : createInvoice → le client paie sur la page NOWPayments → NOWPayments
//  notifie notre webhook IPN (signé HMAC-SHA512) → on confirme l'abonnement.
//
//  Config (environnement, JAMAIS commitée) :
//    NOWPAYMENTS_API_KEY=…            ← clé API NOWPayments
//    NOWPAYMENTS_IPN_SECRET=…         ← secret de signature IPN
//    NOWPAYMENTS_MODE=live|sandbox    (sandbox = api-sandbox.nowpayments.io)
//    NP_PRICE_CURRENCY=usd            (devise de tarification crypto, défaut usd)
//    NP_PRICE_1M, NP_PRICE_1Y         ← prix dans NP_PRICE_CURRENCY (crypto)
//    NOWPAYMENTS_RETURN_URL, NOWPAYMENTS_IPN_URL  (facultatif : surcharge des URLs)
//
//  Les montants restent calculés par le SERVEUR (plan → prix) : le client
//  n'envoie jamais de montant. `fetchImpl` est injectable pour les tests.
// ═══════════════════════════════════════════════════════════════════════════
import crypto from 'crypto'

const TIMEOUT = 10000

// Tri récursif des clés (l'IPN NOWPayments est signé sur le JSON trié par clé).
function sortedStringify(obj) {
  if (Array.isArray(obj)) return '[' + obj.map(sortedStringify).join(',') + ']'
  if (obj && typeof obj === 'object') return '{' + Object.keys(obj).sort().map(k => JSON.stringify(k) + ':' + sortedStringify(obj[k])).join(',') + '}'
  return JSON.stringify(obj === undefined ? null : obj)
}

export function makeNowpayments(opts = {}) {
  const cfg = {
    mode: opts.mode || process.env.NOWPAYMENTS_MODE || 'live',
    apiKey: opts.apiKey || process.env.NOWPAYMENTS_API_KEY || '',
    ipnSecret: opts.ipnSecret || process.env.NOWPAYMENTS_IPN_SECRET || ''
  }
  const base = cfg.mode === 'sandbox' ? 'https://api-sandbox.nowpayments.io/v1' : 'https://api.nowpayments.io/v1'
  const doFetch = opts.fetchImpl || globalThis.fetch
  const configured = () => !!cfg.apiKey

  async function f(path, options = {}) {
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), TIMEOUT)
    try { return await doFetch(base + path, { ...options, headers: { 'x-api-key': cfg.apiKey, 'Content-Type': 'application/json', ...(options.headers || {}) }, signal: ctrl.signal }) }
    catch (e) { if (e.name === 'AbortError') throw new Error('NOWPayments ne répond pas (timeout)'); throw e }
    finally { clearTimeout(t) }
  }

  // Crée une facture (page de paiement hébergée). orderId = id interne du paiement.
  async function createInvoice({ amount, currency, orderId, description, ipnUrl, successUrl, cancelUrl }) {
    if (!configured()) throw Object.assign(new Error('NOWPayments non configuré (NOWPAYMENTS_API_KEY)'), { code: 'NOWPAYMENTS_OFF' })
    const body = { price_amount: Number(amount), price_currency: String(currency || 'usd').toLowerCase(), order_id: String(orderId), order_description: description || 'Abonnement Dental Assist' }
    if (ipnUrl) body.ipn_callback_url = ipnUrl
    if (successUrl) body.success_url = successUrl
    if (cancelUrl) body.cancel_url = cancelUrl
    const res = await f('/invoice', { method: 'POST', body: JSON.stringify(body) })
    const txt = await res.text(); let j = null; try { j = JSON.parse(txt) } catch {}
    if (!res.ok) throw new Error(`NOWPayments facture ${res.status}: ${(j && (j.message || j.error)) || txt.slice(0, 160)}`)
    return { invoiceId: String(j.id), invoiceUrl: j.invoice_url, raw: j }
  }

  // État d'un paiement (après qu'un paiement a été créé pour la facture).
  async function getPaymentStatus(paymentId) {
    if (!configured()) throw Object.assign(new Error('NOWPayments non configuré'), { code: 'NOWPAYMENTS_OFF' })
    const res = await f('/payment/' + encodeURIComponent(paymentId))
    const txt = await res.text(); let j = null; try { j = JSON.parse(txt) } catch {}
    if (!res.ok) throw new Error(`NOWPayments statut ${res.status}: ${(j && (j.message || j.error)) || txt.slice(0, 160)}`)
    return j
  }

  // Vérifie la signature HMAC-SHA512 d'un IPN (en-tête x-nowpayments-sig).
  function verifyIpn(payloadObj, signature) {
    if (!cfg.ipnSecret) throw Object.assign(new Error('NOWPAYMENTS_IPN_SECRET manquant'), { code: 'NOWPAYMENTS_OFF' })
    const expected = crypto.createHmac('sha512', cfg.ipnSecret).update(sortedStringify(payloadObj)).digest('hex')
    const a = Buffer.from(expected), b = Buffer.from(String(signature || ''))
    return a.length === b.length && crypto.timingSafeEqual(a, b)
  }

  return { configured, createInvoice, getPaymentStatus, verifyIpn, _sortedStringify: sortedStringify }
}
