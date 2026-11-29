// ═══════════════════════════════════════════════════════════════════════════
//  Sauvegarde de la PLATEFORME (schéma `saas`) vers une BASE EXTERNE (Supabase).
//  Couvre le plan de contrôle : administrateurs, cliniques, abonnements, licences,
//  paiements console, journaux d'événements, comptes bancaires, hôtes, sauvegardes.
//  (Les données PATIENTS des cliniques sont gérées séparément par clinic/cloud.js,
//   avec exclusion des cliniques en plan gratuit.)
//
//  Cible : BACKUP_DB_URL (ou, à défaut, SUPABASE_DB_URL) — UNIQUEMENT via l'environnement.
//  Chaque ligne est stockée en JSONB (saas_mirror.backup_rows), ce qui permet une
//  restauration typée via jsonb_populate_record. « full » = miroir exact (supprime les
//  lignes disparues) ; « sequential » = fusion incrémentale sans perte (aucune suppression).
// ═══════════════════════════════════════════════════════════════════════════
import pg from 'pg'
import { q } from './db.js'

// Ordre compatible avec les clés étrangères (parents avant enfants) — vaut pour la restauration.
const TABLES = ['admins', 'clinics', 'bank_accounts', 'subscriptions', 'license_keys', 'licenses', 'hosts', 'payments', 'events', 'backups']

export const backupDbUrl = () => (process.env.BACKUP_DB_URL || process.env.SUPABASE_DB_URL || '').trim()
export const backupConfigured = () => !!backupDbUrl()

function extPool() {
  const url = backupDbUrl(); if (!url) throw Object.assign(new Error('Base de sauvegarde non configurée : définissez BACKUP_DB_URL (ou SUPABASE_DB_URL) dans l’environnement.'), { status: 400, code: 'BACKUP_OFF' })
  return new pg.Pool({ connectionString: url, ssl: /supabase|railway|render|amazonaws/.test(url) ? { rejectUnauthorized: false } : undefined, max: 4 })
}

async function ensureMirror(ext) {
  await ext.query('create schema if not exists saas_mirror')
  await ext.query(`create table if not exists saas_mirror.backup_rows(
    tbl text not null, row_id text not null, data jsonb not null, backed_at timestamptz not null default now(),
    primary key (tbl, row_id))`)
  await ext.query(`create table if not exists saas_mirror.runs(
    id bigserial primary key, mode text, tables int, rows int, by_email text, note text, at timestamptz not null default now())`)
}

// Exécute une sauvegarde de la plateforme. mode='full' (miroir exact) ou 'sequential' (incrémental sans perte).
export async function runSaasBackup({ mode = 'sequential', by = null } = {}) {
  const ext = extPool()
  try {
    await ensureMirror(ext)
    let total = 0, done = 0
    for (const t of TABLES) {
      let rows
      try { rows = (await q(`select * from saas.${t}`)).rows } catch { continue }   // table absente : on ignore
      done++
      if (mode === 'full') await ext.query('delete from saas_mirror.backup_rows where tbl=$1', [t])
      // Upsert par lots pour limiter les allers-retours.
      for (let i = 0; i < rows.length; i += 200) {
        const batch = rows.slice(i, i + 200)
        const vals = [], ph = []
        batch.forEach((r, k) => { const id = r.id != null ? String(r.id) : String(r.key || r.clinic_id || JSON.stringify(r)).slice(0, 180)
          ph.push(`($${vals.length + 1},$${vals.length + 2},$${vals.length + 3},now())`); vals.push(t, id, JSON.stringify(r)) })
        if (batch.length) await ext.query(`insert into saas_mirror.backup_rows(tbl,row_id,data,backed_at) values ${ph.join(',')}
          on conflict (tbl,row_id) do update set data=excluded.data, backed_at=now()`, vals)
        total += batch.length
      }
    }
    await ext.query('insert into saas_mirror.runs(mode,tables,rows,by_email) values ($1,$2,$3,$4)', [mode, done, total, by])
    // Trace locale (visible dans la console via les événements).
    await q("insert into saas.events(clinic_id,type,data) values (null,'platform_backup',$1)", [JSON.stringify({ mode, tables: done, rows: total, by })]).catch(() => {})
    return { ok: true, mode, tables: done, rows: total }
  } finally { await ext.end().catch(() => {}) }
}

