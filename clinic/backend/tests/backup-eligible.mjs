// La copie en ligne (base externe) est réservée aux ABONNEMENTS PAYANTS ACTIFS.
// Essai gratuit / plan gratuit → non éligible (données locales uniquement).
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dlbk-'))
process.env.DB_DIR = path.join(tmp, 'db')
process.env.NODE_ENV = 'test'
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
process.env.LICENSE_PUBLIC_KEY = publicKey.export({ type: 'spki', format: 'pem' })
const priv = privateKey.export({ type: 'pkcs8', format: 'pem' })

const { issueLicense } = await import('../../../shared/license.js')
const { installKey } = await import('../src/lib/license.js')
const { backupEligible } = await import('../src/lib/cloud.js')

let pass = 0, fail = 0
const ok = (n, c, info = '') => { c ? (pass++, console.log('  ✓', n)) : (fail++, console.log('  ✗ ÉCHEC:', n, info)) }
const setPlan = plan => installKey(issueLicense(priv, { clinic_id: 'c1', clinic: 'Test', plan, machine_id: null }).token)

setPlan('1y'); let r = backupEligible(); ok('abonnement annuel payant → éligible', r.ok === true, JSON.stringify(r))
setPlan('1m'); r = backupEligible(); ok('abonnement mensuel payant → éligible', r.ok === true, JSON.stringify(r))
setPlan('trial'); r = backupEligible(); ok('essai gratuit → NON éligible', r.ok === false, JSON.stringify(r))
setPlan('free'); r = backupEligible(); ok('plan gratuit → NON éligible (données locales)', r.ok === false, JSON.stringify(r))

console.log(`\n${pass} réussis, ${fail} échoués`)
fs.rmSync(tmp, { recursive: true, force: true })
process.exit(fail ? 1 : 0)
