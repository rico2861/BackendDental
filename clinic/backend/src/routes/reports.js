import * as exporter from '../lib/export.js'
import ExcelJS from 'exceljs'
import PDFDocument from 'pdfkit'
const D = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '') ? s : null, TZ = "'America/Port-au-Prince'"
const L = c => `(${c} at time zone ${TZ})::date`, BT = c => `${L(c)} between $2::date and $3::date`
const PAID = "coalesce((select sum(applied_amount) from payments y where y.invoice_id=i.id and y.voided_at is null),0)"
const PURCH_PAID = "exists(select 1 from expenses e where e.source_type='purchase' and e.source_id=p.id::text)"
const CAT = {
  patients: { perm: 'view_all_patients', title: 'Patients inscrits', cols: 'file_number:Dossier,last_name:Nom,first_name:Prénom,sex:Sexe,age:Âge:n,phone:Téléphone,registered_at:Inscription,status:Statut',
    sql: `select file_number,last_name,first_name,sex,date_part('year',age(birth_date))::int age,phone,registered_at::text registered_at,status from patients where clinic_id=$1 and registered_at between $2::date and $3::date order by registered_at,last_name` },
  consultations: { perm: 'view_medical_records', title: 'Consultations', cols: 'date:Date,file_number:Dossier,patient:Patient,doctor:Médecin,reason:Motif,diagnosis:Diagnostic,treatment:Traitement,teeth:Dents,cost:Coût (HTG):n',
    sql: `select ${L('c.consulted_at')}::text date,p.file_number,p.last_name||' '||p.first_name patient,u.first_name||' '||u.last_name doctor,c.reason,c.diagnosis,c.treatment,array_to_string(c.teeth,' ') teeth,coalesce(c.cost,0)::text cost from consultations c join patients p on p.id=c.patient_id join users u on u.id=c.doctor_id where c.clinic_id=$1 and ${BT('c.consulted_at')} order by c.consulted_at` },
  doctors: { perm: 'view_medical_records', title: 'Activité des médecins', cols: 'doctor:Médecin,consultations:Consultations:n,interventions:Interventions:n,generated_htg:Revenus générés (HTG):n,prostheses:Prothèses posées:n',
    sql: `select u.first_name||' '||u.last_name doctor,(select count(*) from consultations c where c.doctor_id=u.id and ${BT('c.consulted_at')})::int consultations,(select count(*) from treatment_plan_items i where i.doctor_id=u.id and i.status='done' and ${BT('i.done_at')})::int interventions,(select coalesce(sum(i.price),0) from treatment_plan_items i where i.doctor_id=u.id and i.status='done' and ${BT('i.done_at')})::text generated_htg,(select count(*) from prostheses x where x.doctor_id=u.id and x.placed_at between $2::date and $3::date)::int prostheses from users u where u.clinic_id=$1 and u.status='active' and u.role in ('DENTIST','OWNER','ADMIN_MEDICAL') order by u.last_name` },
  revenues: { perm: 'view_finances', title: 'Revenus encaissés', cols: 'date:Date,invoice:Facture,patient:Patient,receipt:Reçu,method:Mode,amount:Montant:n,currency:Devise,rate:Taux HTG/USD:n,amount_htg:Montant HTG:n',
    sql: `select ${L('y.created_at')}::text date,i.number invoice,p.last_name||' '||p.first_name patient,y.receipt_number receipt,y.method,y.amount::text amount,y.currency,y.rate_htg_per_usd::text rate,y.amount_htg::text amount_htg from payments y join invoices i on i.id=y.invoice_id join patients p on p.id=i.patient_id where y.clinic_id=$1 and y.voided_at is null and ${BT('y.created_at')} order by y.created_at` },
  expenses: { perm: 'view_finances', title: 'Dépenses', cols: 'date:Date,category:Catégorie,description:Description,amount:Montant:n,currency:Devise,amount_htg:Montant HTG:n,status:Statut',
    sql: `select ${L('created_at')}::text date,category,description,amount::text amount,currency,amount_htg::text amount_htg,case status when 'paid' then 'payée' else 'engagée' end status from expenses where clinic_id=$1 and ${BT('created_at')} order by created_at` },
  salaries: { perm: 'view_salaries', title: 'Salaires', cols: 'employee:Employé,period:Période,base:Base:n,commissions:Commissions:n,bonuses:Primes:n,deductions:Déductions:n,advances:Avances:n,net:Net:n,paid:Payé:n,remaining:Reste:n,status:Statut',
    sql: `select e.first_name||' '||e.last_name employee,r.period::text period,r.base::text base,r.commissions::text commissions,r.bonuses::text bonuses,r.deductions::text deductions,r.advances::text advances,r.net::text net,r.paid::text paid,(r.net-r.paid)::text remaining,r.status from payroll_records r join employees e on e.id=r.employee_id where r.clinic_id=$1 and r.period between to_char($2::date,'YYYY-MM') and to_char($3::date,'YYYY-MM') order by r.period,e.last_name` },
  receivables: { perm: 'view_finances', noRange: 1, title: 'Créances patients (factures impayées)', cols: 'number:Facture,patient:Patient,date:Date,currency:Devise,total:Total:n,paid:Payé:n,balance:Reste:n',
    sql: `select i.number,p.last_name||' '||p.first_name patient,${L('i.created_at')}::text date,i.currency,i.total::text total,${PAID}::text paid,(i.total-${PAID})::text balance from invoices i join patients p on p.id=i.patient_id where i.clinic_id=$1 and i.kind='invoice' and i.status='issued' and i.total-${PAID}>0 order by i.created_at` },
  debts: { perm: 'view_finances', noRange: 1, title: 'Dettes et engagements', cols: 'type:Type,party:Concerné,date:Date / période,amount_htg:Montant HTG:n',
    sql: `select 'Fournisseur (achat impayé)' type,coalesce(s.name,'—') party,${L('p.created_at')}::text date,p.total_htg::text amount_htg from purchases p left join suppliers s on s.id=p.supplier_id where p.clinic_id=$1 and not ${PURCH_PAID}
      union all select 'Salaire à payer',e.first_name||' '||e.last_name,r.period::text,(r.net-r.paid)::text from payroll_records r join employees e on e.id=r.employee_id where r.clinic_id=$1 and r.net-r.paid>0
      union all select 'Avance accordée',e.first_name||' '||e.last_name,r.period::text,r.advances::text from payroll_records r join employees e on e.id=r.employee_id where r.clinic_id=$1 and r.advances>0` },
  purchases: { perm: 'manage_inventory', title: 'Achats', cols: 'date:Date,supplier:Fournisseur,currency:Devise,total:Total:n,total_htg:Total HTG:n,status:Réception,payment:Paiement',
    sql: `select ${L('p.created_at')}::text date,coalesce(s.name,'—') supplier,p.currency,p.total::text total,p.total_htg::text total_htg,p.status,case when ${PURCH_PAID} then 'payé' else 'impayé' end payment from purchases p left join suppliers s on s.id=p.supplier_id where p.clinic_id=$1 and ${BT('p.created_at')} order by p.created_at` },
  consumptions: { perm: 'manage_inventory', title: 'Consommation de matériaux', cols: 'date:Date,product:Produit,lot:Lot,qty:Quantité:n,unit_cost:Coût unit. HTG:n,cost:Coût HTG:n,patient:Patient,doctor:Médecin',
    sql: `select ${L('m.created_at')}::text date,pr.name product,l.lot_number lot,(-m.qty)::text qty,m.unit_cost_htg::text unit_cost,round(-m.qty*m.unit_cost_htg,2)::text cost,coalesce(pa.last_name||' '||pa.first_name,'') patient,coalesce(u.first_name||' '||u.last_name,'') doctor from stock_movements m join products pr on pr.id=m.product_id left join product_lots l on l.id=m.lot_id left join patients pa on pa.id=m.patient_id left join users u on u.id=m.doctor_id where m.clinic_id=$1 and m.type='consume' and ${BT('m.created_at')} order by m.created_at` },
  stock: { perm: 'manage_inventory', noRange: 1, title: 'Valeur du stock et produits à commander', cols: 'product:Produit,category:Catégorie,stock:Disponible:n,min_stock:Minimum:n,value:Valeur HTG:n,to_order:À commander',
    sql: `select * from (select p.name product,p.category,coalesce(sum(l.qty_remaining) filter (where l.expiry is null or l.expiry>=current_date),0)::numeric(14,3) stock,p.min_stock,coalesce(sum(l.qty_remaining*l.unit_cost_htg),0)::numeric(14,2) value from products p left join product_lots l on l.product_id=p.id where p.clinic_id=$1 group by p.id) t order by product` },
  expiries: { perm: 'manage_inventory', noRange: 1, title: 'Péremptions', cols: 'product:Produit,lot:Lot,expiry:Expiration,qty:Quantité:n,state:État',
    sql: `select pr.name product,l.lot_number lot,l.expiry::text expiry,l.qty_remaining::text qty,case when l.expiry<current_date then 'Expiré' else 'Proche (60 j)' end state from product_lots l join products pr on pr.id=l.product_id where l.clinic_id=$1 and l.qty_remaining>0 and l.expiry<=current_date+60 order by l.expiry` },
  profit_doctors: { perm: 'view_finances', title: 'Marge brute par médecin', cols: 'doctor:Médecin,interventions_htg:Interventions:n,prostheses_htg:Prothèses facturées:n,materials_htg:Matériaux consommés:n,prostheses_costs_htg:Coûts prothèses:n,margin_htg:Marge brute:n',
    sql: `with t as (select u.first_name||' '||u.last_name doctor,
      coalesce((select sum(i.price) from treatment_plan_items i where i.doctor_id=u.id and i.status='done' and ${BT('i.done_at')}),0) iv,
      coalesce((select sum(x.price) from prostheses x where x.doctor_id=u.id and x.placed_at between $2::date and $3::date),0) pv,
      coalesce((select sum(-m.qty*m.unit_cost_htg) from stock_movements m where m.doctor_id=u.id and m.type='consume' and ${BT('m.created_at')}),0) mv,
      coalesce((select sum(x.material_cost+x.lab_cost) from prostheses x where x.doctor_id=u.id and x.placed_at between $2::date and $3::date),0) pc
      from users u where u.clinic_id=$1 and u.status='active' and u.role in ('DENTIST','OWNER','ADMIN_MEDICAL'))
      select doctor,iv::numeric(14,2)::text interventions_htg,pv::numeric(14,2)::text prostheses_htg,mv::numeric(14,2)::text materials_htg,pc::numeric(14,2)::text prostheses_costs_htg,(iv+pv-mv-pc)::numeric(14,2)::text margin_htg from t order by doctor` },
  profit_prostheses: { perm: 'view_finances', title: 'Marge par type de prothèse (posées)', cols: 'type:Type,n:Nombre:n,price:Prix facturé:n,material:Matériaux:n,lab:Laboratoire:n,margin:Marge:n',
    sql: `select t.name type,count(*)::int n,sum(x.price)::text price,sum(x.material_cost)::text material,sum(x.lab_cost)::text lab,sum(x.price-x.material_cost-x.lab_cost)::text margin from prostheses x join prosthesis_types t on t.id=x.type_id where x.clinic_id=$1 and x.placed_at between $2::date and $3::date group by t.name order by t.name` },
  profit_treatments: { perm: 'view_finances', title: 'Revenus par type de soin (sans coût direct rattaché)', cols: 'description:Intervention,n:Réalisées:n,revenue:Revenus HTG:n',
    sql: `select i.description,count(*)::int n,sum(i.price)::text revenue from treatment_plan_items i join treatment_plans p on p.id=i.plan_id where p.clinic_id=$1 and i.status='done' and ${BT('i.done_at')} group by i.description order by sum(i.price) desc` }
}
// Mes actes et commissions : chaque facture du médecin, ce qui a été facturé et encaissé sur la période, et la commission correspondante
// (même règle que la page Médecins : taux du médecin × montant facturé ou encaissé selon le réglage de la clinique, dollars convertis au taux de la facture)
CAT.my_acts = { perm: 'view_medical_records', doctorOnly: 1, title: 'Mes actes et commissions', cols: 'date:Date,invoice:Facture,patient:Patient,acte:Acte,billed_htg:Facturé (HTG):n,collected_htg:Encaissé (HTG):n,pct:Taux %:n,commission:Commission (HTG):n',
  sql: `with b as (select commission_basis basis from clinics where id=$1), e as (select coalesce((select commission_pct from employees where user_id=$4 limit 1),0)::numeric pct),
    x as (select i.id,i.number,i.created_at,i.patient_id,case when ${BT('i.created_at')} then i.total*case when i.currency='USD' then coalesce(i.rate_htg_per_usd,0) else 1 end else 0 end billed,
      coalesce((select sum(y.amount_htg) from payments y where y.invoice_id=i.id and y.voided_at is null and ${BT('y.created_at')}),0) collected from invoices i where i.clinic_id=$1 and i.doctor_id=$4 and i.kind='invoice' and i.status<>'cancelled')
    select ${L('x.created_at')}::text date,x.number invoice,p.last_name||' '||p.first_name patient,(select string_agg(description,', ') from invoice_items where invoice_id=x.id) acte,x.billed::numeric(14,2)::text billed_htg,x.collected::numeric(14,2)::text collected_htg,e.pct::text pct,
      round((case when b.basis='billed' then x.billed else x.collected end)*e.pct/100,2)::text commission from x join patients p on p.id=x.patient_id cross join b cross join e where x.billed>0 or x.collected>0 order by x.created_at` }
