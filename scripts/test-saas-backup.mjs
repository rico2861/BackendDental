// Test e2e RÉEL : sauvegarde de la plateforme (schéma saas) vers une BASE EXTERNE,
// puis restauration par e-mail d'administrateur. Deux vraies bases Postgres distinctes.
process.env.SAAS_DB_URL = process.env.SAAS_DB_URL || 'postgresql://dental@localhost:55434/saastest'
process.env.BACKUP_DB_URL = process.env.BACKUP_DB_URL || 'postgresql://dental@localhost:55434/bkptest'
process.env.OWNER_EMAIL = 'owner@test.ht'
process.env.OWNER_PASSWORD = 'Zx9qwPlm42Kd#'
process.env.NODE_ENV = 'test'

import pg from 'pg'
import { ensureSchema, q } from '../src/db.js'
import * as core from '../src/core.js'
import { ensureAdmin } from '../src/auth.js'
import { runSaasBackup, listSaasBackups, restoreFromMirror } from '../src/saas-backup.js'

let pass = 0, fail = 0
const ok = (n, c, info = '') => { c ? (pass++, console.log('  ✓', n)) : (fail++, console.log('  ✗ ÉCHEC:', n, info)) }
const ext = new pg.Pool({ connectionString: process.env.BACKUP_DB_URL, max: 2 })

// Remise à zéro propre des deux bases.
await ensureSchema()
for (const t of ['events', 'payments', 'license_keys', 'subscriptions', 'hosts', 'backups', 'bank_accounts', 'clinics', 'admins'])
  await q(`delete from saas.${t}`).catch(() => {})
await ext.query('drop schema if exists saas_mirror cascade').catch(() => {})

console.log('\n1) Données de départ')
await q("insert into saas.admins(email,password_hash,role) values ('owner@test.ht','x','owner') on conflict (email) do nothing")
const admin = (await q("select email from saas.admins limit 1")).rows[0]
ok('administrateur présent', admin && admin.email === 'owner@test.ht', JSON.stringify(admin))
const clinic = await core.createClinic({ name: 'Cab Sauvegarde', email: 'cab@test.ht', seats: 2 })
ok('clinique créée', !!clinic.id)

console.log('\n2) Sauvegarde complète vers la base externe')
const r1 = await runSaasBackup({ mode: 'full', by: 'owner@test.ht' })
ok('sauvegarde complète exécutée', r1.ok && r1.rows > 0, JSON.stringify(r1))
const mAdmins = (await ext.query("select count(*)::int n from saas_mirror.backup_rows where tbl='admins'")).rows[0].n
const mClinics = (await ext.query("select count(*)::int n from saas_mirror.backup_rows where tbl='clinics'")).rows[0].n
ok('miroir contient les administrateurs', mAdmins >= 1, 'n=' + mAdmins)
ok('miroir contient les cliniques', mClinics >= 1, 'n=' + mClinics)

console.log('\n3) Visibilité console')
const list = await listSaasBackups()
ok('liste des sauvegardes (console)', list.configured && list.runs.length >= 1, JSON.stringify(list.runs?.[0]))

console.log('\n4) Perte de données puis restauration par e-mail')
await q('delete from saas.clinics')   // cascade events/payments
await q('delete from saas.admins')
ok('données supprimées (simulation perte)', (await q('select count(*)::int n from saas.admins')).rows[0].n === 0)
const rr = await restoreFromMirror({ email: 'owner@test.ht', by: 'self' })
ok('restauration exécutée', rr.ok && rr.restored > 0, JSON.stringify(rr))
const back = (await q("select email from saas.admins where lower(email)='owner@test.ht'")).rows[0]
ok('administrateur restauré', !!back, JSON.stringify(back))
const cback = (await q('select name from saas.clinics')).rows
ok('clinique restaurée', cback.some(c => c.name === 'Cab Sauvegarde'), JSON.stringify(cback))

console.log('\n5) E-mail inconnu → refus')
let err = null
try { await restoreFromMirror({ email: 'inconnu@nowhere.ht' }) } catch (e) { err = e }
ok('e-mail absent du miroir → erreur 404', err && err.status === 404, err ? err.message : 'aucune erreur')

console.log(`\n${pass} réussis, ${fail} échoués`)
await ext.end().catch(() => {})
process.exit(fail ? 1 : 0)
