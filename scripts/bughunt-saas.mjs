// CHASSE AUX BUGS — argent & licences (SaaS). Tente des actions malveillantes et
// vérifie qu'elles sont BLOQUÉES. Aucune ne doit réussir.
// NB : une clinique neuve a déjà un abonnement d'ESSAI actif (par conception) ; on
// vérifie donc l'absence de licence PAYANTE (1m/1y) tant que le paiement n'est pas confirmé.
process.env.SAAS_DB_DIR = 'memory://bughunt'
process.env.NODE_ENV = 'test'
process.env.NOWPAYMENTS_API_KEY = 'k'
process.env.NOWPAYMENTS_IPN_SECRET = 'ipn-secret'
process.env.PRICE_1M = '19000'
process.env.PRICE_1Y = '200000'
process.env.USD_HTG_RATE = '135'

import crypto from 'crypto'
import { ensureSchema, q } from '../src/db.js'
import * as core from '../src/core.js'
import { makeNowpayments } from '../src/nowpayments.js'

let pass = 0, fail = 0
const ok = (n, c, i = '') => { c ? (pass++, console.log('  ✓', n)) : (fail++, console.log('  ✗ BUG:', n, i)) }
const threw = async (fn, code) => { try { await fn(); return false } catch (e) { return code ? e.code === code || e.status === code : true } }
const paidLic = async id => (await q("select 1 from saas.license_keys where clinic_id=$1 and status='active' and plan in ('1m','1y')", [id])).rows.length
const paidSub = async id => (await q("select 1 from saas.subscriptions where clinic_id=$1 and status='active' and plan in ('1m','1y')", [id])).rows.length
const anyLic = async id => (await q("select 1 from saas.license_keys where clinic_id=$1 and status='active'", [id])).rows.length

const np = makeNowpayments({ apiKey: 'k', ipnSecret: 'ipn-secret', mode: 'sandbox', fetchImpl: async (u) => u.endsWith('/invoice') ? { ok: true, status: 200, text: async () => JSON.stringify({ id: 'INV', invoice_url: 'https://x/pay' }) } : { ok: true, status: 200, text: async () => '{}' } })
core._setNowpayments(np)
const sign = o => crypto.createHmac('sha512', 'ipn-secret').update(np._sortedStringify(o)).digest('hex')

await ensureSchema()
const A = await core.createClinic({ name: 'Clinique A', email: 'a@x.ht', seats: 1 })
const B = await core.createClinic({ name: 'Clinique B', email: 'b@x.ht', seats: 1 })

console.log('\n1) Le client ne peut pas imposer le montant (prix calculé serveur)')
const ch = await core.choosePlan(A.id, '1y')
ok('montant = prix serveur (200000)', ch.amount === 200000 && ch.needs_payment === true, JSON.stringify(ch))
ok('formule invalide refusée', await threw(() => core.choosePlan(A.id, 'gratuit_pirate'), 400))

console.log('\n2) Aucune licence PAYANTE avant confirmation')
const vir = await core.requestVirement(A.id, '1y')
ok('paiement en attente → aucun abonnement payant', (await paidSub(A.id)) === 0)
ok('paiement en attente → aucune licence payante', (await paidLic(A.id)) === 0)

console.log('\n3) IPN crypto forgé (mauvaise signature) → rejeté, pas de licence payante')
const npInit = await core.initiateNowpayments({ clinic_id: A.id, plan: '1y' })
ok('signature IPN invalide rejetée (BAD_SIG)', await threw(() => core.handleNowpaymentsIpn({ order_id: npInit.payment_id, payment_status: 'finished', price_amount: 1481.48, payment_id: 'X1' }, 'fausse-sig'), 'BAD_SIG'))
ok('aucune licence payante après IPN forgé', (await paidLic(A.id)) === 0)

console.log('\n4) IPN crypto montant insuffisant → non confirmé')
const low = { order_id: npInit.payment_id, payment_status: 'finished', price_amount: 1, price_currency: 'usd', payment_id: 'LOW' }
const rlow = await core.handleNowpaymentsIpn(low, sign(low))
ok('montant insuffisant → pas confirmé', rlow.status !== 'confirmed' && (await paidLic(A.id)) === 0, JSON.stringify(rlow))

console.log('\n5) Confirmation valide → 1 licence payante ; double confirmation → pas de doublon')
await core.confirmPayment(vir.payment_id, 'admin@dl.ht')
const l1 = await paidLic(A.id)
await core.confirmPayment(vir.payment_id, 'admin@dl.ht')
const l2 = await paidLic(A.id)
ok('1 licence payante après confirmation', l1 === 1, 'lic=' + l1)
ok('double confirmation → toujours 1 licence', l2 === 1, 'lic=' + l2)

console.log('\n6) La licence de A est liée à A, jamais à B')
const keyA = (await q("select clinic_id from saas.license_keys where clinic_id=$1 and status='active' and plan in ('1m','1y') limit 1", [A.id])).rows[0]
ok('clé payante de A porte clinic_id = A', keyA && keyA.clinic_id === A.id)
ok('B n’a aucune licence payante', (await paidLic(B.id)) === 0)

console.log('\n7) Essai gratuit : pas deux fois')
ok('2e essai refusé (409)', await threw(() => core.claimTrial(B.id), 409))

console.log('\n8) Plan « gratuit » admin : motif OBLIGATOIRE')
ok('grantFree sans motif refusé', await threw(() => core.grantFree(B.id, { months: 12 }, 'admin@dl.ht'), 400))
ok('grantFree motif trop court refusé', await threw(() => core.grantFree(B.id, { months: 12, reason: 'x' }, 'admin@dl.ht'), 400))
await core.grantFree(B.id, { months: 12, reason: 'Partenaire ONG — accord direction' }, 'admin@dl.ht')
ok('grantFree avec motif valide → licence active', (await anyLic(B.id)) >= 1)

console.log('\n9) Confirmer un paiement inexistant → erreur')
ok('paiement inexistant → rejeté', await threw(() => core.confirmPayment('00000000-0000-0000-0000-000000000000', 'admin@dl.ht')))

console.log('\n10) Rejouer un IPN crypto déjà confirmé → pas de 2e licence')
const okpay = { order_id: npInit.payment_id, payment_status: 'finished', price_amount: 1481.48, price_currency: 'usd', payment_id: 'OKX' }
await core.handleNowpaymentsIpn(okpay, sign(okpay))
const before = await paidLic(A.id)
await core.handleNowpaymentsIpn(okpay, sign(okpay))
ok('IPN rejoué → pas de licence supplémentaire', (await paidLic(A.id)) === before, 'avant=' + before)

console.log(`\n${pass} réussis, ${fail} bug(s)`)
process.exit(fail ? 1 : 0)
