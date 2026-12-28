# Flota Control: módulos

Sistema interno para una microempresa que renta coches a conductores de plataformas con **cobro semanal**. Junta dos cosas: la parte de rentera (rentas y cobranza) y la parte de agencia (historial del coche, mantenimiento e inspecciones con fotos).

Este documento explica qué hace cada módulo y qué reglas sigue. Cada sección coincide con una pantalla de la app.

## 1. Usuarios y acceso

**Para qué sirve:** que solo el personal interno (unas 5 personas) entre al sistema y que cada quien vea lo que le corresponde.

**Qué hace**
- Inicio de sesión con correo y contraseña.
- Dos roles: **superadmin** (todo, siempre) y **admin**, que tiene solo los permisos que se le marquen.
- **Permisos por módulo**: cada módulo se da *sin acceso*, para *ver* o para *editar*, y algunos tienen acciones especiales.
- **Plantillas de permisos** (Operador, Consulta, Contabilidad, Administrador y las que se creen): al dar de alta o editar a alguien se elige una y luego se ajusta módulo por módulo. La plantilla se copia: cambiarla después no cambia a quienes ya la usaron.
- Alta de usuarios desde la app (nombre, correo, contraseña inicial y permisos), cambio de contraseña y activar o desactivar cuentas.
- Todo lo que se hace queda en la **bitácora de cambios** (ver el módulo 12).

**Permisos**

| Módulo | Ver | Editar | Acciones especiales |
|---|---|---|---|
| Flota | Lista de coches, su expediente y sus pólizas de seguro | Alta, edición y mandar a taller | Dar de baja o reactivar · Seguros (registrar, renovar y cancelar pólizas) |
| Conductores | Expediente, documentos y referencias | Alta, edición y documentos | Lista negra |
| Rentas | Rentas con tarifa y depósito | Iniciar, pausar y finalizar rentas, resolver el depósito | Cambiar tarifa y depósito de una renta activa |
| Cobranza | Cargos, pagos y saldos | Registrar pagos, cargos extra y generar las semanas | Cancelar pagos · Corregir o cancelar cargos |
| Mantenimiento | Servicios, llantas, km y alertas | Registrar servicios, llantas y lecturas de km | Catálogo de tipos de servicio · Corregir una lectura de km |
| Incidentes | Incidentes con costo y fotos | Registrar, editar, cerrar y reabrir | |
| Inspecciones | Inspecciones y galería | Registrar inspecciones con fotos | |
| Finanzas | Estado de resultados, rentabilidad, gastos y precio de compra | Capturar, editar y cancelar gastos, y el precio de compra | |
| Orión GPS | Mapa, estado de cada equipo, rutas y avisos de ruta | | Atender avisos de ruta |
| Bitácora | Quién hizo cada cambio (con los valores de todos los módulos) | | |
| Usuarios | Usuarios y plantillas | Alta, permisos, contraseñas y plantillas | |

Editar incluye ver, y cada acción especial incluye editar: al marcar una, la app (y la base) agrega lo que requiere.

**Lo que ve todo el personal activo**, sin permisos: el dashboard (con las tarjetas de los módulos que tiene), la documentación y los datos básicos que usan todos los módulos: coches (sin precio de compra), conductores, kilometraje, catálogos y qué coche tiene cada conductor (sin tarifa ni depósito). Las tarifas, los saldos, los pagos y las finanzas solo los ve quien tiene el permiso de ese módulo.

**Nada se borra:** lo capturado mal se corrige o se cancela con motivo (pagos, cargos, gastos, pólizas y lecturas de km), y lo que ya no se usa se desactiva (usuarios, plantillas y tipos de servicio). Todo queda en la bitácora.

Reglas: nadie otorga un permiso que no tiene (ni lo pone en una plantilla), nadie cambia sus propios permisos ni se desactiva, y solo un superadmin nombra o toca a otro superadmin.

---

## 2. Flota (vehículos)

**Para qué sirve:** tener el expediente completo de cada coche.

**Qué hace**
- Alta y edición: marca, modelo, año, placas, color, VIN o serie, kilometraje actual y notas.
- Estado: **disponible**, **rentado** o **en taller**.
  - "Rentado" no se elige a mano: lo pone y lo quita el módulo de Rentas.
  - "En taller" saca el coche de la lista de coches que se pueden rentar.
