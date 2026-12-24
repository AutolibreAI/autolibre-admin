# Resumen · tanda del 24/12/26

Rama `cambios-24-12`. Sin migraciones y sin pedidos nuevos al back.

`vite build` y `tsc --noEmit` sin errores, **355/355 tests** (311 antes). Nada estaba roto de antes.

**Qué miré y qué no.** No pude entrar al panel: pide login y no hay sesión. Vi las pantallas reales con **datos de
ejemplo** (ficha abierta y cerrada, tablero, listado, Contratados, WhatsApp, Financiación, Seguros y tarjetas de
reseñas) y leí producción con el código real para los números. El celular lo vi sólo en WhatsApp y Contratados. No vi
en pantalla las columnas de reseñas de los listados ni Alianzas, y ningún guardado se probó contra el backend.

## 1. Estado

| # | Punto | Estado | Detalle |
|---|---|---|---|
| 1 | Mensajes para copiar | Hecho | Última sección, plegada |
| 2 | Cerrar como duplicado | Hecho | Los dos botones juntos; el tablero sigue igual |
| 3 | Contratados | Hecho | Da 18, no 16: ver abajo |
| 4 | Chat de WhatsApp | Hecho | Probado con un link largo en escritorio, celular y panel flotante |
| 5 | «Editar datos» se traba | A medias | Corregí cuatro fallas que lo explican, pero no reproduje el reporte |
| 6 | Listado: qué hay que hacer | Hecho | Faltan los feriados móviles de 2027 |
| 7 | Reseñas | Hecho | El promedio da igual que la regla de la app |
| 8 | Financiación y Seguros | Hecho | 2 y 2 consultas |
| 9 | Alianzas: Asistir 24 | Hecho | |
| 10 | Ficha según el estado | Hecho | El orden nuevo se ve al volver a abrir el pedido |
| 11 | «Fue» sin taller | Hecho | Ficha y tablero |
| 12 | Sin responder | Hecho | Sobre lo ya cargado; muestra «N+» si hay más |

**Contratados: por qué 18.** Uso los mismos trabajos que Liquidaciones, que saca las cuentas internas por el dominio
del mail y no por el rol. AL-1259 y AL-1037 son de cuentas admin con otro dominio, así que entran. La pantalla los marca
y arriba dice «2 de cuentas admin». Hoy los 18 tienen taller, y hay 4 con lo pagado cargado ($ 1.595.000).

**Punto 5.** Ningún pedido real cae hoy en las validaciones que apagan «Guardar» (revisé 354). Lo que encontré leyendo
el código:
- Al guardar, el formulario quedaba bloqueado hasta 30 segundos mientras se reconocía la patente. Afecta a AL-1420, 1417,
  1382, 1379, 1374, 1370, 1359, 1342 y 1327.
- «180.000» en el monto se guardaba como 180, y «1.500.000» no dejaba guardar.
- Si vaciabas el vehículo, se volvía a llenar solo.
- «Guardar» apagado no decía por qué.

## 2. Contra qué corre tu entorno local

**⚠️ Contra PRODUCCIÓN.** Lo que guardes en local se guarda de verdad. Dos excepciones:
- **WhatsApp** en local usa datos de ejemplo: ahí podés escribir tranquilo.
- Falta `AUTOLIBRE_BACKEND_URL` en tu `.env`: elegir una propuesta o declarar «Fue» en local **falla**, salvo que
  tengas el backend levantado.

## 3. Qué testear

Los AL de ejemplo son de hoy y cambian con los días.

**Sólo miran**

1. `/leads/pedidos`: arriba está «Qué hay que hacer» con cantidades. Hoy: Cerrar 5, Insistir 3, Seguimiento 58, Sin
   acción 8. Tocá cada una y «Ordenar por acción».
2. Un chip de cada uno: Cerrar AL-1237 · Insistir AL-1380 · Seguimiento día 3 AL-1420, día 7 AL-1353, día 14 AL-1307 ·
   «Eligió» sin acción AL-1422. Pasá el mouse por el chip: dice el motivo. «Difieren» hoy no tiene ningún caso.
3. `/leads/pedidos?quoteView=tablero`: los mismos chips en las tarjetas, y las columnas de siempre.
4. Ficha **abierta**, AL-1420: orden de siempre, «Mensajes para copiar» última y plegada. En «Resultado y cierre», los
   dos botones a la vista.
5. Ficha **cerrada**, AL-1363: «Estado y resultado» justo debajo de los datos; Clasificación, Despacho y Propuestas
   plegadas; sin botón de duplicado.
6. `/leads/pedidos/contratados`: 18 contratados, 2 de cuentas admin, 0 sin taller. Probá las dos vistas, los filtros y el
   CSV.
7. Contra `/partners/liquidaciones`: allá tiene que haber 0 sin atribuir y 0 en disputa. En Contratados, filtrando por
   cobro: 2 cobrados (AL-1363 y 1334), 1 pendiente (AL-1038) y 1 sin fee por cabecera (AL-1259).
8. `/partners/listado` y `/partners/propuestas`: ordená por reseñas. Son 6 talleres con 5,0 y una reseña; el resto «—».
9. Ficha de Host Garage: tarjeta «Reseñas» con el link a AL-1334. En la ficha de un usuario calificado: «Lo que opinan
   los talleres».
