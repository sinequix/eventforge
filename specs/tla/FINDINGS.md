# Verificación de máquinas de estado con TLA+

Revisión del árbol [`64de462`](https://github.com/sinequix/eventforge/commit/64de462b667daafd536c8e1fa2e9bc27b9f222a8) (`master`). Las citas de línea apuntan a ese commit: [`index.ts`](https://github.com/sinequix/eventforge/blob/64de462b667daafd536c8e1fa2e9bc27b9f222a8/apps/cloudflare/src/index.ts), [`auth.ts`](https://github.com/sinequix/eventforge/blob/64de462b667daafd536c8e1fa2e9bc27b9f222a8/apps/cloudflare/src/auth.ts), [`passwords.ts`](https://github.com/sinequix/eventforge/blob/64de462b667daafd536c8e1fa2e9bc27b9f222a8/apps/cloudflare/src/passwords.ts). Las specs las comprobó [everystate](https://github.com/mattzcarey/everystate) 0.4.2, un model checker de TLA+ sin Java. No se modificó código de producto.

El repositorio es público y este PR no corrige los bugs. Mergearlo publica la descripción. Conviene aplicar los arreglos propuestos antes, o no mergear el documento mientras sigan abiertos.

El checker explora el modelo, no el binario. `traces/replay-sql.mjs` ejecuta el SQL del repositorio, en el orden del contraejemplo, sobre SQLite local. No es una carrera observada en D1 ni en un Worker: el ingress hospedado sigue cerrado y no se tocó ninguna base real. Sirve para ver que esas sentencias, encadenadas así, dejan el estado que el modelo marca como malo. `everystate conform` contrasta esa traza con la spec. Las trazas commiteadas salen de ese script; si el script o la spec cambian, hay que volver a generarlo y a correr `conform`. No hay un job de CI que lo haga.

## Máquinas de estado implícitas

| Máquina                  | Dónde                                                                                                                                    | Qué promete el código                                                                                                                                                                                              |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Entrega hospedada        | `apps/cloudflare/src/index.ts` (`publishOutbox`, `quarantine`, `reconcileDeliveries`, `queue`) y `packages/core/src/durable-delivery.ts` | `accepted → queued → processing → completed`, o `retrying`, o `quarantined`. La cuarentena escribe `delivery_dlq` y no debe deshacerse. El uso facturable es una fila por entrega (`0002_durable_deliveries.sql`). |
| Bloqueo de login         | `apps/cloudflare/src/auth.ts` (`signInWithPassword`) y `apps/cloudflare/src/passwords.ts` (`lockStateFor`, `nextFailureState`)           | Ocho fallos en una hora fijan `locked_until` 15 minutos. El comentario de `signInWithPassword` dice que una cuenta inexistente paga el mismo PBKDF2.                                                               |
| Jobs de Postgres         | `apps/control-plane/src/postgres-store.ts` (`claimJob`, `completeJob`, `failJob`)                                                        | `pending → processing → completed`, o de vuelta a `pending`, o `dead_letter`. `complete`/`fail` exigen `worker_id`.                                                                                                |
| Aprobación de acciones   | `packages/core/src/store.ts` (`decideAction`)                                                                                            | `pending → approved \| rejected \| expired`, con versión esperada.                                                                                                                                                 |
| Replay                   | `packages/core/src/replay-audit.ts`                                                                                                      | `active \| pending_approval \| failed \| approved`, con una segunda lectura después del `await` de la guarda.                                                                                                      |
| Autoridad de sesión      | `apps/cloudflare/src/session-authority.ts`                                                                                               | Alta, validación, `blocked` / epoch, cuarentena de esquema.                                                                                                                                                        |
| Sincronización de estado | `apps/control-plane/src/state-sync.ts`                                                                                                   | Cola coalescida por registro, spool y reintento.                                                                                                                                                                   |
| Notificaciones           | `apps/control-plane/src/notify.ts`                                                                                                       | Reintentos con el mismo id de entrega.                                                                                                                                                                             |
| Relay local              | `apps/control-plane/src/local-relay.ts`                                                                                                  | `stopped → starting → ready \| failed`, y `close`.                                                                                                                                                                 |
| Túnel gestionado         | `apps/control-plane/src/managed-tunnel.ts`                                                                                               | Buscar túnel por nombre y crearlo si no está.                                                                                                                                                                      |
| Entitlement de billing   | `packages/core/src/billing.ts` (`selectCurrentEntitlement`, `billingDecision`)                                                           | El evento de proveedor más reciente gana; a igualdad de tiempo, gana la precedencia.                                                                                                                               |
| Reserva de reacciones    | `packages/core/src/reaction-worker.ts` (`reserveReaction`)                                                                               | Función pura. El comentario exige que la transacción que consume cupo sea atómica.                                                                                                                                 |

## Qué se modeló

Se modelaron las dos máquinas en las que una carrera rompe una promesa que el propio código escribe.

- `Delivery.tla`. Una entrega, un consumidor (`w1`), un mensaje duplicado, la suspensión ocurre una sola vez. `Fenced = FALSE` es el `UPDATE` de `completed` tal como está. `DeliveryFenced.cfg` añade el predicado del lease.
- `LoginLockout.tla`. Dos sondas, cada una falla una vez, `Threshold = 2`. En producción el umbral es 8 (`MAX_FAILED_ATTEMPTS`); la escritura es la misma. `Atomic = FALSE` es el `UPDATE` absoluto. `LoginLockoutAtomic.cfg` incrementa la fila en el `UPDATE`.

`CHECK_DEADLOCK FALSE` en las cuatro configuraciones: parar (entrega terminada, o las dos sondas ya escribieron) es un final válido.

Comandos, desde la raíz del repo, con everystate en el `PATH`:

```sh
everystate specs/tla/Delivery.tla
everystate -config specs/tla/DeliveryFenced.cfg specs/tla/Delivery.tla
everystate specs/tla/LoginLockout.tla
everystate -config specs/tla/LoginLockoutAtomic.cfg specs/tla/LoginLockout.tla
node --experimental-sqlite specs/tla/traces/replay-sql.mjs
everystate conform -trace specs/tla/traces/delivery-code.jsonl specs/tla/Delivery.tla
everystate conform -trace specs/tla/traces/delivery-code.jsonl -config specs/tla/DeliveryFenced.cfg specs/tla/Delivery.tla
everystate conform -trace specs/tla/traces/delivery-fenced.jsonl -config specs/tla/DeliveryFenced.cfg specs/tla/Delivery.tla
everystate conform -trace specs/tla/traces/delivery-fenced.jsonl specs/tla/Delivery.tla
everystate conform -trace specs/tla/traces/login-code.jsonl specs/tla/LoginLockout.tla
everystate conform -trace specs/tla/traces/login-code.jsonl -config specs/tla/LoginLockoutAtomic.cfg specs/tla/LoginLockout.tla
everystate conform -trace specs/tla/traces/login-atomic.jsonl -config specs/tla/LoginLockoutAtomic.cfg specs/tla/LoginLockout.tla
everystate conform -trace specs/tla/traces/login-atomic.jsonl specs/tla/LoginLockout.tla
```

Resultados de esta revisión:

| Corrida                               | Estados distintos                          | Resultado                                    |
| ------------------------------------- | ------------------------------------------ | -------------------------------------------- |
| `Delivery.tla` (`Fenced = FALSE`)     | 39 al parar en la violación; profundidad 8 | invariante `QuarantineIsTerminal`, salida 12 |
| `DeliveryFenced.cfg`                  | 40, grafo completo, profundidad 9          | pasa, salida 0                               |
| `LoginLockout.tla` (`Atomic = FALSE`) | 12, profundidad 5                          | invariante `Lockout`, salida 12              |
| `LoginLockoutAtomic.cfg`              | 13, grafo completo, profundidad 5          | pasa, salida 0                               |

La config que falla es el código. La otra es la variante reparada, para comprobar que el invariante se puede satisfacer y que el checker no falla siempre. `conform` de la traza SQL del código contra la spec reparada sale 20 (el paso existe, pero no produce los valores observados). `conform` de esa misma traza contra la spec del código sale 12: el comportamiento registrado rompe el invariante.

## Bugs confirmados

### 1. Una entrega en cuarentena vuelve a `completed` y se factura — severidad alta

`QuarantineIsTerminal` dice: si existe fila en `delivery_dlq`, el estado sigue siendo `quarantined` y `usage = 0`. El modelo del código la rompe. La spec con el `UPDATE` acotado al lease la cumple en todo el grafo (40 estados).

Traza más corta (acciones del modelo, en el orden que imprime everystate):

1. `PublishDuplicate`. `publishOutbox` hace `INGEST_QUEUE.send` y solo después marca `published_at` ([`index.ts` 232-241](https://github.com/sinequix/eventforge/blob/64de462b667daafd536c8e1fa2e9bc27b9f222a8/apps/cloudflare/src/index.ts#L232-L241)). Un cron solapado o un fallo entre el envío y el `batch` deja dos mensajes de la misma entrega.
2. `ObserveActive(w1)`. El primer consumidor lee la instalación `active` y sigue ([`index.ts` 586-605](https://github.com/sinequix/eventforge/blob/64de462b667daafd536c8e1fa2e9bc27b9f222a8/apps/cloudflare/src/index.ts#L586-L605)). El `SELECT` de la entrega es un `await` posterior.
3. `Suspend`. La instalación pasa a `suspended` en ese hueco.
4. `Claim(w1)`. El `UPDATE` de claim no vuelve a leer la instalación ([`index.ts` 638-650](https://github.com/sinequix/eventforge/blob/64de462b667daafd536c8e1fa2e9bc27b9f222a8/apps/cloudflare/src/index.ts#L638-L650)). La fila queda `processing` con lease.
5. `QuarantineDuplicate`. El segundo mensaje ve la instalación inactiva y llama a `quarantine` sin tomar el lease ([`index.ts` 596-603](https://github.com/sinequix/eventforge/blob/64de462b667daafd536c8e1fa2e9bc27b9f222a8/apps/cloudflare/src/index.ts#L596-L603)). El `UPDATE` acepta una fila `processing` ([`index.ts` 322](https://github.com/sinequix/eventforge/blob/64de462b667daafd536c8e1fa2e9bc27b9f222a8/apps/cloudflare/src/index.ts#L322): excluye `completed`, `quarantined` y `rejected`, no `processing`) e inserta `delivery_dlq`.
6. `PassHead(w1)`. `PAYLOADS.head` ya iba en curso. Nada de eso mira el lease.
7. `Commit(w1)`. El `batch` pone `status = 'completed'` e inserta `delivery_usage_records` con un `WHERE` que solo pide id y workspace ([`index.ts` 678-691](https://github.com/sinequix/eventforge/blob/64de462b667daafd536c8e1fa2e9bc27b9f222a8/apps/cloudflare/src/index.ts#L678-L691)).

Estado final del modelo: `status = "completed"`, `dlq = TRUE`, `usage = 1`, `suspended = TRUE`.

El SQL del repositorio, ejecutado en ese orden sobre SQLite, deja la misma fila: `changes()` del `UPDATE` de completed es 1, `deliveries.status` es `completed`, hay 1 fila en `delivery_dlq` y 1 en `delivery_usage_records`. La traza está en `traces/delivery-code.jsonl`. `conform` contra `Delivery.cfg` sale 12 en la línea 8. Contra `DeliveryFenced.cfg` sale 20: el `Commit` del modelo reparado deja `quarantined` y `usage = 0`, que es lo que también hace el `UPDATE ... AND status = 'processing'` en `traces/replay-sql.mjs` (`commitChanges = 0`).

Eso es el código, no un hueco del modelo. El claim sí está condicionado; el cierre no. La clave de idempotencia evita una segunda fila de uso si dos cierres ganan, así que esto no es un doble cobro. Es un cobro de una entrega que la cuarentena ya había sacado del flujo, con la fila de DLQ todavía puesta. El comentario de la migración dice que `delivery_usage_records` es la única fuente facturable hospedada.

Arreglo propuesto, sin aplicar:

- El `UPDATE` a `completed` debe exigir `status = 'processing'` y el `lease_expires_at` que escribió este consumidor.
- El `INSERT` de `delivery_outcomes` y `delivery_usage_records` tiene que ser un `INSERT ... SELECT` con el mismo predicado, en el mismo `batch`. En D1 un `UPDATE` de 0 filas no cancela los `INSERT` siguientes.
- El `UPDATE` a `retrying` del `catch` ([`index.ts` 713-723](https://github.com/sinequix/eventforge/blob/64de462b667daafd536c8e1fa2e9bc27b9f222a8/apps/cloudflare/src/index.ts#L713-L723)) tiene el mismo `WHERE` abierto. Hoy los `throw` de este handler son `payload_unavailable`, `payload_corrupt` o `internal_error`, y esos pasan por `quarantine()`, que sí respeta `completed`. El `UPDATE` de `retrying` solo corre si `error.message` es exactamente una razón reintentable (`timeout`, `rate_limited`, `upstream_unavailable`, `workspace_suspended`). No hay un `throw` así en este archivo; queda como el mismo predicado ausente, no como un segundo bug ya disparado.

### 2. Los fallos de login concurrentes no avanzan el contador — severidad alta

`Lockout` dice: si `actual >= Threshold`, la cuenta está bloqueada. Con la escritura del código, dos sondas que leen `failed_count = 0` terminan en `stored = 1`, `actual = 2`, `locked = FALSE`. La spec atómica recorre los 13 estados y cumple el invariante.

El código hace el cálculo fuera de la base:

- `signInWithPassword` lee `failed_count` ([`auth.ts` 428-438](https://github.com/sinequix/eventforge/blob/64de462b667daafd536c8e1fa2e9bc27b9f222a8/apps/cloudflare/src/auth.ts#L428-L438)).
- `nextFailureState` suma 1 a esa copia ([`passwords.ts` 130-145](https://github.com/sinequix/eventforge/blob/64de462b667daafd536c8e1fa2e9bc27b9f222a8/apps/cloudflare/src/passwords.ts#L130-L145)).
- El `INSERT ... ON CONFLICT DO UPDATE` escribe `failed_count = excluded.failed_count` ([`auth.ts` 465-474](https://github.com/sinequix/eventforge/blob/64de462b667daafd536c8e1fa2e9bc27b9f222a8/apps/cloudflare/src/auth.ts#L465-L474)), no `identity_login_attempts.failed_count + 1`.

Entre el `SELECT` y el `INSERT` está `verifyPassword`, que es un `await`. Otra petición lee la misma fila y las dos escriben el mismo entero. Con ocho peticiones paralelas sobre la misma lectura, el contador se queda en 1 y `locked_until` no se pone: el tope de 8 no llega a evaluarse sobre los intentos reales. Hace falta la contraseña; el fallo es el control que debía frenar la adivinación, no un bypass de la credencial.

La traza SQL está en `traces/login-code.jsonl` (umbral 2, la cota del modelo; el texto del `UPSERT` es el de `auth.ts`). `conform` contra `LoginLockout.cfg` sale 12 en la línea 5. Contra `LoginLockoutAtomic.cfg` sale 20, porque el segundo `Finish` debería dejar `stored = 2` y `locked = TRUE`. Ese segundo SQL, con `failed_count = identity_login_attempts.failed_count + 1`, sí bloquea (`traces/login-atomic.jsonl`, `conform` salida 0).

Arreglo propuesto, sin aplicar: mover el incremento, la ventana de una hora y el cálculo de `locked_until` a un solo `UPDATE` (y un `INSERT` si no hay fila). La suma en JavaScript sobre un `SELECT` anterior no se puede salvar con aislamiento de D1, porque cada sentencia ya commitea y el valor escrito es el de la copia vieja.

El `CASE ... ELSE NULL` de `traces/replay-sql.mjs` (rama no absoluta) no es ese arreglo. En esta traza la tabla empieza vacía y solo hace falta distinguir el contador. Copiado tal cual, un `ELSE NULL` borraría un `locked_until` ya puesto y no reiniciaría la ventana de `nextFailureState`. El `UPDATE` de producción tiene que conservar un bloqueo vigente y aplicar la ventana en la misma sentencia.

### 3. El señuelo de PBKDF2 no se ejecuta — severidad media

No sale del model checker. Está en el mismo flujo, y el comentario y el código se contradicen. Se confirmó llamando a `verifyPassword` en Node 22, no en workerd.

`signInWithPassword` construye una fila señuelo de 210.000 iteraciones para que una cuenta sin contraseña tarde lo mismo ([`auth.ts` 452-460](https://github.com/sinequix/eventforge/blob/64de462b667daafd536c8e1fa2e9bc27b9f222a8/apps/cloudflare/src/auth.ts#L452-L460)). `verifyPassword` vuelve `false` antes de `derive` si `iterations > PBKDF2_MAX_ITERATIONS` (100.000) ([`passwords.ts` 96-101](https://github.com/sinequix/eventforge/blob/64de462b667daafd536c8e1fa2e9bc27b9f222a8/apps/cloudflare/src/passwords.ts#L96-L101)). El señuelo toma esa salida. Una cuenta real, hasheada con `PBKDF2_ITERATIONS`, sí deriva.

Medición local de esa función, una llamada cada vez, WebCrypto de Node: la fila señuelo de 210.000 iteraciones devolvió `false` en 0 ms; un registro de 100.000 iteraciones con la contraseña incorrecta devolvió `false` en 13,9 ms, y el mismo registro forzado al tope de la plataforma en 13,4 ms. El hueco es la salida temprana, no el coste de PBKDF2. No es un tiempo de Worker. La respuesta HTTP de `signInWithPassword` sigue siendo `invalid_credentials` en ambos casos. El captcha está delante del endpoint (`captchaRequired`); encarece la sonda y no la cierra.

Arreglo propuesto, sin aplicar: señuelo con `PBKDF2_ITERATIONS` y un hash precalculado de una clave ficticia, de forma que `derive` y `constantTimeEqual` corran. No subir `PBKDF2_ITERATIONS`: workerd rechaza más de 100.000 y el test de `passwords.test.ts` existe para que eso no vuelva a ser un 500 en cada login.

## Falsos positivos que se descartaron

- Doble cobro de una entrega completada dos veces. `delivery_usage_records` tiene `UNIQUE (workspace_id, idempotency_key)` y la clave es `delivery:{workspace}:{delivery}`. El modelo no afirma `usage > 1`. El bug 1 es facturar una entrega ya en cuarentena.
- `completeJob` / `failJob` pierden el lease y aplican el efecto dos veces. El `UPDATE` exige `worker_id`, así que el segundo cierre no cambia la fila. El comentario dice que el trabajo del agente va fuera de la transacción, pero en este repo nadie llama a `claimJob` fuera del test. Inventar un efecto exactamente-una-vez sería un hueco del modelo.
- `decideAction` acepta dos aprobaciones. En un proceso de Node el tramo entre la lectura y la escritura no tiene `await`. El segundo ve `status !== "pending"` y devuelve conflicto.
- `createReplay` / `approvePending` pierden la guarda durante el `await`. Vuelven a leer el intento después de `validateGuard` y rechazan si el estado cambió.
- `SessionAuthority.validate` devuelve éxito después de un `revoke` concurrente. Los métodos no tienen `await` y el storage del Durable Object no intercala ese tramo.
- `CloudflareStateSync` trunca el spool y pierde una escritura recién encolada. El `truncate` está en el mismo turno que el `while`, sin `await` entre medias. Un `enqueue` no entra ahí.
- Los reintentos de `WebhookNotifier` entregan dos veces. El id de entrega es estable en todos los intentos; el receptor puede deduplicar. Perder la respuesta y reintentar es el contrato.
- `close()` del relay deja el túnel vivo. La ventana entre «`closed` era falso» y «`this.active = await pending`» no cede el event loop: el callback no hace `await` cuando el controlador sigue abierto, y el `close()` de otra petición no corre hasta el siguiente turno de I/O.
- `selectCurrentEntitlement` deja pasar un `active` posterior a un `disputed`. Los tests de `billing.test.ts` fijan «gana el `providerCreatedAt` más reciente». No es una promesa rota.
- `HostedIdentityService.slowHash` usa 210.000 iteraciones y en workerd lanzaría. Solo lo construyen los tests de `identity.test.ts`. El comentario de la clase dice que es una implementación de prueba.
- `reserveReaction` deja usar dos veces la misma aprobación. Es una función pura: no marca `used`. No hay un llamador en el repo que consuma el cupo. El comentario ya pide esa transacción; no hay una carrera implementada que contar.

## Qué queda fuera del modelo

Un pase de `DeliveryFenced.cfg` o `LoginLockoutAtomic.cfg` cubre esas cotas, no el Worker entero. No están el reloj de 60 s del lease, `reconcileDeliveries`, el tope de 8 intentos de entrega ni la ventana de una hora del login. El bug de la cuarentena no necesita que expire el lease: el segundo mensaje llama a `quarantine` en cuanto ve la instalación inactiva. El bug del contador no depende de que el umbral sea 2 o 8.

No se añadió CI, no se cambió el esquema y no se abrió el ingress.