- Vista de detalle con pestañas.
  - *Resumen*: renta actual, estado del mantenimiento, km capturado junto al km de Orión, mapa con su ubicación y datos del coche.
  - *Historial*: la historia del vehículo en una sola línea de tiempo (rentas, devoluciones, servicios, incidentes e inspecciones).
  - *Kilometraje*, *Seguro*, *Mantenimiento y llantas*, *Incidentes* e *Inspecciones*.
- **Precio de compra**: solo lo ve y lo captura quien tiene el permiso de Finanzas.
- **Rentabilidad** (permiso Finanzas · ver): ingresos, costos, utilidad acumulada, ocupación y qué porcentaje de su precio de compra ya recuperó. Ver el módulo 11.
- Llantas actuales por posición, con marca, año DOT y km de instalación. Se registran con un servicio de "Cambio de llantas"; las que se quitan quedan en el historial como retiradas.

### 2.1 Seguros

**Para qué sirve:** que ningún coche ande sin seguro y tener a la mano la póliza cuando hay un siniestro.

**Qué hace**
- Cada coche tiene sus **pólizas**: aseguradora, número, cobertura (amplia, limitada, responsabilidad civil u otra), vigencia, teléfono de siniestros, notas y el **archivo de la póliza** (PDF o foto, hasta 10 MB). El archivo se puede subir después.
- **Renovar** crea una póliza nueva con los datos de la anterior y la vigencia del año siguiente; la anterior se queda en el historial del coche.
- La pantalla **Seguros** (menú) lista toda la flota con lo urgente primero: vencidos, sin póliza, por vencer y vigentes. Se filtra, se busca y se exporta a Excel.
- En el expediente del coche, la pestaña *Seguro* muestra la póliza vigente y el historial de pólizas, y el *Resumen* dice si está vigente.
- Al registrar una póliza, quien tiene el permiso de Finanzas (editar) puede capturar en el mismo paso lo que costó y quién lo autorizó: se guarda como gasto de seguro ligado a la póliza.

**Avisos (dashboard)**
- **Por vencer**: 30 días antes del último día de vigencia, si no hay una renovación registrada que empiece a más tardar al día siguiente.
- **Vencido**: el coche ya no tiene póliza vigente (aviso rojo; dice si además está rentado).
- **Sin póliza**: coches a los que nunca se les registró una.
- Al **rentar** un coche sin seguro vigente o por vencer, el formulario lo avisa, pero deja rentar.

**Reglas**
- Los datos de la póliza los ve todo el personal (sirven para reportar un siniestro); lo que costó, solo quien ve Finanzas.
- Registrar, editar, renovar y cancelar pide el permiso *Flota · Seguros*.
- Las pólizas no se borran: una capturada por error se **cancela con motivo** y deja de contar. Su gasto, si tiene, se corrige o se cancela en Finanzas.

---

## 3. Conductores

**Para qué sirve:** el expediente de cada conductor y el filtro de a quién se le presta un coche.

**Qué hace**
- Contacto: nombre, teléfono o WhatsApp, correo y domicilio.
- Licencia: número y vigencia, con aviso si está vencida, vence en menos de 30 días o no tiene vigencia capturada. La lista se filtra por "Licencia por revisar".
- Documentos:
  - **Obligatorios al dar de alta:** INE, licencia y comprobante de domicilio (foto o PDF), y 2 referencias familiares con nombre y teléfono.
  - Después, desde el expediente: carta de no antecedentes penales y el documento de referencias. Cualquier documento se puede reemplazar.
  - A los conductores que se dieron de alta antes de pedirlos, la app les avisa lo que falta al rentarles (no lo impide).
- **Lista negra propia** (permiso Conductores · lista negra): se agrega o se quita a alguien con motivo, y queda en la bitácora.
  - A quien está en la lista negra no se le puede rentar: la base lo rechaza.
  - Al dar de alta a alguien, la app avisa si su CURP, teléfono, licencia o nombre coinciden con alguien de la lista negra.
  - Por ahora es solo la lista propia; no hay consulta externa (PLD).
