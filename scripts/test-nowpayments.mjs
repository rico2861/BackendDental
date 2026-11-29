// Test NOWPayments (crypto) : montant serveur, IPN signé (HMAC-SHA512 réel),
// confirmation → licence, idempotence, anti-doublon, montant insuffisant, signature invalide.
// Aucun réseau : createInvoice via fetch simulé ; verifyIpn utilise la VRAIE crypto.
process.env.SAAS_DB_DIR = 'memory://np'
process.env.NODE_ENV = 'test'
process.env.NOWPAYMENTS_API_KEY = 'test-key'
process.env.NOWPAYMENTS_IPN_SECRET = 'ipn-secret-123'
// Prix crypto DÉRIVÉS des tarifs HTG au taux USD : 2700/135=20 et 27000/135=200.
process.env.PRICE_1M = '2700'
process.env.PRICE_1Y = '27000'
process.env.USD_HTG_RATE = '135'

import crypto from 'crypto'
import { ensureSchema, q } from '../src/db.js'
import * as core from '../src/core.js'
import { makeNowpayments } from '../src/nowpayments.js'

let pass = 0, fail = 0
const ok = (n, c, info = '') => { c ? (pass++, console.log('  ✓', n)) : (fail++, console.log('  ✗ ÉCHEC:', n, info)) }

// NOWPayments réel (verifyIpn = vraie crypto) + createInvoice/getStatus simulés.
const fakeFetch = async (url, opt) => {
  if (url.endsWith('/invoice')) return { ok: true, status: 200, text: async () => JSON.stringify({ id: 'INV1', invoice_url: 'https://nowpayments.io/payment/?iid=INV1' }) }
  if (url.includes('/payment/')) return { ok: true, status: 200, text: async () => JSON.stringify({ payment_status: 'finished' }) }
  return { ok: false, status: 500, text: async () => 'x' }
}
const np = makeNowpayments({ apiKey: 'test-key', ipnSecret: 'ipn-secret-123', mode: 'sandbox', fetchImpl: fakeFetch })
core._setNowpayments(np)
const sign = obj => crypto.createHmac('sha512', 'ipn-secret-123').update(np._sortedStringify(obj)).digest('hex')

console.log('\n1) Configuration')
ok('nowpaymentsReady() = true', core.nowpaymentsReady() === true)
ok('npPrices() dérive du taux (27000/135=200)', core.npPrices()['1y'] === 200 && core.npPrices().currency === 'usd')

console.log('\n2) Initiation (montant calculé serveur)')
await ensureSchema()
const clinic = await core.createClinic({ name: 'Cab Crypto', email: 'cr@x.ht', seats: 1 })
const init = await core.initiateNowpayments({ clinic_id: clinic.id, plan: '1y' })
ok('URL de facture renvoyée', /invoice|nowpayments/.test(init.invoice_url))
ok('montant crypto = 1 an converti (200 usd)', init.amount === 200 && init.currency === 'usd')
const prow = () => q('select * from saas.payments where id=$1', [init.payment_id]).then(r => r.rows[0])
ok('paiement enregistré en pending (méthode nowpayments)', (await prow()).status === 'pending' && (await prow()).method === 'nowpayments')

console.log('\n3) IPN à signature invalide → refusé, aucun abonnement')
let threw = null
try { await core.handleNowpaymentsIpn({ order_id: init.payment_id, payment_status: 'finished', price_amount: 200, payment_id: 'NP-X' }, 'mauvaise-signature') } catch (e) { threw = e }
ok('signature invalide rejetée (BAD_SIG)', threw && threw.code === 'BAD_SIG')
ok('reste pending après signature invalide', (await prow()).status === 'pending')

console.log('\n4) IPN montant insuffisant → non confirmé')
const low = { order_id: init.payment_id, payment_status: 'finished', price_amount: 100, price_currency: 'usd', payment_id: 'NP-LOW' }
const rlow = await core.handleNowpaymentsIpn(low, sign(low))
ok('montant insuffisant → pending', rlow.status === 'pending', JSON.stringify(rlow))

console.log('\n5) IPN valide (finished, montant OK) → confirmé + licence')
const good = { order_id: init.payment_id, payment_status: 'finished', price_amount: 200, price_currency: 'usd', payment_id: 'NP-OK-1', actually_paid: 200 }
const rgood = await core.handleNowpaymentsIpn(good, sign(good))
ok('IPN valide → confirmed', rgood.status === 'confirmed', JSON.stringify(rgood))
const d = await core.getClinic(clinic.id)
ok('clinique active', d.clinic.status === 'active')
ok('abonnement 1 an ouvert', d.subscription && d.subscription.plan === '1y')
const lic = (await q('select * from saas.license_keys where clinic_id=$1 and status=$2', [clinic.id, 'active'])).rows
ok('clé de licence active émise', lic.length === 1)

console.log('\n6) Idempotence : même IPN rejoué → pas de double abonnement')
const again = await core.handleNowpaymentsIpn(good, sign(good))
ok('IPN rejoué → already confirmed', again.status === 'confirmed' && again.already === true, JSON.stringify(again))
const lic2 = (await q('select count(*)::int n from saas.license_keys where clinic_id=$1', [clinic.id])).rows[0].n
ok('toujours une seule licence', lic2 === 1, 'n=' + lic2)

console.log('\n7) Anti-doublon : un payment_id déjà utilisé sur un autre paiement → DUP_TX')
const init2 = await core.initiateNowpayments({ clinic_id: clinic.id, plan: '1m' })
const dup = { order_id: init2.payment_id, payment_status: 'finished', price_amount: 20, price_currency: 'usd', payment_id: 'NP-OK-1' }
let dupErr = null
try { await core.handleNowpaymentsIpn(dup, sign(dup)) } catch (e) { dupErr = e }
ok('transaction crypto déjà utilisée → DUP_TX', dupErr && dupErr.code === 'DUP_TX', dupErr ? dupErr.code : 'aucune erreur')

console.log('\n8) Crypto non configuré (prix absents) → initiation propre')
await core.setPrices({ usd_rate: 0 })   // taux 0 → crypto désactivé
ok('nowpaymentsReady() = false si taux 0', core.nowpaymentsReady() === false)
let offErr = null
try { await core.initiateNowpayments({ clinic_id: clinic.id, plan: '1y' }) } catch (e) { offErr = e }
ok('initiation refusée proprement (NOWPAYMENTS_OFF)', offErr && offErr.code === 'NOWPAYMENTS_OFF')

console.log(`\n${pass} réussis, ${fail} échoués`)
process.exit(fail ? 1 : 0)
