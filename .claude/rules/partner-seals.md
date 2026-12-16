# Sellos de partners (`/partners/sellos` y la tarjeta «Sellos» de la ficha)

Alcance: `src/lib/partner-seals.ts`, `src/server/partner-seals.repo.ts`, `src/fn/partner-seals.ts`,
`src/components/SealCodeGenerator.tsx`, `src/components/PartnerSeals.tsx`,
`src/routes/_authed/partners.sellos.tsx`, `generateSealCodes` de `src/server/backend.ts`,
`tests/partner-seals.test.ts`. Real desde el 2026-12-16 (AUT-149); antes era un mock.

## Qué es

Migración **0178** del backend: `seals` (hoy uno, «Equipado por Autodiagnóstico», prefijo `ADX`),
`seal_codes` (un solo uso, `ADX-XXXX-XXXX`) y `partner_seals` (quién lo tiene, uno por partner y
sello). El taller carga el código al registrarse (queda reservado hasta que se aprueba la solicitud)
o lo canjea desde su perfil.

## Lee por SQL, escribe SÓLO por HTTP

- **Lectura** con guard (`partnerSealsAvailability`: `to_regclass` de las tres tablas + las columnas
  que se leen). Sin la 0178, la pantalla y la ficha dicen qué falta. Columna nueva en un SELECT = se
  suma a `READ_COLUMNS` el mismo día.
- **Escritura**: `POST /admin/seal-codes` `{ sealSlug, quantity 1..1000 }` (`AdminGuard`; un campo de
  más es 400). Ningún `INSERT`/`UPDATE` a esas tablas desde acá.
- **No hay** otorgar, quitar, vencer, crear sellos ni anular códigos: el backend no tiene cómo. La UI
  no lo ofrece ni lo promete. El importador de CSV de redes se sacó: es «Sellos completos con
  filtro», en pausa.

## El estado se deriva en SQL, en este orden

`SEAL_CODE_STATE_SQL`, una sola definición para la lista, el filtro y el resumen:

1. `redeemed_at` → canjeado (un canjeado por el registro TAMBIÉN tiene `reserved_at`).
2. `reserved_at` y la solicitud en `discarded` → consumido. **No se libera nunca.** Si la solicitud
   deja de estar descartada, vuelve a leerse como reservado.
3. `reserved_at` → reservado. 4. Si no, libre.

`GET /admin/seal-codes/:slug` del backend no distingue el 2: por eso se lee por SQL. Los cuatro
suman el total. «Talleres con el sello» es OTRO número (`partner_seals`) y puede no coincidir con los
canjeados.

## Origen

Con `reserved_by_application_id`, vino por el registro; si no, desde el perfil. En los del registro
`redeemed_by_user_id` es siempre NULL porque los canjea la aprobación: **no es «usuario borrado»**
(`redeemedByLabel`).

## Generar no es idempotente

Repetir el POST crea otra tanda y los códigos no se anulan. `readableSealCodesError` dice "seguro que
no se creó" sólo para los rechazos que reconoce; **todo lo demás es incierto** (5xx, timeout, conexión
cortada, 2xx ilegible, error desconocido). Un error nuevo cae del lado seguro. Ahí la UI relee la
lista, muestra el total de antes y el de ahora, y no ofrece «Reintentar»: hay que tocar «Ya revisé la
lista». `BACKEND_UNREACHABLE` sale sólo si la request no llegó a salir (`NEVER_SENT_CODES`).

## Los códigos son al portador

Nunca en un log, en un mensaje de error ni en la URL al generarlos. A diferencia de los de reclamo
(0144), la base los guarda en claro y **se pueden volver a ver**: no copies el aviso «no se vuelve a
ver».

## Lista y CSV

- Más nuevos primero, desempate por `code` (una tanda comparte `created_at`).
- 500 en pantalla, con aviso si hay más. El CSV pide tandas de 2000 avanzando por `code` hasta el
  final y recién ahí baja el archivo; si una falla, no baja nada.
- La búsqueda normaliza igual que `SealCode` del backend (sin guiones ni espacios, en mayúsculas) y
  usa `position`, no `like`.
- Search params: `sealSlug`, `sealCodeStatus`, `q`.

## Cómo se verificó

`pnpm typecheck`, `pnpm test`, y dos probes fuera del repo: el repo real contra PGlite con el DDL real
de la 0178 (estados, orden, resumen, búsqueda, CSV, sin tablas) y `generateSealCodes` contra un HTTP
local (201, 400, 403, 404, 5xx, conexión cortada, backend apagado). **Sin verificar**: el recorrido en
el navegador y contra el backend real.