- **Dónde duerme el coche:** su casa se marca en el mapa (clic, coordenadas, liga de Google Maps o la ubicación del teléfono si alguien lo visita) y la app comprueba con el GPS que ahí pase las noches.
  - Cada noche se guarda la **parada más larga entre las 22:00 y las 08:00** de cada coche rentado. Se cuenta "en su casa" a 300 m o menos, con al menos 3 horas estacionado.
  - Con las últimas 7 noches: **Sí duerme ahí** (3 o más en su casa y no menos que fuera), **No duerme ahí** (2 o más fuera y la mayoría) o **Por comprobar**.
  - Si cambia el domicilio, la casa se borra del mapa y hay que volver a ubicarla. Quién la ubicó y cuándo queda en la bitácora.
  - Al rentarle a alguien sin casa ubicada, o que no dormía donde dijo, el formulario lo avisa (no lo impide).
- Historial de coches que ha rentado, con fechas, tarifa, km recorridos, depósito y saldo.
- **Cargos extra** al conductor (daños, multas, limpieza…), ligados a una de sus rentas y, si vienen de un incidente, al incidente. Aparecen en su estado de cuenta y en su saldo.
- Movimientos y **estado de cuenta mensual** (cargos, pagos y saldo), imprimible o en PDF y exportable a Excel.

---

## 4. Rentas

**Para qué sirve:** registrar quién tiene qué coche, desde cuándo y a qué tarifa.

**Qué hace**
- **Iniciar renta:** coche disponible + conductor + fecha de inicio + tarifa semanal + depósito + km de entrega (propone el último capturado; se puede escribir el del tablero o usar el de Orión si es mayor).
  - Si el conductor tiene la licencia vencida, por vencer o sin capturar, documentos faltantes o deuda de rentas anteriores, se avisa antes de entregar (no lo impide). Si está en la lista negra, no se le puede rentar.
  - Al iniciar, el coche pasa a "rentado" y se genera el primer cargo semanal.
  - Ofrece hacer en ese momento la inspección de entrega con fotos.
- **Finalizar renta:** fecha de fin, km de devolución (igual que el de entrega: editable, con opción de usar Orión) y qué se hace con el depósito (se devuelve, se aplica al adeudo o daños, o queda retenido).
  - El coche vuelve a "disponible" y se ofrece la inspección de recepción.
- **Depósito** por renta, con su estado.
  - *Se aplica al adeudo*: se registra un pago de método "depósito aplicado" por lo que cubra del saldo, nunca más que el saldo ni más que el depósito. Si sobra, se devuelve al conductor.
  - *Queda retenido*: después se resuelve desde el expediente del conductor (Coches rentados → Resolver), devolviéndolo o aplicándolo.
  - Cobranza muestra cuánto suman los depósitos retenidos. No son ingreso.
- **Pausar renta** (permiso Rentas · editar, con motivo): deja de cobrarse desde la fecha que se elija, por ejemplo cuando el conductor se da de baja.
  - Los cargos de renta que empiezan ese día o después se cancelan solos. La semana en curso se queda completa; si toca menos, se corrige el cargo.
  - El resto del adeudo se conserva y el coche **sigue asignado** al conductor. Si ya lo devolvió, la renta se finaliza.
  - **Reanudar** pide desde qué día se vuelve a cobrar: la parte proporcional hasta el domingo y después semanas completas. Los días en pausa no se cobran.
- **Editar tarifa y depósito** de una renta activa (permiso Rentas · cambiar tarifa). La nueva tarifa aplica a los cargos siguientes; los ya generados no cambian.

**Reglas**
1. Un coche solo puede tener **una renta activa** a la vez. Tampoco se aceptan rentas del mismo coche con fechas que se enciman.
2. Un conductor solo puede tener una renta activa a la vez.
3. El km de devolución no puede ser menor que el de entrega.

---

## 5. Cobranza

**Para qué sirve:** saber quién debe cuánto. **No hay cobro en línea**: solo se registra lo que ya se pagó.