// Mes fiches de paie : chaque membre du personnel (tous les rôles) voit et exporte uniquement les siennes
CAT.my_pay = { perm: null, selfPay: 1, title: 'Mes fiches de paie', cols: "period:Mois,base:Salaire de base (HTG):n,commissions:Commissions (HTG):n,bonuses:Primes (HTG):n,deductions:Retenues (HTG):n,net:Net à payer (HTG):n,paid:Versé (HTG):n,rest:Reste à verser (HTG):n,status:Statut",
  sql: `select r.period,r.base::text base,r.commissions::text commissions,r.bonuses::text bonuses,(r.deductions+coalesce(r.other_deductions,0))::numeric(14,2)::text deductions,r.net::text net,r.paid::text paid,greatest(r.net-r.paid,0)::numeric(14,2)::text rest,
    case r.status when 'paid' then 'Payé' when 'partial' then 'Partiellement payé' else 'À payer' end status
    from payroll_records r join employees e on e.id=r.employee_id where r.clinic_id=$1 and e.user_id=$4 and r.period between to_char($2::date,'YYYY-MM') and to_char($3::date,'YYYY-MM') order by r.period desc` }
// Un médecin simple (rôle DENTIST) ne voit que ses propres données dans les rapports
const MINE = { patients: ['Mes patients', s => s.replace('from patients where clinic_id=$1', 'from patients where clinic_id=$1 and (primary_doctor_id=$4 or exists(select 1 from consultations c where c.patient_id=patients.id and c.doctor_id=$4) or exists(select 1 from invoices i where i.patient_id=patients.id and i.doctor_id=$4))')],
  consultations: ['Mes consultations', s => s.replace('where c.clinic_id=$1', 'where c.clinic_id=$1 and c.doctor_id=$4')], doctors: ['Mon activité', s => s.replace("where u.clinic_id=$1 and u.status='active'", "where u.clinic_id=$1 and u.id=$4 and u.status='active'")] }
