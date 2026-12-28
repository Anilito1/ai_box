# Forum d'idées de l'AI Box (Worker Cloudflare + D1)

L'adresse en service est dans `src/shared/forumEndpoint.ts`. Le compte et la base (`account_id`, `database_id`) sont dans
`wrangler.local.toml`, copie locale de `wrangler.toml` ignorée par git : le dépôt n'en contient que le modèle.
Les commandes passent par le profil isolé `~/.cloudflare-profiles/ai-box`.

1. `npm ci`, puis `npm run cf:login` (une fois par poste) : connexion avec le compte qui héberge le forum, puis « Allow ».
2. `npm run deploy` : vérifie le compte (`--guard`), applique les migrations D1, déploie, pose les secrets qui manquent et vérifie l'URL.
   Le premier passage crée la base D1, écrit son id dans `wrangler.local.toml` et écrit l'URL dans `src/shared/forumEndpoint.ts`. Il refuse de continuer si le nom de la base ou du Worker est déjà pris sur le compte.
3. Nouvelle copie du dépôt, forum déjà en service : `npm run cf:setup -- --account <id> --database <id>` (les deux ids sont dans le tableau de bord Cloudflare).
4. Clé de modération : générée au premier passage, affichée une seule fois. Elle se colle dans l'app, Réglages › À propos. Pour la changer : `npm run cf:setup -- --rotate-admin-key`.

En local : `npm test` (D1 locale, quotas et accès concurrents), `npm run dev` avec IP_SALT et ADMIN_TOKEN_HASH dans `.dev.vars`.