**Qué hace**
- **Cargos semanales:** un cargo por cada renta activa y cada semana.
  - Cada semana se cuenta desde el día en que empezó la renta (semana 1, semana 2…), no desde el lunes.
  - Se generan solos **cada lunes a las 00:05** (hora de Mérida): la semana de cada renta activa que empieza entre ese lunes y el domingo. No hay botón: nadie los genera a mano. La tarea corre todas las noches para ponerse al día si alguna vez falla, pero solo el lunes crea cargos nuevos.
  - Al iniciar una renta se cobra su primera semana en ese momento.
  - Si una renta se finaliza antes de que empiece una semana que ya se cobró el lunes, esa semana se cancela sola.
  - Nunca se duplica un cargo: si la semana ya se cobró, no se vuelve a generar.
- **Registrar un pago:** renta, fecha, monto, método (efectivo o transferencia) y notas, por ejemplo el folio. Se guarda quién lo registró.
  - Si ya hay un pago de esa renta con la misma fecha y monto, pide confirmar (casi siempre es una captura doble).
  - El depósito no se aplica como pago a mano: lo aplican "Finalizar renta" y "Resolver depósito". La base rechaza aplicar más de lo que queda del depósito.
  - A un conductor que ya devolvió el coche y quedó debiendo se le registra el pago desde su expediente.
- **Saldos:** por conductor, por coche y total global (cargado − pagado). El adeudo total suma solo a los conductores que deben; los saldos a favor (pagos adelantados) se muestran aparte y no reducen la deuda de otros.
  - Las listas abren solo con los **activos** (renta activa y sin pausa). En **Bajas y pausas** están los conductores con la renta en pausa o que ya no tienen coche. El adeudo total los incluye a todos y dice cuánto es de bajas y pausas.
  - Al pulsar un conductor o un coche se abre su **resumen**: saldo, renta actual, rentas pasadas con saldo y últimos movimientos. Desde ahí se registra un pago, se pausa o reanuda la renta y se finaliza, según los permisos de cada quien.
- **Pagos y cargos** se buscan por conductor, placas, unidad, notas o concepto y por rango de fechas. Los cargos muestran por omisión la semana actual y la anterior.
- Pagos parciales: el saldo simplemente queda pendiente.
- **Cancelar un pago** mal capturado (permiso Cobranza · cancelar pagos, con motivo obligatorio). El pago no se borra: queda tachado, deja de contar para el saldo y la cancelación queda en la auditoría. Si el monto estaba mal, se registra el pago correcto.
- **Corregir o cancelar un cargo** (permiso Cobranza · corregir cargos, con motivo obligatorio). Un cargo cancelado queda tachado y deja de contar; una semana de renta cancelada no se vuelve a generar. El motivo queda en la bitácora.
- **Histórico en Excel:** exportación de todos los pagos.

**Reglas**
- Saldo = suma de cargos vigentes − suma de pagos vigentes. Nunca se captura un saldo a mano.
- Los pagos nunca se borran ni se editan; solo se cancelan.
- Las semanas se calculan en la zona horaria **America/Merida** y los montos están en **MXN**.

---

## 6. Kilometraje y mantenimiento

**Para qué sirve:** que ningún coche se pase de su servicio y que quede el historial de todo lo que se le ha hecho.

**Qué hace**
- **Registros de kilometraje** con fecha y origen.
  - Orígenes: *manual*, *entrega*, *recepción* u *Orión* (este último está apagado por ahora; ver el módulo 9).
  - Junto al km de cada coche se muestra hace cuántos días fue la última lectura capturada; con más de 2 semanas se marca en ámbar.
  - El km del coche es el del último registro, y no se acepta un km menor que el anterior.
  - Una lectura capturada mal no se borra: se corrige su valor con motivo (permiso Mantenimiento · corregir km) y el km del coche se recalcula. Las de entrega y recepción son parte de la renta y no se tocan.
- **Servicios:** fecha, km, tipo, costo, taller y notas, y lo que marcaba Orión ese día (si es de hoy se toma solo del GPS).
  - Un servicio ya registrado se puede **editar** (permiso Mantenimiento · editar) con motivo obligatorio, que queda en la bitácora. No se borra. Si tuvo cambio de llantas, las llantas se mueven a la nueva fecha y km.
