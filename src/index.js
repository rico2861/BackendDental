// ═══════════════════════════════════════════════════════════════════════════
//  Dental Assist — SERVICE UNIQUE (un seul backend Render)
//
//  Un seul process, un seul port, deux applications montées côte à côte :
//    •  /saas/*   → cerveau SaaS (licences, paiements, console, provisioning)
//    •  /*        → logiciel clinique (API + interface web), à la racine
//
//  Les deux parlent à la même base Supabase, dans des schémas séparés
//  (saas / app) : aucune collision. Les cookies sont distincts (dlsaas / dl).
//
//  MOUNTED=1 est posé AVANT d'importer les apps (imports dynamiques) pour que
//  chacune n'ouvre PAS son propre port : c'est ce fichier qui écoute.
// ═══════════════════════════════════════════════════════════════════════════
process.env.MOUNTED = '1'

const express = (await import('express')).default
const { app: saasApp, init: saasInit } = await import('./server.js')     // SaaS (schéma saas)
const { app: clinicApp } = await import('../clinic/backend/src/server.js') // clinique (schéma app)

const PORT = process.env.PORT || process.env.SAAS_PORT || 3000
const root = express()

// Sonde de santé pour l'hébergeur — répond immédiatement (ne dépend d'aucun init ni base)
root.get('/healthz', (_req, res) => res.type('text').send('ok'))
root.get('/saas/api/ping', (_req, res) => res.json({ ok: true, ready: saasReady }))

// Le SaaS n'est prêt qu'une fois son schéma/admin/prix initialisés : garde légère le temps du démarrage
let saasReady = false
root.use('/saas', (req, res, next) => saasReady ? next() : res.status(503).json({ error: 'Démarrage en cours, réessayez dans un instant.', code: 'WARMING' }))

// Le SaaS d'abord (préfixe /saas), puis le clinique à la racine.
root.use('/saas', saasApp)
root.use('/', clinicApp)

// On OUVRE LE PORT TOUT DE SUITE (la sonde /healthz répond aussitôt → démarrage rapide côté Render),
// puis on fait l'init SaaS (schéma, admin, prix, tâches de fond) en arrière-plan.
root.listen(PORT, () => {
  console.log('Dental Assist — service unique sur le port ' + PORT)
  console.log('  SaaS      : /saas/*')
  console.log('  Logiciel  : /*')
})
// Démarrage SaaS RÉSILIENT : on réessaie avec un délai progressif plutôt que de
// tuer le process à la moindre erreur de base (ce qui, sur Render, provoque une
// BOUCLE de redémarrage : crash → redémarrage → crash… qui peut durer longtemps).
// Causes typiques absorbées ici : base Supabase en reprise, coupure réseau brève.
// Si la base reste injoignable, le process RESTE EN VIE (pas de process.exit) :
//   • /healthz et le logiciel clinique (/) continuent de répondre ;
//   • /saas/* renvoie 503 WARMING ;
//   • une nouvelle tentative a lieu en arrière-plan toutes les 60 s (auto-réparation).
async function bootSaas() {
  const MAX = 8
  for (let i = 1; i <= MAX; i++) {
    try { await saasInit(); saasReady = true; console.log('SaaS prêt'); return }
    catch (e) {
      console.error(`Démarrage SaaS — tentative ${i}/${MAX} : ${e.message}`)
      if (i === MAX) break
      await new Promise(r => setTimeout(r, Math.min(30000, 2000 * i)))   // 2s, 4s, … plafonné à 30s
    }
  }
  console.error('SaaS non initialisé (base injoignable ?). Le service reste en ligne ; nouvelles tentatives toutes les 60 s.')
  const retry = setInterval(() => {
    saasInit()
      .then(() => { saasReady = true; clearInterval(retry); console.log('SaaS prêt (reprise automatique)') })
      .catch(e => console.error('Reprise SaaS : ' + e.message))
  }, 60000)
  retry.unref?.()
}
bootSaas()
