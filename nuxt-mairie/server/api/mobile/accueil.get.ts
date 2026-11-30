// server/api/mobile/accueil.get.ts — Écran d'accueil de l'application mobile
//
// Un seul appel renvoie les trois blocs de la page d'accueil : actualités,
// événements à venir et flash infos. Une requête au lieu de trois, ce qui
// compte sur un réseau mobile.
//
// L'application mobile passe par cette API et jamais par Strapi en direct :
// aucun jeton n'est embarqué dans l'APK, et elle profite du cache et de la
// réponse de secours quand Strapi est en veille.
//
//   GET /api/mobile/accueil
//   GET /api/mobile/accueil?actualites=8&evenements=5&flash=3
import { strapiHeaders, transformActualite, transformEvenement, transformFlashInfo } from '~/server/utils/strapi'
import { memoriser, reprendre } from '~/server/utils/secours'

// Version allégée d'une image Cloudinary : largeur bornée, format et qualité
// choisis par Cloudinary selon le terminal. Divise le poids par trois ou quatre.
// L'URL d'origine reste disponible pour l'affichage plein écran.
function imageMobile(url: string | null, largeur = 600): string | null {
  if (!url) return null
  const marqueur = '/upload/'
  const i = url.indexOf(marqueur)
  if (i === -1) return url // pas une URL Cloudinary : on ne touche à rien
  return url.slice(0, i + marqueur.length) + `w_${largeur},c_limit,f_auto,q_auto/` + url.slice(i + marqueur.length)
}

function entier(valeur: unknown, defaut: number, max: number): number {
  const n = Number(valeur)
  if (!Number.isFinite(n) || n < 1) return defaut
  return Math.min(Math.trunc(n), max)
}

export default defineCachedEventHandler(async (event) => {
  const config = useRuntimeConfig()
  const query  = getQuery(event)

  const nbActualites = entier(query.actualites, 5, 20)
  const nbEvenements = entier(query.evenements, 3, 20)
  const nbFlash      = entier(query.flash,      5, 10)

  const aujourdhui = new Date().toISOString().slice(0, 10)

  const appel = (chemin: string) =>
    $fetch<any>(`${config.strapiUrl}${chemin}`, { headers: strapiHeaders() })

  try {
    // --- Actualités : les plus récentes ---
    const pActualites = (() => {
      const p = new URLSearchParams()
      p.append('sort[0]', 'date_publication:desc')
      p.append('sort[1]', 'publishedAt:desc')
      p.append('pagination[pageSize]', String(nbActualites))
      p.append('populate[coverImage]', 'true')
      p.append('populate[categorie]',  'true')
      return appel(`/api/actualites?${p}`)
    })()

    // --- Événements à venir : ceux qui ne sont pas termines ---
    // Un evenement reste "a venir" tant que sa date de fin n'est pas passee ;
    // s'il n'a pas de date de fin, on se fie a sa date de debut.
    const evenementsAVenir = () => {
      const p = new URLSearchParams()
      p.append('filters[$or][0][dateFin][$gte]',   aujourdhui)
      p.append('filters[$or][1][dateDebut][$gte]', aujourdhui)
      p.append('sort[0]', 'dateDebut:asc')
      p.append('pagination[pageSize]', String(nbEvenements))
      p.append('populate', 'image')
      return appel(`/api/evenements?${p}`)
    }

    // Repli : les evenements les plus recents, du plus recent au plus ancien.
    // Sert quand l'agenda ne contient rien a venir, pour ne pas laisser une
    // section vide sur l'ecran d'accueil.
    const evenementsPasses = () => {
      const p = new URLSearchParams()
      p.append('sort[0]', 'dateDebut:desc')
      p.append('pagination[pageSize]', String(nbEvenements))
      p.append('populate', 'image')
      return appel(`/api/evenements?${p}`)
    }

    const pEvenements = evenementsAVenir()

    // --- Flash infos actives ---
    const pFlash = (() => {
      const p = new URLSearchParams()
      p.append('filters[actif][$eq]', 'true')
      p.append('sort[0]', 'publishedAt:desc')
      p.append('pagination[pageSize]', String(nbFlash))
      return appel(`/api/flash-infos?${p}`)
    })()

    const [rActualites, rEvenementsAVenir, rFlash] = await Promise.all([pActualites, pEvenements, pFlash])

    // Aucun evenement a venir : on retombe sur les plus recents, en le signalant
    // a l'application par le drapeau `evenementsPasses`.
    let rEvenements = rEvenementsAVenir
    let sontPasses  = false
    if (!(rEvenementsAVenir?.data ?? []).length) {
      rEvenements = await evenementsPasses()
      sontPasses  = true
    }

    const actualites = (rActualites?.data ?? []).map((item: any) => {
      const a = transformActualite(item, config.strapiUrl)
      return {
        id:        a.id,
        slug:      a.slug,
        titre:     a.title,
        resume:    a.excerpt,
        categorie: a.categoryLabel,
        couleur:   a.categoryColor,
        date:      a.date_publication ?? a.publishedAt,
        image:     imageMobile(a.coverImage),
        imageHD:   a.coverImage,
      }
    })

    const evenements = (rEvenements?.data ?? []).map((item: any) => {
      const e = transformEvenement(item, config.strapiUrl)
      return {
        id:        e.id,
        titre:     e.titre,
        resume:    e.description,
        lieu:      e.lieu,
        dateDebut: e.dateDebut,
        dateFin:   e.dateFin,
        heure:     e.heure,
        image:     imageMobile(e.image),
        imageHD:   e.image,
        passe:     sontPasses,
      }
    })

    const flashInfos = (rFlash?.data ?? []).map((item: any) => {
      const f = transformFlashInfo(item)
      return {
        id:      f.id,
        titre:   f.titre,
        contenu: f.contenu,
        type:    f.type,
        date:    f.datePublication,
      }
    })

    return memoriser(`api/mobile/accueil:${event.path}`, {
      actualites,
      evenements,
      // true quand l'agenda ne contient rien a venir et que la liste ci-dessus
      // est un repli sur les evenements recents.
      evenementsPasses: sontPasses && evenements.length > 0,
      flashInfos,
      genereLe: new Date().toISOString(),
    })
  }
  catch (err: any) {
    // Strapi indisponible : on ressert la derniere reponse valide plutot que
    // des listes vides, qui seraient mises en cache et figeraient l'ecran.
    return reprendre(`api/mobile/accueil:${event.path}`, err?.statusCode ?? err?.message)
  }
}, {
  maxAge: 300,
  swr: true,
  getKey: event => event.path,
  shouldBypassCache: () => import.meta.dev,
})