- **Catálogo de tipos de servicio** (servicio de 10,000 km, frenos y balatas, llantas, alineación, carrocería, suspensión y otro). Con el permiso Mantenimiento · catálogos se agregan, se editan y se desactivan desde la app; un tipo desactivado ya no se ofrece, pero su historial se conserva.
- **Cambio de llantas** con marca y año DOT.
- **Alerta cada 10,000 km**, contados desde el último servicio que reinicia el contador, con **el primer contador que llegue**: el km capturado o el odómetro de Orión.
  - Orión no marca lo mismo que el tablero, así que se compara lo que avanzó cada uno desde el servicio. Orión cuenta desde lo que marcaba el día del servicio o, si no se guardó, desde su lectura más cercana anterior. Sin ninguna de las dos, solo cuenta el km capturado.
  - Cuando manda Orión, la pantalla lo dice ("según Orión") junto con lo que lleva el km capturado.
  - Pasa a **Próximo** a los 9,000 km y a **Vencido** a los 10,000 km.
  - Un coche sin ningún servicio registrado cuenta desde su primera lectura de km y se marca "Sin servicio registrado".
  - Aparece en el dashboard, en el listado de mantenimiento y en la ficha del coche.

---

## 7. Incidentes y accidentes

**Para qué sirve:** registrar choques, daños, ponchaduras y demás, y quién los paga.

**Qué hace**
- Captura: coche, conductor (se sugiere el que tiene la renta activa), fecha, tipo, descripción, costo, responsable y fotos.
  - Responsable posible: conductor, empresa, tercero o seguro.
- Estado abierto o cerrado. Un incidente se puede editar, reabrir y recibir más fotos después.
- **Cobrar al conductor**: si el responsable es el conductor, el incidente propone un cargo de daños por su costo, ligado a la renta.
- Aparece en el historial del coche. Si el responsable es la empresa, el costo cuenta como inversión.
- **Revisar multas** (pestaña): los coches a los que toca revisarles multas.
  - **Cada semana**, todos los coches de la flota. La lista empieza de nuevo cada lunes.
  - **Al entregar o devolver un coche**, ese coche, aunque ya se haya revisado esa semana. El formulario de la renta también lo recuerda y ahí mismo se puede marcar "Ya revisé las multas". Si nadie lo marca en 7 días, queda solo en la revisión semanal.
  - "Sin multas" lo marca como revisado; "Registrar multa" crea el incidente y también lo marca. Queda en la bitácora quién revisó y cuándo.
  - La app recuerda, pero no consulta las multas: se revisan en la página de tránsito.

---

## 8. Inspecciones con fotos

**Para qué sirve:** tener evidencia de cómo se entregó cada coche y cómo regresó.

**Qué hace**
- Inspección de **entrega** y de **recepción**: km, nivel de combustible, observaciones y varias fotos.
  - **6 fotos obligatorias**: frente, trasera, lateral izquierdo, lateral derecho, interior y tablero. Sin ellas no se guarda la inspección.
  - **Más fotos**: además de las 6 se agregan las que hagan falta (un golpe, la llanta, los accesorios…). Se guardan como "Adicional 1", "Adicional 2"… y se pueden quitar antes de guardar.
- Pensada para el **iPad o el teléfono**: cada recuadro abre la cámara.
- Las fotos se reducen antes de subirse para que carguen rápido aun con poca señal.
- **Galería histórica por coche:** cada renta muestra lado a lado "cómo se entregó" y "cómo regresó".
- Se enlaza con Rentas: al iniciar o finalizar una renta se ofrece hacer la inspección.
  - Si se hace desde "Nueva inspección", la entrega se liga a la renta activa del coche y la recepción a la activa o a la que terminó en la última semana y aún no tiene recepción. El formulario dice a qué renta queda ligada.

---

## 9. Integración con Orión GPS

**Para qué sirve:** ver dónde está cada coche y cuánto ha manejado según el GPS, sin que nadie tenga que entrar a la plataforma de Orión.

