# GLOSSARY

Il vocabolario di dominio che il codice usa già. Serve a chi progetta e a chi rivede: se un concetto ha un nome qui, il codice dovrebbe usare quello. Termini aggiunti man mano che un passaggio di progettazione li rende espliciti.

## Breach family

Ciò che un chiamante deve riconoscere quando qualcosa è **finito**: `{ error, quota }`, dove `quota` è uno di `QUOTA_BREACH_KINDS` (`tokens`, `storage`, `cost`, `users`, `widgets`). È un insieme chiuso con un solo costruttore benedetto, `quotaBreach()`, e i tre carrier che lo trasportano — `QuotaError`, `AgencyError`, il verdetto di `assertWidgetCreateQuota` — sono tipizzati su di esso. Definizione: `packages/shared/src/schemas/quota.schema.ts`.

Non è la stessa cosa di [[#metered kind]]: la famiglia contiene anche i ceiling.

## Metered kind

I kind che una quota **misura** e che un preset o un tier può legare: `tokens`, `storage`, `cost` (`quotaKindSchema`). Distinti dalla breach family perché non tutto ciò che finisce viene misurato: un ceiling sull'ownership (`users`, `widgets`) è un conteggio, non un consumo. Tenere i due insiemi separati è deliberato — un preset non deve conoscere `widgets`.

## Ceiling

Un limite sull'**ownership** o sull'appartenenza — quanti utenti può avere un'organizzazione (`users`), quanti widget possiede un utente (`widgets`) — invece che su un consumo cumulativo. Un ceiling è fail-closed quando il valore è `NULL`: nessuna assegnazione significa nessuna creazione.

## Read model

La forma con cui una superficie legge lo stato di una quota (saldo, uso, sorgente del limite). Oggi ridichiarata in più punti sul client; il candidato di deepening aperto è un solo modulo che la possiede e la valida al suo bordo.