for (const [k, [title, fn]] of Object.entries(MINE)) { CAT[k].mineTitle = title; CAT[k].mine = fn(CAT[k].sql); if (CAT[k].mine === CAT[k].sql) throw new Error('Rapport personnel non restreint : ' + k) }
const DOC_ROLES = ['DENTIST', 'OWNER', 'ADMIN_MEDICAL', 'ADMIN'], selfOnly = req => req.user.role === 'DENTIST'
const visible = (req, r) => (r.perm == null || req.perms.has(r.perm)) && (!r.doctorOnly || DOC_ROLES.includes(req.user.role)) && (!selfOnly(req) || r.mine || r.doctorOnly || r.selfPay) && !(r.selfPay && req.user.role === 'OWNER')
for (const r of Object.values(CAT)) r.cols = r.cols.split(',').map(s => s.split(':'))
const safe = v => { v = v == null ? '' : String(v); return /^[=+\-@\t\r]/.test(v) && !/^-?\d+(\.\d+)?$/.test(v) ? "'" + v : v }
const csv = (cols, rows) => '\ufeffsep=;\r\n' + [cols.map(c => c[1]), ...rows.map(r => cols.map(c => safe(r[c[0]])))].map(l => l.map(v => /[",;\n\r]/.test(v) ? '"' + String(v).replace(/"/g, '""') + '"' : v).join(';')).join('\r\n')
export default function (app, { pool, q, need, audit, fail, wrap, clean }) {
  app.get('/api/reports', need(), (req, res) => res.json(Object.entries(CAT).filter(([, r]) => visible(req, r)).map(([key, r]) => ({ key, title: selfOnly(req) && r.mineTitle || r.title, noRange: !!r.noRange }))))
  app.get('/api/reports/:type', need(), wrap(async (req, res) => {
    const r0 = CAT[req.params.type]; if (!r0 || !visible(req, r0)) return fail(res, 403, 'Rapport non autorisé')
    const own = selfOnly(req) && r0.mine, r = { ...r0, sql: own ? r0.mine : r0.sql, title: own ? r0.mineTitle : r0.title }, uid = (own || r0.doctorOnly || r0.selfPay) ? [req.user.id] : []
    const to = D(req.query.to) || new Date().toLocaleDateString('en-CA', { timeZone: 'America/Port-au-Prince' }), from = D(req.query.from) || to.slice(0, 8) + '01', fmt = req.query.format || 'json'
    if (fmt !== 'json' && !req.perms.has('export_reports') && !r0.selfPay) return fail(res, 403, "Permission d'export requise")
    let rows = (await q(r.sql, r.noRange ? [req.user.clinic_id] : [req.user.clinic_id, from, to, ...uid])).rows.slice(0, 20000)
    if (req.params.type === 'stock') rows = rows.map(x => ({ ...x, to_order: Number(x.stock) <= Number(x.min_stock) ? 'Oui' : '' }))
    const name = `${req.params.type}-${from}_${to}`, head = r.noRange ? r.title : `${r.title} — du ${from} au ${to}`
    if (fmt === 'json') return res.json({ title: head, cols: r.cols, rows: rows.slice(0, 500), total: rows.length })
    await audit(req, 'REPORT_EXPORTED', 'reports', req.params.type, { format: fmt, from, to })
    const clinic = (await q('select name,slogan,address,phone,logo,email from clinics where id=$1', [req.user.clinic_id])).rows[0] || {}, by = `${req.user.first_name} ${req.user.last_name}`, ctx = { clinic, title: r.title, period: r.noRange ? `Situation au ${new Date().toLocaleDateString('fr-FR')}` : `Période : du ${from.split('-').reverse().join('/')} au ${to.split('-').reverse().join('/')}`, cols: r.cols, rows, by, safe }
    if (fmt === 'csv') { res.type('text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="${name}.csv"`); return res.send(csv(r.cols, rows)) }
    if (fmt === 'xlsx') { const buf = await exporter.xlsx(ctx); res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').set('Content-Disposition', `attachment; filename="${name}.xlsx"`); return res.send(buf) }
    if (fmt === 'pdf') return exporter.pdf(res, name, ctx)
    fail(res, 400, 'Format inconnu') }))

  // ── Dashboard propriétaire ──
  // ── Statistiques financières détaillées (page Vue financière) ──
  app.get('/api/finance/stats', need('view_finances'), wrap(async (req, res) => {
    const c = req.user.clinic_id, per = ['month', 'quarter', 'year'].includes(req.query.period) ? req.query.period : 'month', ref = D(req.query.date) || new Date().toLocaleDateString('en-CA', { timeZone: 'America/Port-au-Prince' }), span = { month: '1 month', quarter: '3 months', year: '1 year' }[per]
    const { rows: [rg] } = await q(`select date_trunc('${per}',$1::date)::date::text f,(date_trunc('${per}',$1::date)+interval '${span}' - interval '1 day')::date::text t,(date_trunc('${per}',$1::date)-interval '${span}')::date::text pf,(date_trunc('${per}',$1::date)-interval '1 day')::date::text pt`, [ref])
    const P = [c, rg.f, rg.t], PP = [c, rg.pf, rg.pt], rows = async (sql, p = P) => (await q(sql, p)).rows, one = async (sql, p = P) => (await q(sql, p)).rows[0]
    const HTG = "i.total*case when i.currency='USD' then coalesce(i.rate_htg_per_usd,0) else 1 end"
    const totals = p => one(`select (select coalesce(sum(amount_htg),0) from payments where clinic_id=$1 and voided_at is null and ${BT('created_at')})::float8 revenue,
        (select coalesce(sum(amount_htg),0) from expenses where clinic_id=$1 and status='paid' and ${BT('paid_at')})::float8 expenses,
        (select coalesce(sum(${HTG}),0) from invoices i where i.clinic_id=$1 and i.kind='invoice' and i.status<>'cancelled' and ${BT('i.created_at')})::float8 invoiced,
        (select count(*) from invoices i where i.clinic_id=$1 and i.kind='invoice' and i.status<>'cancelled' and ${BT('i.created_at')})::int invoices,
        (select count(*) from payments where clinic_id=$1 and voided_at is null and ${BT('created_at')})::int payments,
        (select coalesce(sum(i.discount*case when i.currency='USD' then coalesce(i.rate_htg_per_usd,0) else 1 end),0) from invoices i where i.clinic_id=$1 and i.kind='invoice' and i.status<>'cancelled' and ${BT('i.created_at')})::float8 discounts,
        (select count(distinct i.patient_id) from invoices i where i.clinic_id=$1 and i.kind='invoice' and i.status<>'cancelled' and ${BT('i.created_at')})::int patients`, p)
    const [cur, prev] = await Promise.all([totals(P), totals(PP)])
    const PAID = "coalesce((select sum(y.applied_amount) from payments y where y.invoice_id=i.id and y.voided_at is null),0)"
    const [daily, methods, doctors, services, status, aging, debtors, currency, expCat, months12, weekday] = await Promise.all([
      rows(`select ${L('created_at')}::text d, sum(amount_htg)::float8 v from payments where clinic_id=$1 and voided_at is null and ${BT('created_at')} group by 1 order by 1`),
      rows(`select coalesce(method,'autre') label, sum(amount_htg)::float8 v, count(*)::int n from payments where clinic_id=$1 and voided_at is null and ${BT('created_at')} group by 1 order by v desc`),
      rows(`select coalesce(u.first_name||' '||u.last_name,'Non attribué') label, sum(y.amount_htg)::float8 v from payments y join invoices i on i.id=y.invoice_id left join users u on u.id=i.doctor_id where y.clinic_id=$1 and y.voided_at is null and ${BT('y.created_at')} group by 1 order by v desc limit 8`),
      rows(`select split_part(it.description,' · ',1) label, sum(it.line_total*case when i.currency='USD' then coalesce(i.rate_htg_per_usd,0) else 1 end)::float8 v, count(*)::int n from invoice_items it join invoices i on i.id=it.invoice_id where i.clinic_id=$1 and i.kind='invoice' and i.status<>'cancelled' and ${BT('i.created_at')} group by 1 order by v desc limit 8`),
      one(`select count(*) filter (where ${PAID} >= i.total - 0.004)::int paid, count(*) filter (where ${PAID} > 0 and ${PAID} < i.total - 0.004)::int partial, count(*) filter (where ${PAID} = 0)::int unpaid,
          coalesce(sum(${PAID}) filter (where true),0)::float8 paid_amt, coalesce(sum(i.total - ${PAID}),0)::float8 due_amt from invoices i where i.clinic_id=$1 and i.kind='invoice' and i.status<>'cancelled' and ${BT('i.created_at')}`),
      rows(`select case when age <= 30 then '0–30 jours' when age <= 60 then '31–60 jours' when age <= 90 then '61–90 jours' else 'Plus de 90 jours' end label, sum(bal)::float8 v, count(*)::int n, min(age) a from (select current_date - i.created_at::date age, (i.total - ${PAID})*case when i.currency='USD' then coalesce(i.rate_htg_per_usd,0) else 1 end bal from invoices i where i.clinic_id=$1 and i.kind='invoice' and i.status='issued') x where bal > 0.004 group by 1 order by min(age)`, [c]),
      rows(`select p.id, p.last_name||' '||p.first_name label, sum((i.total - ${PAID})*case when i.currency='USD' then coalesce(i.rate_htg_per_usd,0) else 1 end)::float8 v, max(current_date - i.created_at::date)::int oldest from invoices i join patients p on p.id=i.patient_id where i.clinic_id=$1 and i.kind='invoice' and i.status='issued' and i.total - ${PAID} > 0.004 group by p.id order by v desc limit 6`, [c]),
      rows(`select currency label, sum(amount_htg)::float8 v from payments where clinic_id=$1 and voided_at is null and ${BT('created_at')} group by 1`),
      rows(`select category label, sum(amount_htg)::float8 v from expenses where clinic_id=$1 and status='paid' and ${BT('paid_at')} group by 1 order by v desc`),
      rows(`select to_char(m,'YYYY-MM') m, coalesce((select sum(amount_htg) from payments y where y.clinic_id=$1 and y.voided_at is null and date_trunc('month', y.created_at at time zone ${TZ}) = m),0)::float8 rev, coalesce((select sum(amount_htg) from expenses e where e.clinic_id=$1 and e.status='paid' and date_trunc('month', e.paid_at at time zone ${TZ}) = m),0)::float8 exp from generate_series(date_trunc('month',$2::date)-interval '11 month', date_trunc('month',$2::date), interval '1 month') m order by m`, [c, rg.t]),
      rows(`select extract(isodow from created_at at time zone ${TZ})::int wd, sum(amount_htg)::float8 v from payments where clinic_id=$1 and voided_at is null and ${BT('created_at')} group by 1 order by 1`)])
    res.json({ period: { from: rg.f, to: rg.t, prev_from: rg.pf, prev_to: rg.pt, kind: per }, cur, prev, daily, methods, doctors, services, status, aging, debtors, currency, expenses_by_category: expCat, months12, weekday }) }))
  app.get('/api/dashboard/owner', need(), wrap(async (req, res) => {
    const c = req.user.clinic_id, P = req.perms, per = ['month', 'quarter', 'year'].includes(req.query.period) ? req.query.period : 'month', ref = D(req.query.date) || new Date().toLocaleDateString('en-CA', { timeZone: 'America/Port-au-Prince' })
    const span = { month: '1 month', quarter: '3 months', year: '1 year' }[per]
    // Bornes de période calculées en une seule requête (f = début, t = dernier jour inclus, y = année)
    const { rows: [rg] } = await q(`select date_trunc('${per}',$1::date)::date::text f,((date_trunc('${per}',$1::date)+interval '${span}')::date-1)::text t, to_char($1::date,'YYYY') y`, [ref])
    const f = rg.f, t = rg.t, one = async (s, p) => (await q(s, p)).rows[0], out = { period: { from: f, to: t, kind: per }, alerts: [] }
    const n = async (s, p = [c]) => Object.values(await one(s, p))[0]
    const S = (tbl, col, extra, rangeCol, p = [c, f, t]) => n(`select coalesce(sum(${col}),0)::numeric(14,2)::text from ${tbl} where clinic_id=$1 ${extra} and ${BT(rangeCol)}`, p)
    const yr = [c, rg.y + '-01-01', rg.y + '-12-31']
    const AL = {}   // alertes par bloc, assemblées dans un ordre déterministe après exécution parallèle
    // ── Les blocs indépendants s'exécutent EN PARALLÈLE ; chaque bloc regroupe aussi ses requêtes en une vague ──
    const jobs = []
    if (P.has('view_all_patients') || P.has('manage_appointments')) jobs.push((async () => {
      // 10 comptages médicaux fusionnés en UNE requête (sous-requêtes scalaires)
      const mo = `make_interval(months=>(select active_patient_months from clinics where id=$1))`
      const d = await one(`select
        (select active_patient_months from clinics where id=$1)::int months,
        (select count(*) from patients where clinic_id=$1)::int total,
        (select count(*) from patients p where p.clinic_id=$1 and p.status='active' and (p.registered_at>=current_date-${mo} or exists(select 1 from consultations x where x.patient_id=p.id and x.consulted_at>=now()-${mo})))::int active,
        (select count(*) from patients where clinic_id=$1 and registered_at between $2::date and $3::date)::int news,
        (select count(*) from appointments where clinic_id=$1 and starts_at>now() and status in ('planned','confirmed'))::int upcoming,
        (select count(*) from consultations where clinic_id=$1 and ${L('consulted_at')}=${L('now()')})::int consults_today,
        (select count(*) from follow_up_reminders where clinic_id=$1 and status='pending' and due_date<=current_date)::int to_recall,
        (select count(*) from treatment_plans where clinic_id=$1 and status in ('approved','in_progress'))::int plans_prog,
        (select count(*) from treatment_plans where clinic_id=$1 and status='done')::int plans_done,
        (select count(*) from prostheses where clinic_id=$1 and step<>'placed')::int pros_prog`, [c, f, t])
      out.medical = { patients_total: d.total, patients_active: d.active, patients_inactive: d.total - d.active, patients_new: d.news, active_definition_months: d.months, appointments_upcoming: d.upcoming,
        consultations_today: d.consults_today, to_recall: d.to_recall, plans_in_progress: d.plans_prog, plans_done: d.plans_done, prostheses_in_progress: d.pros_prog }
      if (d.to_recall) AL.medical = [{ level: 'warn', title: 'Patients à revoir', text: d.to_recall + ' rappel(s) de suivi à traiter' }]
    })())
    if (P.has('view_finances')) jobs.push((async () => {
      const rev = (p) => S('payments', 'amount_htg', 'and voided_at is null', 'created_at', p), exp = p => S('expenses', 'amount_htg', "and status='paid'", 'paid_at', p)
      const [rd, rp, ry, ep, ey, rec, deb, due, cash, invoiced] = await Promise.all([
        n(`select coalesce(sum(amount_htg),0)::numeric(14,2)::text from payments where clinic_id=$1 and voided_at is null and ${L('created_at')}=${L('now()')}`), rev([c, f, t]), rev(yr), exp([c, f, t]), exp(yr),
        n(`select coalesce(sum((i.total-${PAID})*case when i.currency='HTG' then 1 else coalesce(i.rate_htg_per_usd,0) end),0)::numeric(14,2)::text from invoices i where i.clinic_id=$1 and i.kind='invoice' and i.status='issued'`),
        n(`select coalesce(sum(p.total_htg),0)::numeric(14,2)::text from purchases p where p.clinic_id=$1 and not ${PURCH_PAID}`), n("select coalesce(sum(net-paid),0)::numeric(14,2)::text from payroll_records where clinic_id=$1 and status<>'paid'"),
        q(`select a.name,a.currency,(a.opening_balance+coalesce((select sum(case when m.kind in ('in','transfer_in') then m.amount else -m.amount end) from cash_movements m where m.account_id=a.id),0))::text balance from cash_accounts a where a.clinic_id=$1 and a.active order by a.created_at`, [c]).then(r => r.rows),
        n(`select coalesce(sum(case when currency='HTG' then total else total*coalesce(rate_htg_per_usd,0) end),0)::numeric(14,2)::text from invoices where clinic_id=$1 and kind='invoice' and status='issued' and ${BT('created_at')}`, [c, f, t])])
      const fin = (rev_, exp_) => (Number(rev_) - Number(exp_)).toFixed(2)
      out.finance = { revenue_day: rd, revenue_period: rp, revenue_year: ry, expenses_period: ep, expenses_year: ey, profit_period: fin(rp, ep), profit_year: fin(ry, ey), receivables_htg: rec, supplier_debts_htg: deb, salaries_due: due, cash, invoiced_period: invoiced }
      const a = []; if (Number(rec) > 0) a.push({ level: 'warn', title: 'Créances patients', text: rec + ' HTG à recevoir' }); if (Number(deb) > 0) a.push({ level: 'warn', title: 'Dettes fournisseurs', text: deb + ' HTG à payer' }); if (Number(due) > 0) a.push({ level: 'warn', title: 'Salaires à payer', text: due + ' HTG restants' }); AL.finance = a
    })())
    if (P.has('view_salaries')) jobs.push((async () => {
      const [a, b] = await Promise.all([one("select (select count(*) from users where clinic_id=$1 and status='active' and role in ('DENTIST','ADMIN_MEDICAL'))::int doctors,(select count(*) from employees where clinic_id=$1 and status='active')::int employees", [c]),
        one("select coalesce(sum(net),0)::text payroll,coalesce(sum(commissions),0)::text commissions,coalesce(sum(paid),0)::text paid,coalesce(sum(net-paid),0)::text pending from payroll_records where clinic_id=$1 and period between to_char($2::date,'YYYY-MM') and to_char($3::date,'YYYY-MM')", [c, f, t])])
      out.staff = { ...a, ...b }
    })())
    if (P.has('manage_inventory')) jobs.push((async () => {
      const [st, low, purchases_period, consumption_period] = await Promise.all([
        one(`select coalesce(sum(l.qty_remaining*l.unit_cost_htg),0)::numeric(14,2)::text value,(select count(*) from product_lots where clinic_id=$1 and qty_remaining>0 and expiry<current_date)::int expired,(select count(*) from product_lots where clinic_id=$1 and qty_remaining>0 and expiry between current_date and current_date+60)::int near from product_lots l where l.clinic_id=$1`, [c]),
        q("select name,stock::text,min_stock::text from (select p.name,p.min_stock,coalesce(sum(l.qty_remaining) filter (where l.expiry is null or l.expiry>=current_date),0) stock from products p left join product_lots l on l.product_id=p.id where p.clinic_id=$1 group by p.id) t where stock<=min_stock order by name", [c]).then(r => r.rows),
        S('purchases', 'total_htg', '', 'created_at'),
        n(`select coalesce(sum(-qty*unit_cost_htg),0)::numeric(14,2)::text from stock_movements where clinic_id=$1 and type='consume' and ${BT('created_at')}`, [c, f, t])])
      out.stock = { ...st, out: low.filter(x => Number(x.stock) === 0).length, low: low.length, low_items: low.slice(0, 8), purchases_period, consumption_period }
      const a = []; for (const x of low.slice(0, 4)) a.push({ level: 'warn', title: x.name, text: `Stock : ${x.stock} (seuil : ${x.min_stock})` }); if (st.expired) a.push({ level: 'err', title: 'Produits expirés', text: st.expired + ' lot(s) expiré(s) en stock' }); if (st.near) a.push({ level: 'warn', title: 'Péremption proche', text: st.near + ' lot(s) expirent sous 60 jours' }); AL.stock = a
    })())
    if (P.has('approve_purchases')) jobs.push((async () => { const k = await n("select count(*)::int from purchase_requests where clinic_id=$1 and status='pending'"); if (k) AL.purchases = [{ level: 'warn', title: "Demandes d'achat en attente", text: k + ' demande(s) à traiter' }] })())
    if (P.has('view_audit_logs')) jobs.push((async () => { const k = (await one("select count(*)::int n from notifications x where x.clinic_id=$1 and x.perm='view_audit_logs' and x.created_at>now()-interval '7 days' and not exists(select 1 from notification_reads r where r.notification_id=x.id and r.user_id=$2)", [c, req.user.id])).n; if (k) AL.audit = [{ level: 'err', title: 'Alertes de sécurité', text: k + ' nouvelle(s) alerte(s) cette semaine' }] })())
    await Promise.all(jobs)
    for (const key of ['medical', 'finance', 'stock', 'purchases', 'audit']) if (AL[key]) out.alerts.push(...AL[key])
    // ── Graphiques (toutes les requêtes en parallèle) ──
    const m6 = `generate_series(date_trunc('month',current_date)-interval '5 month',date_trunc('month',current_date),interval '1 month') m`
    const ch = out.charts = {}, cj = []
    if (out.finance) {
      cj.push(q(`select to_char(m,'YYYY-MM') m,coalesce(sum(y.amount_htg),0)::float v from ${m6} left join payments y on y.clinic_id=$1 and y.voided_at is null and date_trunc('month',y.created_at at time zone ${TZ})=m group by m order by m`, [c]).then(r => ch.revenue_6m = r.rows),
        q(`select to_char(m,'YYYY-MM') m,coalesce(sum(e.amount_htg),0)::float v from ${m6} left join expenses e on e.clinic_id=$1 and e.status='paid' and date_trunc('month',e.paid_at at time zone ${TZ})=m group by m order by m`, [c]).then(r => ch.expenses_6m = r.rows),
        q(`select category label,sum(amount_htg)::float v from expenses where clinic_id=$1 and status='paid' and ${BT('paid_at')} group by category order by v desc`, [c, f, t]).then(r => ch.expense_breakdown = r.rows))
    }
    if (out.medical) {
      cj.push(q(`select to_char(m,'YYYY-MM') m,count(p.id)::int v from ${m6} left join patients p on p.clinic_id=$1 and date_trunc('month',p.registered_at)=m group by m order by m`, [c]).then(r => ch.patients_6m = r.rows),
        q(`select u.first_name||' '||u.last_name label,count(*)::int v from consultations x join users u on u.id=x.doctor_id where x.clinic_id=$1 and ${BT('x.consulted_at')} group by u.id order by v desc limit 8`, [c, f, t]).then(r => ch.consult_by_doctor = r.rows),
        q('select t.name label,count(*)::int v from prostheses x join prosthesis_types t on t.id=x.type_id where x.clinic_id=$1 group by t.name order by v desc', [c]).then(r => ch.prosthesis_types = r.rows))
    }
    if (out.stock) cj.push(q(`select pr.name label,sum(-m.qty*m.unit_cost_htg)::float v from stock_movements m join products pr on pr.id=m.product_id where m.clinic_id=$1 and m.type='consume' and ${BT('m.created_at')} group by pr.name order by v desc limit 5`, [c, f, t]).then(r => ch.consumption_top = r.rows))
    await Promise.all(cj)
    if (out.finance) ch.profit_6m = ch.revenue_6m.map((r, i) => ({ m: r.m, v: r.v - ch.expenses_6m[i].v }))
    if (out.medical) ch.clinical_activity = [{ label: 'Plans terminés', v: out.medical.plans_done }, { label: 'Plans en cours', v: out.medical.plans_in_progress }, { label: 'Prothèses en cours', v: out.medical.prostheses_in_progress }]
    res.json(out) }))
}