// Liste des exécutions de sauvegarde plateforme (pour la console).
export async function listSaasBackups() {
  if (!backupConfigured()) return { configured: false, runs: [] }
  const ext = extPool()
  try { await ensureMirror(ext)
    const runs = (await ext.query('select id,mode,tables,rows,by_email,at from saas_mirror.runs order by at desc limit 50')).rows
    const counts = (await ext.query('select tbl,count(*)::int n,max(backed_at) last from saas_mirror.backup_rows group by tbl order by tbl')).rows
    return { configured: true, host: hostOf(), runs, counts }
  } finally { await ext.end().catch(() => {}) }
}
const hostOf = () => { try { return new URL(backupDbUrl()).hostname } catch { return '' } }

// Restauration de la plateforme depuis le miroir, authentifiée par l'e-mail d'un administrateur
// présent dans la sauvegarde (« compte perdu → je remets mon e-mail et tout est restauré »).
export async function restoreFromMirror({ email, by = null } = {}) {
  email = String(email || '').trim().toLowerCase()
  if (!email) throw Object.assign(new Error('E-mail requis'), { status: 400 })
  const ext = extPool()
  try {
    await ensureMirror(ext)
    const admin = (await ext.query("select row_id from saas_mirror.backup_rows where tbl='admins' and lower(data->>'email')=$1 limit 1", [email])).rows[0]
    if (!admin) throw Object.assign(new Error('Aucune sauvegarde trouvée pour cet e-mail administrateur.'), { status: 404 })
    let restored = 0
    for (const t of TABLES) {   // ordre FK-safe (parents d'abord)
      const rows = (await ext.query('select data from saas_mirror.backup_rows where tbl=$1', [t])).rows
      const cols = await insertableCols(t); if (!cols.length) continue
      const list = cols.map(c => `"${c}"`).join(','), set = cols.filter(c => c !== 'id').map(c => `"${c}"=excluded."${c}"`).join(',')
      for (const { data } of rows) {
        try {
          await q(`insert into saas.${t}(${list}) select ${list} from jsonb_populate_record(null::saas.${t}, $1)
                   on conflict (id) do update set ${set || '"id"=excluded."id"'}`, [data])
          restored++
        } catch { /* ligne incompatible (schéma) : on continue sans bloquer la restauration */ }
      }
    }
    await q("insert into saas.events(clinic_id,type,data) values (null,'platform_restore',$1)", [JSON.stringify({ email, restored, by })]).catch(() => {})
    return { ok: true, email, restored }
  } finally { await ext.end().catch(() => {}) }
}

// Colonnes réellement insérables (on exclut les colonnes générées / d'identité ALWAYS).
const COLCACHE = {}
async function insertableCols(t) {
  if (COLCACHE[t]) return COLCACHE[t]
  const cols = (await q(`select column_name from information_schema.columns
     where table_schema='saas' and table_name=$1 and is_generated='NEVER'
       and (is_identity='NO' or identity_generation is distinct from 'ALWAYS')
     order by ordinal_position`, [t])).rows.map(r => r.column_name)
  return (COLCACHE[t] = cols)
}

// Planificateur : sauvegarde incrémentale régulière (sans perte). Les horaires de clinique
// (7h–17h) sont couverts par une fréquence resserrée ; une sauvegarde complète quotidienne la nuit.
export function startSaasBackup() {
  if (!backupConfigured()) { console.log('Sauvegarde plateforme : désactivée (BACKUP_DB_URL absent)'); return null }
  const seqMs = Math.max(5, Number(process.env.SAAS_BACKUP_SEQ_MIN) || 15) * 60e3   // incrémental toutes les 15 min par défaut
  let lastFullDay = null
  const tick = async () => {
    try {
      const h = new Date().getHours()
      // Sauvegarde complète une fois par jour, la nuit (hors horaires clinique 7h–17h).
      const day = new Date().toISOString().slice(0, 10)
      if (lastFullDay !== day && (h < 7 || h >= 18)) { await runSaasBackup({ mode: 'full', by: 'auto' }); lastFullDay = day }
      else await runSaasBackup({ mode: 'sequential', by: 'auto' })
    } catch (e) { console.error('Sauvegarde plateforme :', e.message) }
  }
  setTimeout(tick, 30e3)
  return setInterval(tick, seqMs)
}
