// CHASSE AUX BUGS — isolation inter-cliniques (ÉCRITURE), rôles, session révoquée.
// Tente des actions malveillantes et vérifie qu'elles sont BLOQUÉES.
import crypto from 'crypto'
const PORT = 3988, SECRET = 'Z'.repeat(48)
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
Object.assign(process.env, {
  NODE_ENV: 'test', PORT: String(PORT), HOST: '127.0.0.1', JWT_SECRET: SECRET,
  DB_DIR: 'memory://bughunt', LICENSE_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }),
  DL_SKIP_PORT_CHECK: '1', KEEP_SESSIONS: 'true', PROVISION_SECRET: 'prov-123456', CLINIC_TZ: 'America/Port-au-Prince'
})
const b64u = b => Buffer.from(b).toString('base64url')
const makeLicense = cid => { const now = new Date(), exp = new Date(now.getTime() + 365 * 86400000)
  const body = b64u(JSON.stringify({ v: 1, lid: crypto.randomUUID(), cid, clinic: 'X', plan: '1y', seats: 999, mid: null, iss: now.toISOString(), exp: exp.toISOString(), grace: 7 }))
  return 'DL1.' + body + '.' + b64u(crypto.sign(null, Buffer.from(body), privateKey)) }

await import('../src/server.js')
const { q } = await import('../src/db/pool.js')
import jwt from 'jsonwebtoken'
const base = `http://127.0.0.1:${PORT}`
for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/health')).ok) break } catch {} await new Promise(r => setTimeout(r, 100)) }
{ const r = await fetch(base + '/api/license/key', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: makeLicense(crypto.randomUUID()) }) }); if (!r.ok) throw new Error('licence ' + r.status) }

let pass = 0, fail = 0
const ok = (n, c, i = '') => { c ? (pass++, console.log('  ✓', n)) : (fail++, console.log('  ✗ BUG:', n, i)) }
const api = (cookie, path, opt = {}) => fetch(base + path, { ...opt, headers: { 'content-type': 'application/json', cookie, ...(opt.headers || {}) } })

async function user (clinic, role, name) {
  const { rows: [u] } = await q(`insert into users(clinic_id,email,password_hash,first_name,last_name,role,status,must_change_password,token_version)
    values($1,$2,'x','P',$3,$4,'active',false,0) returning id`, [clinic, `${role}-${name}@t.local`, name, role])
  const { rows: [s] } = await q("insert into user_sessions(user_id,ip,user_agent) values($1,'127.0.0.1','t') returning id", [u.id])
  return { id: u.id, sid: s.id, cookie: 'dl=' + jwt.sign({ id: u.id, sid: s.id, tv: 0 }, SECRET) }
}
const mkClinic = async name => (await q('insert into clinics(name,require_2fa) values($1,false) returning id', [name])).rows[0].id
const mkPatient = async (clinic, by) => (await q(`insert into patients(clinic_id,last_name,first_name,phone,address,emergency_contact,created_by) values($1,'N','P','0001','A','EC',$2) returning id`, [clinic, by])).rows[0].id

const cA = await mkClinic('A'), cB = await mkClinic('B')
const ownerA = await user(cA, 'OWNER', 'a'), ownerB = await user(cB, 'OWNER', 'b')
const secA = await user(cA, 'SECRETARY', 'sa')
const pB = await mkPatient(cB, ownerB.id)

console.log('\n1) Écriture inter-cliniques (A modifie un patient de B) → refusé')
let r = await api(ownerA.cookie, `/api/patients/${pB}/hygiene`, { method: 'POST', body: JSON.stringify({ brushing: 'x' }) })
ok('A → écrire sur patient de B : refusé (404)', r.status === 404, 'status=' + r.status)

console.log('\n2) Lecture dossier médical inter-cliniques → refusé')
r = await api(ownerA.cookie, `/api/patients/${pB}/summary`)
ok('A → dossier médical de B : refusé (404)', r.status === 404, 'status=' + r.status)

console.log('\n3) Rôle : une secrétaire ne peut pas gérer les utilisateurs ni voir le journal')
r = await api(secA.cookie, '/api/users')
ok('secrétaire → GET /api/users : refusé (403)', r.status === 403, 'status=' + r.status)
r = await api(secA.cookie, '/api/users', { method: 'POST', body: JSON.stringify({ role: 'DENTIST', email: 'x@t.ht', first_name: 'X', last_name: 'Y' }) })
ok('secrétaire → créer un utilisateur : refusé (403)', r.status === 403, 'status=' + r.status)
r = await api(secA.cookie, '/api/audit')
ok('secrétaire → journal d’audit : refusé (403)', r.status === 403, 'status=' + r.status)

console.log('\n4) Session révoquée → ne peut plus agir')
await q('update user_sessions set revoked_at=now() where id=$1', [ownerA.sid])
r = await api(ownerA.cookie, '/api/patients')
ok('session révoquée → 401', r.status === 401, 'status=' + r.status)

console.log('\n5) Falsification du clinic_id dans le corps → ignorée (patient créé dans SA clinique)')
const fresh = await user(cA, 'ADMIN', 'adm')   // ADMIN (pas OWNER : contrainte one_owner), session active
r = await api(fresh.cookie, '/api/patients', { method: 'POST', body: JSON.stringify({ first_name: 'Jean', last_name: 'Test', phone: '+50937000000', address: 'PAP', emergency_contact: 'Marc', emergency_phone: '+50938000000', clinic_id: cB }) })
const created = r.ok ? (await r.json()) : null
if (created && created.id) {
  const row = (await q('select clinic_id from patients where id=$1', [created.id])).rows[0]
  ok('clinic_id du corps ignoré → patient rattaché à A', row && row.clinic_id === cA, 'rattaché à ' + (row && row.clinic_id))
} else ok("création patient (pour test falsification)", false, "status=" + r.status + " " + JSON.stringify(created||await r.text().catch(()=>"")))

console.log('\n6) Sans cookie → tout refusé')
r = await api('', '/api/patients')
ok('non authentifié → 401', r.status === 401, 'status=' + r.status)

console.log(`\n${pass} réussis, ${fail} bug(s)`)
process.exit(fail ? 1 : 0)