**Cómo funciona**
- Una tarea automática consulta Orión **cada minuto**, aunque nadie tenga la app abierta. Guarda la última posición de cada equipo: ubicación, estado, velocidad, ignición, batería, bloqueo de motor y odómetro.
- Cada equipo se liga solo a su coche, en este orden: por el *ID de equipo Orión* capturado en el coche, por el número de unidad al inicio del nombre del equipo (por ejemplo "C-10 YNN-954-H") o por las placas.
- Si Orión no responde, la pantalla lo avisa y se reintenta al minuto siguiente. **Nada más se rompe:** el km se sigue capturando a mano y en entregas y recepciones.

**Qué muestra**
- **Mapa de todo el país** con cada coche, coloreado por estado: en movimiento, motor encendido (detenido con el motor prendido), detenido o sin señal. Cada punto abre la ficha del coche y "Cómo llegar" en Google Maps.
- Tabla con estado, último reporte, velocidad, ignición, batería y los dos km. El botón "Ver" lleva al coche en el mapa.
- **Km capturado y km Orión, lado a lado.** El capturado es el nuestro (entregas, recepciones y capturas manuales) y es el que manda para el mantenimiento. El de Orión es lo que lleva medido el GPS. Ninguno sobrescribe al otro: en algunos coches (C-3, C-5, C-7, C-23) el equipo se instaló con kilometraje y su lectura no coincide con el tablero. Si el km capturado tiene más de 2 semanas, la diferencia es casi siempre lo que se ha manejado desde entonces.
- Equipos de Orión que no corresponden a ningún coche de la app (unidades ajenas a la renta o coches por dar de alta) y coches de la flota sin GPS.
- En la ficha de cada coche: su ubicación en el mapa y los dos km.
- Pestaña **Dónde durmieron**: cada coche rentado, si la última noche durmió en la casa de su conductor, a qué distancia y cuántas de las últimas 7 noches. El resultado sale a partir de las 08:00. Las reglas están en [Conductores](#3-conductores).

**Rutas y avisos de robo** (pestaña **Rutas**)
- La app guarda por dónde pasa cada coche (30 días) y va aprendiendo las **zonas habituales** de cada conductor: cuadros de 1 km por donde ha pasado 2 días distintos o más. Una zona a la que no va en 60 días se olvida.
- **Ruta inusual:** el coche está a más de 3 km de cualquier zona habitual. Empieza a avisar después de 7 días con movimiento del conductor; antes solo aprende.
- **Fuera de Yucatán:** avisa siempre, desde el primer día y también con coches sin rentar. Usa el límite estatal del INEGI.
- **Cerca del límite:** a menos de 10 km de salir del estado por una zona que no es habitual.
- Un aviso sale con 2 reportes seguidos del GPS (de 2 a 4 minutos si el coche va en movimiento), para que un brinco del GPS no cuente, y se cierra solo cuando el coche vuelve.
- Mientras nadie lo atienda, se ve en rojo **en todas las pantallas** y en el dashboard. Quien tiene el permiso *Atender avisos* lo marca como **Es normal** (la app aprende ese recorrido) o **Solo revisado** (si vuelve a pasar, avisa otra vez). Queda en la bitácora.
- Después de los primeros 7 días, un lugar lejano **no se aprende solo**: así un coche robado no se vuelve "normal" por pasar días en otro lado.
- **Ver ruta** muestra en el mapa el recorrido de cualquier día del último mes sobre las zonas habituales.
- Los avisos se ven dentro de la app; todavía no llegan por WhatsApp ni por correo. Un coche sin GPS o con el equipo desconectado no se puede vigilar.

**Registro automático de km (apagado).** Ya está construido, pero no está encendido. Prendido, guardaría una vez por hora un registro de km con origen **Orión** (uno por coche y día), descartando lecturas menores que la anterior o saltos de más de 1,500 km en un día. Conviene prenderlo cuando el odómetro de Orión cuadre con el tablero en todos los coches.

---

## 10. Dashboard

**Para qué sirve:** ver de un vistazo cómo va el negocio y qué hay que atender hoy.

**Qué muestra**
- Coches por estado y ocupación.
- Ingresos de la semana y del mes, es decir, los pagos registrados.
- Adeudo total (sin restar saldos a favor) y adeudo por conductor.
- Rentas activas con saldo pendiente.
- Próximos mantenimientos.
- **Avisos internos**:
  - Coches fuera de Yucatán, cerca de salir o fuera de sus rutas habituales, y los que ya volvieron sin que nadie lo revisara.
  - Coches que no duermen en el domicilio del conductor, que la última noche durmieron lejos o cuyo GPS dejó de reportar en la noche, y conductores con coche sin casa ubicada.
  - Revisión semanal de multas y coches recién entregados o devueltos sin revisar (para quien puede editar incidentes).
  - Servicios vencidos o próximos.
  - Licencias vencidas, por vencer o sin vigencia capturada de conductores con coche.
  - Adeudos de más de una semana.
  - Incidentes abiertos.

---

## 11. Finanzas

**Para qué sirve:** saber si el negocio está ganando dinero y qué coches convienen y cuáles no. Lo ve quien tiene el permiso Finanzas.

> Son números **operativos** para decidir, no contabilidad fiscal: no hay IVA, CFDI ni depreciación. Eso lo sigue llevando su contador.

**Qué hace**
- **Estado de resultados** por periodo: un mes, el año a la fecha, los últimos 12 meses o todo el histórico.
  - Ingresos: lo **cobrado** (pagos registrados), no lo cargado. Se muestra también qué porcentaje de lo cargado se cobró.
  - Gastos operativos: mantenimiento y servicios, incidentes a cargo de la empresa, seguros, refrendo y verificación, GPS, gastos generales y otros.
  - Utilidad operativa y margen.
  - Aparte, como inversión y no como gasto: la compra de coches del periodo y el flujo después de esa inversión.
  - Tabla mes a mes de los últimos 12 meses.
- **Rentabilidad por coche**, ordenable por cualquier columna y exportable a Excel.
  - Ingresos, costos y utilidad del periodo.
  - Utilidad promedio por mes y ocupación (porcentaje de días rentado desde que está en la flota).
  - Cuánto de su precio de compra ya recuperó con la utilidad acumulada y en cuántos meses terminaría de recuperarlo a ese ritmo.
  - El coche más y el menos rentable por mes. Así se ven los coches parados que solo generan gasto.
- **Gastos:** captura de los costos que no son servicios ni incidentes (seguro, refrendo, GPS, renta del patio…), ligados a un coche o generales del negocio, con el nombre de **quién lo autorizó** (obligatorio) aparte de quién lo registró. Un gasto mal capturado se cancela con motivo (no se borra) y deja de contar.

**Reglas**
- Los costos de un coche son su mantenimiento, sus incidentes a cargo de la empresa y sus gastos propios. Los gastos generales cuentan en el estado de resultados, pero no se reparten entre coches.
- Los incidentes a cargo del conductor no son gasto de la empresa.
- Los pagos cancelados no cuentan como ingreso.
- Un coche sin fecha de compra capturada no suma a "Compra de coches" (no se sabe en qué periodo cayó) y su ocupación se cuenta desde su alta en el sistema o su primera renta, lo que sea antes.
- **Los números solo son tan buenos como lo que se capture.** Si no se registran el seguro o el GPS, los coches se verán más rentables de lo que son.

---

## 12. Bitácora de cambios

**Para qué sirve:** saber quién hizo cada cambio y cuándo, y qué valor tenía antes. Solo la ven quienes tienen el permiso Bitácora · ver.

**Qué hace**
- Registra cada alta, edición, eliminación, pago, cancelación o cambio de estado con la persona, la fecha y hora, y los datos antes y después. Nadie la puede editar ni borrar.
- **Filtros:** una o varias personas, módulo, tipo de movimiento (alta, cambio o eliminación) y rango de fechas.
- **Cambios del sistema:** lo que hacen las tareas automáticas (cargos de cada noche, Orión, sincronización del concentrado) aparece como "Sistema". Un filtro aparte los **incluye**, los **oculta** o muestra **solo** esos. Al elegir personas se ocultan solos, y se pueden volver a incluir.
- **Búsqueda libre:** buscar unas placas, una unidad o un conductor trae también sus rentas, pagos, km y servicios.
- Cada movimiento se abre para ver los campos con su valor anterior y el nuevo, con nombres en lugar de ids.
- Lo filtrado se exporta a Excel (hasta 10,000 movimientos).