10. `/leads/financiacion`: 2 consultas; CUIT y sexo aparecen recién al tocar «Ver CUIT y sexo». `/leads/seguros`: 2
    consultas arriba y las pólizas abajo.
11. `/alianzas`: Asistir 24 abre la planilla.
12. `/whatsapp` **en local** (datos de ejemplo): mandá un link larguísimo. Se corta en renglones y «Enviar» queda
    visible. Repetilo en celular y en el botón flotante. Tocá «Sin responder» en las dos pestañas.
13. ⚠️ `/whatsapp` **desplegado**: abrir un chat real lo marca como leído para todo el equipo.

**Llegan hasta el borde sin guardar**

14. ⚠️ «Fue» sin taller, desde la **ficha**: AL-1420 → «Cargar resultado y cerrar…» → «Fue». Tiene que preguntar «¿A qué
    taller fue?». Con «No sé» avisa que va a quedar sin taller. **Salí con «Cancelar».**
15. ⚠️ Lo mismo desde el **tablero**: arrastrá AL-1420 a «Cerrado», elegí «Fue» y salí con «Cancelar».
16. ⚠️ «Editar datos» en AL-1420: vaciá «Qué necesita». «Guardar» se apaga y dice el motivo. **Salí con «Cancelar».**

**Escriben en producción: sólo con un pedido de prueba tuyo**

17. ⚠️ `/leads/pedidos` → «Cargar pedido», con tu teléfono y «PRUEBA» en la descripción.
18. ⚠️ En ese pedido, «Editar datos» → monto `180.000` → Guardar. Se cierra enseguida y queda $ 180.000.
19. ⚠️ En ese pedido, «Cerrar como duplicado…» sin abrir el resultado → confirmar. Tiene que seguir viéndose «cerrado
    como duplicado». No se puede deshacer, pero no cuenta en ninguna métrica.

No cierres el de prueba como «Fue»: quedaría como trabajo confirmado en Liquidaciones y Contratados. Por eso el guardado
completo de «Fue» conviene mirarlo con el próximo caso real, ya desplegado.

## Correcciones después de probar

- Los botones del encabezado de Pedidos (Plan del día, Seguimiento, Resolución, Cierres y disputas, Contratados) llevan
  recuadro oscuro.
- La lista ya no tiene la columna «Propuestas»: repetía el chip de Estado.
- Un solo chip de propuestas, con color: sin propuestas rojo, 1 amarillo, 2 violeta, 3 verde. Un contacto directo sin
  propuestas dice «Abierto», sin rojo, y un cerrado sin propuestas sólo dice «Cerrado».
- «Hacer seguimiento»: día 3 violeta, día 7 amarillo, día 14 rojo.

## 4. Decidí solo

**Ficha**
- El botón principal conserva su texto: «Cargar resultado y cerrar…».
- «¿A qué taller fue?» pide una respuesta, y «No sé» vale. «De afuera» también queda en «Sin taller asignado», con el
  nombre en la nota.
- En un pedido ya cerrado el back no deja elegir la propuesta: si es de la red, se guarda como atribución.
- Arreglé el mismo problema del monto en «Cargar pedido».

**Listado**
- Un día hábil es un cambio de día, no 24 horas: lo del viernes a la tarde cumple 1 el lunes.
- Cuento los feriados turísticos; no cuento los religiosos ni los locales (10 y 11 de noviembre de 2026).
- Los días corren desde la primera propuesta activa, no desde una retirada.
- «Sin acción» cuenta sólo abiertos.
- Si el equipo cargó el resultado en nombre del cliente, la fuente dice «equipo».

**Contratados**
- Los que tienen rango de presupuesto se suman como rango («$ X a $ Y»).
- Un pagado de $0 es un dato: fue y no gastó.

**Otros**
- «Sin responder» y «Esperando a una persona» no se combinan.
- En Seguros, las consultas de la web van arriba de las pólizas.

## 5. Pedidos al back y migraciones

Ninguno.

## 6. Cosas raras que no toqué

- **Feriados 2027**: argentina.gob.ar todavía no los publicó. Cargué sólo los de fecha fija. Faltan Carnaval, Viernes
  Santo, los trasladables y los turísticos (`src/lib/business-days.ts`).
- Liquidaciones cuenta como trabajos los pedidos de cuentas admin (AL-1259 y AL-1037).
- «Marcar enviado» en Seguimiento guarda una sola fecha y no la pisa. Para que el chip se apague en el hito siguiente
  hay que desmarcar y volver a marcar.
- AL-1213: el presupuesto fue de $ 40.000 a $ 80.000 y figura pagado $ 400.000. Puede ser un cero de más.
- Hay dos proveedores parecidos, «Mecanica Hermanos Derudi» y «Mecánica Derudi», cada uno con un trabajo. Si son el
  mismo, los dos salieron gratis como primer trabajo.

## 7. Commit sugerido

```
feat(pedidos): Contratados, acciones en el listado y taller al cerrar

Suma la pantalla Contratados, el chip de qué hacer con cada pedido, la
pregunta del taller al cerrar como «Fue» y el orden de la ficha según el
estado. Agrega reseñas, consultas de financiación y seguros y «Sin
responder» en WhatsApp. Corrige el chat que se salía de la pantalla y
los bloqueos de «Editar datos».
```
