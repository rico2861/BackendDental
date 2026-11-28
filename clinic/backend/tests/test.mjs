const B = 'http://localhost:3999/api'
// Client HTTP de test. Il transporte le cookie de session et, sur CHAQUE requête,
// l'en-tête de ré-authentification (x-confirm-password = mot de passe courant) et
// un motif (x-motif) : c'est ce qu'exige l'app en production pour les actions
// sensibles (taux, utilisateurs, statut…) et les modifications tracées. On ne
// contourne aucune protection — on fournit simplement les preuves attendues.
const MOTIF = 'Test automatise de non-regression'
const mk = () => { let ck = '', pw = ''
  const f = async (m, p, b) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', cookie: ck, 'x-confirm-password': pw, 'x-motif': MOTIF }, body: b ? JSON.stringify(b) : undefined })
    const sc = r.headers.get('set-cookie'); if (sc) ck = sc.split(';')[0]; return { s: r.status, j: await r.json().catch(() => ({})) } }
  f.setPw = v => { pw = v }; return f }
let ok = 0, ko = 0; const T = (n, c, x) => { c ? ok++ : ko++; console.log(c ? 'PASS' : 'FAIL', n, c ? '' : JSON.stringify(x)) }
const o = mk(), PW = 'NouveauMdp#2026a'
let r = await o('POST', '/login', { email: 'owner@test.com', password: 'Temp#Passw0rd2026' }); T('login', r.s === 200, r)
r = await o('GET', '/patients'); T('accès bloqué tant que mot de passe non changé', r.s === 403 && r.j.code === 'PASSWORD_CHANGE_REQUIRED', r)
r = await o('POST', '/change-password', { current: 'Temp#Passw0rd2026', next: PW }); T('changement mot de passe', r.s === 200, r)
o.setPw(PW)   // à partir d'ici, le mot de passe courant permet la ré-authentification
r = await o('POST', '/rates', { rate: '132' }); T('taux 132', r.s === 200, r)
const A = (await o('POST', '/cash/accounts', { name: 'Caisse HTG', currency: 'HTG', opening_balance: '10000' })).j, Bk = (await o('POST', '/cash/accounts', { name: 'Banque HTG', currency: 'HTG', kind: 'bank' })).j
const pat = (await o('POST', '/patients', { last_name: 'Jean', first_name: 'Paul', phone: '4400', address: 'Canapé-Vert', emergency_contact: 'Marie Jean', emergency_phone: '3300' })).j; T('patient créé', !!pat.file_number, pat)
const docs = (await o('GET', '/doctors')).j   // médecin responsable obligatoire sur une facture
const inv = (await o('POST', '/invoices', { kind: 'invoice', currency: 'HTG', patient_file: pat.file_number, doctor_id: docs[0].id, items: [{ description: 'Extraction', qty: '1', unit_price: '5000' }] })).j; T('facture', !!inv.number, inv)
await o('POST', '/rates', { rate: '135' })
const K = 'key-12345678'; let p1 = await o('POST', `/invoices/${inv.id}/payments`, { amount: '2000', currency: 'HTG', method: 'espèces', idempotency_key: K }), p2 = await o('POST', `/invoices/${inv.id}/payments`, { amount: '2000', currency: 'HTG', method: 'espèces', idempotency_key: K })
T('paiement unique (idempotence)', p1.s === 200 && p2.j.duplicate === true && p1.j.id === p2.j.id, [p1, p2])
r = await o('POST', `/invoices/${inv.id}/payments`, { amount: '9000', currency: 'HTG', method: 'espèces', idempotency_key: 'key-99999999' }); T('surpaiement refusé', r.s === 409, r)
const pdf = await fetch(B + `/invoices/${inv.id}/pdf`, { headers: { cookie: '' } }); T('PDF protégé sans session', pdf.status === 401, pdf.status)
let accs = (await o('GET', '/cash/accounts')).j; T('caisse = 10000 + 2000 encaissés', accs.find(a => a.id === A.id).balance === '12000.00', accs)
r = await o('POST', `/patients/${pat.id}/primary-doctor`, { doctor_id: docs[0].id }); T('médecin traitant', r.s === 200, r)
r = await o('POST', `/patients/${pat.id}/consultations`, { reason: 'Douleur', diagnosis: 'Carie', teeth: '26', cost: '1500' }); T('consultation', r.s === 200, r)
r = await o('POST', `/patients/${pat.id}/consultations`, { reason: 'x', teeth: '99' }); T('dent FDI invalide refusée', r.s === 400, r)
r = await o('POST', `/patients/${pat.id}/teeth`, { tooth_fdi: 26, state: 'carie' }); T('odontogramme', r.s === 200, r)
r = await o('POST', `/patients/${pat.id}/history`, { diabetes: true, allergies: 'pénicilline' }); T('histoire médicale', r.s === 200, r)
const rec = (await o('GET', `/patients/${pat.id}/record`)).j; T('dossier complet + timeline', rec.consultations?.length === 1 && rec.teeth?.length === 1 && rec.timeline?.length === 2 && rec.consultations[0].primary_doctor, rec)
const prod = (await o('POST', '/products', { ref: 'RES-1', name: 'Résine A2', min_stock: '10' })).j
const pur = (await o('POST', '/purchases', { currency: 'HTG', items: [{ product_id: prod.id, qty: '50', unit_price: '100', lot_number: 'L1', expiry: '2030-01-01' }] })).j
let st = (await o('GET', '/products')).j[0]; T('commande n\'augmente pas le stock', st.stock === '0.000', st)
r = await o('POST', `/purchases/${pur.id}/receive`, {}); T('réception', r.s === 200, r); r = await o('POST', `/purchases/${pur.id}/receive`, {}); T('double réception refusée', r.s === 409, r)
st = (await o('GET', '/products')).j[0]; T('stock = 50', st.stock === '50.000', st)
r = await o('POST', `/purchases/${pur.id}/pay`, {}); T('paiement achat', r.s === 200, r); r = await o('POST', `/purchases/${pur.id}/pay`, {}); T('double paiement achat refusé', r.s === 409, r)
r = await o('POST', '/consumptions', { product_id: prod.id, qty: '3', patient_file: pat.file_number }); T('consommation 3 u = 300 HTG', r.j.cost_htg === '300.00', r)
st = (await o('GET', '/products')).j[0]; T('stock restant 47', st.stock === '47.000', st)
accs = (await o('GET', '/cash/accounts')).j; T('caisse = 12000 - 5000 (achat) ; consommation sans effet', accs.find(a => a.id === A.id).balance === '7000.00', accs)
r = await o('POST', '/cash/transfer', { from: A.id, to: Bk.id, amount: '1000' }); T('transfert', r.s === 200, r)
let sm = (await o('GET', '/finance/summary')).j; T('transfert ≠ revenu ni dépense', sm.collected_htg === '2000.00' && sm.expenses_paid_htg === '5000.00' && sm.materials_cost_htg === '300.00', sm)
r = await o('POST', '/cash/close', { account_id: A.id, day: new Date().toISOString().slice(0, 10), physical: '5900' }); T('clôture avec écart -100', r.j.diff === '-100.00', r)
r = await o('POST', '/cash/close', { account_id: A.id, day: new Date().toISOString().slice(0, 10), physical: '6900' }); T('clôture non rejouable', r.s === 409, r)
const rt = (await o('GET', '/rates')).j; T('historique des taux conservé (2 entrées)', rt.length === 2, rt)
const u = (await o('POST', '/users', { first_name: 'Sec', last_name: 'Retaire', email: 'sec@test.com', role: 'SECRETARY', base_salary: '20000' })).j, s = mk()
await s('POST', '/login', { email: 'sec@test.com', password: u.temporary_password }); await s('POST', '/change-password', { current: u.temporary_password, next: 'ProtegeFort#2026x' }); s.setPw('ProtegeFort#2026x')
T('secrétaire : pas de salaires', (await s('GET', '/employees')).s === 403); T('secrétaire : pas de dossier médical', (await s('GET', `/patients/${pat.id}/record`)).s === 403); T('secrétaire : pas de finances', (await s('GET', '/finance/summary')).s === 403)
T('secrétaire : peut créer un patient', (await s('POST', '/patients', { last_name: 'A', first_name: 'B', phone: '4401', address: 'Delmas', emergency_contact: 'Contact', emergency_phone: '3301' })).s === 200)
await o('POST', `/users/${u.id}/status`, { status: 'blocked' }); T('compte bloqué : session révoquée', (await s('GET', '/me')).s === 401)
r = await o('POST', '/payroll/generate', { period: '2026-11' }); T('paie: génération', r.s === 200, r)
console.log(`\n${ok} réussis, ${ko} échoués`)
