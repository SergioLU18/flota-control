// Pruebas del esquema: aplica las migraciones en un PostgreSQL real (PGlite, en memoria) que imita
// lo que trae Supabase (roles anon/authenticated, auth.users, auth.uid() y sus privilegios por defecto),
// carga los datos ficticios de la demo y verifica que la base calcule lo mismo que la demo,
// que rechace lo que las reglas prohíben y que cada rol vea y haga solo lo que le toca.
//
//   npm run db:test
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { aplicarMigraciones, baseDePrueba } from './pglite.mjs'

const here = (p) => fileURLToPath(new URL(p, import.meta.url))

// ---- Datos y reglas de la demo (TypeScript empaquetado al vuelo) ----
const bundle = await build({
  stdin: { contents: "export { seed } from './data/mock'; export * from './lib/calc'; export { PERMISSIONS, withRequired } from './data/permissions'", resolveDir: here('../src'), loader: 'ts' },
  bundle: true, format: 'esm', platform: 'neutral', write: false,
})
const demo = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'))
const { seed, PERMISSIONS, withRequired } = demo

// ---- Base en memoria + migraciones ----
const db = await baseDePrueba()

const q = async (sql, params = []) => (await db.query(sql, params)).rows
const one = async (sql, params) => (await q(sql, params))[0]

// Ids de la demo ('v01', 'r03'…) → uuid
const ids = new Map()
const id = (demoId) => {
  if (demoId == null) return null
  if (!ids.has(demoId)) ids.set(demoId, randomUUID())
  return ids.get(demoId)
}
const insert = (table, row) => {
  const cols = Object.keys(row)
  return db.query(`insert into ${table} (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row))
}
const archivo = async (clave, userId = 'u1') => {
  const archivoId = randomUUID()
  await insert('archivos', { id: archivoId, clave, tipo_mime: clave.endsWith('.pdf') ? 'application/pdf' : 'image/jpeg', estado: 'subido', subido_en: new Date(), subido_por: id(userId) })
  return archivoId
}

// ============================================================
// Carga de la demo
// ============================================================
const t0 = Date.now()
// Como en Supabase: se crea la cuenta en auth.users, el trigger crea el perfil inactivo y un admin lo activa.
for (const u of seed.users) {
  await insert('auth.users', { id: id(u.id), email: u.email, raw_user_meta_data: { nombre: u.name } })
  await db.query('update usuarios set rol = $2, permisos = $3, activo = $4 where id = $1', [id(u.id), u.role, u.permissions, u.active])
}

for (const v of seed.vehicles) {
  await insert('vehiculos', {
    id: id(v.id), unidad: v.unit ?? null, marca: v.brand, modelo: v.model, anio: v.year, placas: v.plates, color: v.color, vin: v.vin,
    estado: v.status === 'taller' ? 'taller' : 'disponible', // 'rentado' lo pone la renta
    notas: v.notes, precio_compra: v.purchasePrice, fecha_compra: v.purchaseDate, orion_equipo_id: v.orionDeviceId ?? null,
  })
}

for (const d of seed.drivers) {
  await insert('conductores', {
    id: id(d.id), nombre: d.name, telefono: d.phone, correo: d.email ?? null, curp: d.curp, domicilio: d.address,
    licencia_numero: d.licenseNumber, licencia_vence: d.licenseExpires, notas: d.notes ?? '', creado_en: d.createdAt,
  })
  for (const [i, r] of d.references.entries()) await insert('referencias_conductor', { conductor_id: id(d.id), nombre: r.name, parentesco: r.relation, telefono: r.phone, orden: i })
  for (const doc of d.documents.filter((x) => x.uploaded)) {
    await insert('documentos_conductor', { conductor_id: id(d.id), tipo: doc.type, archivo_id: await archivo(`demo/documentos/${doc.fileName}`), vence: doc.expires ?? null, subido_por: id('u3') })
  }
}

const servicioTipo = Object.fromEntries((await q('select id, nombre from tipos_servicio')).map((t) => [t.nombre, t.id]))

// Primero el historial, luego las activas (que pasan el coche a "rentado")
const rentals = [...seed.rentals].sort((a, b) => (a.status === b.status ? 0 : a.status === 'finalizada' ? -1 : 1))
for (const r of rentals) {
  await insert('rentas', {
    id: id(r.id), vehiculo_id: id(r.vehicleId), conductor_id: id(r.driverId), fecha_inicio: r.startDate, fecha_fin: r.endDate ?? null,
    tarifa_semanal: r.weeklyRate, deposito: r.deposit, deposito_estado: r.depositStatus, km_entrega: r.startKm, km_devolucion: r.endKm ?? null,
    estado: r.status, notas: r.notes ?? '',
  })
}

const sync = randomUUID()
await insert('orion_sincronizaciones', { id: sync, estado: 'ok', terminada_en: new Date(), nota: 'Carga de la demo' })
for (const m of seed.mileage) {
  await insert('registros_km', { id: id(m.id), vehiculo_id: id(m.vehicleId), fecha: m.date, km: m.km, origen: m.source, sincronizacion_id: m.source === 'orion' ? sync : null })
}

for (const s of seed.services) {
  await insert('servicios', {
    id: id(s.id), vehiculo_id: id(s.vehicleId), tipo_servicio_id: servicioTipo[s.type], fecha: s.date, km: s.km, costo: s.cost,
    taller: s.shop, notas: s.notes ?? '', reinicia_contador: s.resetsCounter,
  })
}
for (const v of seed.vehicles) {
  for (const t of v.tires) {
    await insert('llantas', { vehiculo_id: id(v.id), posicion: t.position, marca: t.brand, anio_dot: t.dotYear, km_instalacion: t.installedKm, fecha_instalacion: t.installedDate, servicio_id: id(`s-${v.id}-t`) })
  }
}

for (const c of seed.charges) {
  await insert('cargos', { id: id(c.id), renta_id: id(c.rentalId), tipo: 'renta', fecha: c.periodStart, periodo_inicio: c.periodStart, periodo_fin: c.periodEnd, monto: c.amount, concepto: c.concept })
}
for (const p of seed.payments) {
  await insert('pagos', { id: id(p.id), renta_id: id(p.rentalId), fecha: p.date, monto: p.amount, metodo: p.method, notas: p.notes ?? '', registrado_por: id(p.userId) })
}

const fotos = async (photos, owner) => {
  for (const [i, f] of photos.entries()) {
    await insert('fotos', { archivo_id: await archivo(`demo/fotos/${f.id}.jpg`), ...owner, etiqueta: f.label, con_danio: !!f.damage, orden: i })
  }
}
for (const inc of seed.incidents) {
  await insert('incidentes', {
    id: id(inc.id), vehiculo_id: id(inc.vehicleId), conductor_id: id(inc.driverId), fecha: inc.date, tipo: inc.type, descripcion: inc.description,
    costo: inc.cost, responsable: inc.responsible, estado: inc.status, cerrado_en: inc.status === 'cerrado' ? new Date() : null,
  })
  await fotos(inc.photos, { incidente_id: id(inc.id) })
}
for (const ins of seed.inspections) {
  await insert('inspecciones', {
    id: id(ins.id), vehiculo_id: id(ins.vehicleId), renta_id: id(ins.rentalId), tipo: ins.kind, fecha: ins.date, km: ins.km,
    combustible: ins.fuel, notas: ins.notes, registrado_por: id(ins.userId),
  })
  await fotos(ins.photos, { inspeccion_id: id(ins.id) })
}
for (const p of seed.policies) {
  await insert('polizas', {
    id: id(p.id), vehiculo_id: id(p.vehicleId), aseguradora: p.insurer, numero: p.number, cobertura: p.coverage, vigencia_inicio: p.start, vigencia_fin: p.end,
    telefono_siniestros: p.claimsPhone, archivo_id: await archivo(`polizas/${id(p.vehicleId)}/${randomUUID()}.pdf`), registrado_por: id(p.userId),
  })
}
for (const e of seed.expenses) {
  await insert('gastos', { fecha: e.date, categoria: e.category, vehiculo_id: id(e.vehicleId), monto: e.amount, concepto: e.concept, registrado_por: id(e.userId), poliza_id: id(e.policyId) })
}

const conteos = await one(`select
  (select count(*) from vehiculos) vehiculos, (select count(*) from conductores) conductores, (select count(*) from rentas) rentas,
  (select count(*) from cargos) cargos, (select count(*) from pagos) pagos, (select count(*) from registros_km) km,
  (select count(*) from servicios) servicios, (select count(*) from inspecciones) inspecciones, (select count(*) from fotos) fotos,
  (select count(*) from gastos) gastos, (select count(*) from polizas) polizas, (select count(*) from auditoria) auditoria`)
console.log(`Demo cargada en ${Date.now() - t0} ms:`, Object.entries(conteos).map(([k, v]) => `${v} ${k}`).join(', '))

// ============================================================
// Verificaciones
// ============================================================
let fallas = 0
const ok = (cond, nombre, detalle = '') => {
  console.log(`${cond ? '  ✔' : '  ✘'} ${nombre}${!cond && detalle ? ` → ${detalle}` : ''}`)
  if (!cond) fallas++
}
// Corre fn dentro de una transacción que siempre se revierte y espera que la base la rechace.
const rechaza = async (nombre, fn, patron) => {
  await db.exec('begin')
  let error
  try { await fn() } catch (e) { error = e }
  await db.exec('rollback')
  ok(error && (!patron || patron.test(error.message)), nombre, error ? error.message : 'la base lo aceptó')
}
const enTransaccion = async (fn) => {
  await db.exec('begin')
  try { return await fn() } finally { await db.exec('rollback') }
}
const num = (x) => Number(x)

console.log('\nLa base calcula lo mismo que la demo')
{
  const filas = await q('select id, km_actual, estado from vehiculos')
  const malos = seed.vehicles.filter((v) => {
    const f = filas.find((x) => x.id === id(v.id))
    return f.km_actual !== v.currentKm || f.estado !== v.status
  })
  ok(malos.length === 0, 'km_actual y estado de los 30 coches', malos.map((v) => v.id).join(', '))

  const g = await one('select sum(cargado) cargado, sum(pagado) pagado, sum(saldo) saldo from v_saldos_rentas')
  const gd = demo.globalBalance(seed)
  ok(num(g.cargado) === gd.charged && num(g.pagado) === gd.paid && num(g.saldo) === gd.balance, `saldo global (${gd.balance} MXN)`, JSON.stringify({ g, gd }))

  const porConductor = await q('select conductor_id, saldo from v_saldos_conductores')
  const dif = seed.drivers.filter((d) => num(porConductor.find((x) => x.conductor_id === id(d.id))?.saldo ?? 0) !== demo.driverBalance(seed, d.id).balance)
  ok(dif.length === 0, 'saldo por conductor', dif.map((d) => d.id).join(', '))

  const mant = await q('select vehiculo_id, km_desde_servicio, nivel from v_mantenimiento')
  const difM = seed.vehicles.filter((v) => {
    const m = demo.maintenanceStatus(v, seed.services)
    const f = mant.find((x) => x.vehiculo_id === id(v.id))
    return f.nivel !== m.level || f.km_desde_servicio !== m.since
  })
  const niveles = mant.reduce((acc, m) => ({ ...acc, [m.nivel]: (acc[m.nivel] ?? 0) + 1 }), {})
  ok(difM.length === 0, `alerta de mantenimiento ${JSON.stringify(niveles)}`, difM.map((v) => v.id).join(', '))

  ok((await q('select * from v_licencias')).length === seed.drivers.length, 'vista de licencias')
  ok((await q('select * from v_llantas_vigentes')).length === 120, '4 llantas vigentes por coche')
}

console.log('\nCargos semanales')
{
  ok((await one("select generar_cargos('2026-10-08') n")).n === 0, 'al "hoy" de la demo no falta ningún cargo')
  const activas = seed.rentals.filter((r) => r.status === 'activa').length
  ok((await one("select generar_cargos('2026-10-12') n")).n === activas, `el lunes siguiente genera ${activas} cargos`)
  ok((await one("select generar_cargos('2026-10-12') n")).n === 0, 'correrla otra vez no duplica')
  await rechaza('no acepta una semana traslapada a mano', () =>
    insert('cargos', { renta_id: id('r01'), tipo: 'renta', fecha: '2026-10-14', periodo_inicio: '2026-10-14', periodo_fin: '2026-10-20', monto: 3200, concepto: 'x' }), /cargos_renta_id/)
  await enTransaccion(async () => {
    await insert('rentas', { id: id('miercoles'), vehiculo_id: id('v23'), conductor_id: id('d24'), fecha_inicio: '2026-09-23', tarifa_semanal: 3000, km_entrega: 999999 })
    const n = (await one("select generar_cargos('2026-10-14') n")).n
    const c = await q('select periodo_inicio::text, periodo_fin::text, monto::float, concepto from cargos where renta_id = $1 order by 1', [id('miercoles')])
    ok(n === 4 && c[0].periodo_inicio === '2026-09-24' && c[0].periodo_fin === '2026-09-27' && c[0].monto === Math.round(3000 * 4 / 7) && c[0].concepto === 'Renta 4 días'
      && c[1].periodo_inicio === '2026-09-28' && c[3].concepto === 'Renta semana 3' && c[3].monto === 3000,
    'una renta que empieza en miércoles cobra de jueves a domingo y luego semanas de lunes a domingo, y se pone al día', JSON.stringify(c))
  })
  // Entrega el jueves con tarifa 3,640: viernes a domingo = 1,560; el lunes, la semana completa.
  await enTransaccion(async () => {
    await insert('rentas', { id: id('jueves'), vehiculo_id: id('v23'), conductor_id: id('d24'), fecha_inicio: '2026-11-26', tarifa_semanal: 3640, km_entrega: 999999 })
    await q("select generar_cargos('2026-11-26', $1)", [id('jueves')])
    const elJueves = await q('select 1 from cargos where renta_id = $1', [id('jueves')])
    await q("select generar_cargos('2026-11-29', $1)", [id('jueves')])
    const alDomingo = num((await one('select saldo from v_saldos_rentas where renta_id = $1', [id('jueves')])).saldo)
    await q("select generar_cargos('2026-12-06', $1)", [id('jueves')])
    const alLunes = num((await one('select saldo from v_saldos_rentas where renta_id = $1', [id('jueves')])).saldo)
    ok(elJueves.length === 0 && alDomingo === 1560 && alLunes === 1560 + 3640, 'el día de la entrega no se cobra: entrega el jueves → 1,560 y el lunes 3,640 más',
      JSON.stringify({ elJueves: elJueves.length, alDomingo, alLunes }))
  })
  // Una renta que ya se cobraba de miércoles a martes cobra la parte hasta el domingo y luego sigue de lunes a domingo.
  await enTransaccion(async () => {
    await insert('rentas', { id: id('vieja'), vehiculo_id: id('v23'), conductor_id: id('d24'), fecha_inicio: '2026-09-23', tarifa_semanal: 3500, km_entrega: 999999 })
    await insert('cargos', { renta_id: id('vieja'), tipo: 'renta', fecha: '2026-09-23', periodo_inicio: '2026-09-23', periodo_fin: '2026-09-29', monto: 3500, concepto: 'Renta semana 1' })
    await q("select generar_cargos('2026-10-05', $1)", [id('vieja')])
    const c = await q('select periodo_inicio::text, periodo_fin::text, monto::float, concepto from cargos where renta_id = $1 order by 1', [id('vieja')])
    ok(c.length === 3 && c[1].periodo_inicio === '2026-09-30' && c[1].periodo_fin === '2026-10-04' && c[1].monto === 2500 && c[2].periodo_inicio === '2026-10-05' && c[2].concepto === 'Renta semana 2',
      'una renta con semanas de miércoles pasa a lunes cobrando de miércoles a domingo', JSON.stringify(c))
  })
}

console.log('\nRentas')
await rechaza('un coche rentado no se vuelve a rentar', () =>
  insert('rentas', { vehiculo_id: id('v01'), conductor_id: id('d24'), fecha_inicio: '2026-10-14', tarifa_semanal: 3000, km_entrega: 0 }), /rentas_vehiculo/)
await rechaza('un conductor con coche no renta otro', () =>
  insert('rentas', { vehiculo_id: id('v23'), conductor_id: id('d01'), fecha_inicio: '2026-10-14', tarifa_semanal: 3000, km_entrega: 0 }), /rentas_conductor/)
await rechaza('un coche en taller no se renta', () =>
  insert('rentas', { vehiculo_id: id('v28'), conductor_id: id('d24'), fecha_inicio: '2026-10-14', tarifa_semanal: 3000, km_entrega: 0 }), /no está disponible/)
await rechaza('historial capturado no puede traslaparse con otra renta del coche', () =>
  insert('rentas', { vehiculo_id: id('v01'), conductor_id: id('d24'), fecha_inicio: '2026-09-01', fecha_fin: '2026-09-20', estado: 'finalizada', tarifa_semanal: 3000, km_entrega: 0, km_devolucion: 10 }), /rentas_vehiculo_id/)
await rechaza('km de devolución menor que el de entrega', () =>
  db.query("update rentas set estado = 'finalizada', fecha_fin = '2026-10-14', km_devolucion = km_entrega - 1 where id = $1", [id('r01')]), /km_devolucion/)
await rechaza('una renta finalizada no se reabre', () =>
  db.query("update rentas set estado = 'activa', fecha_fin = null, km_devolucion = null where id = $1", [id('r23')]), /no se reabre/)
await enTransaccion(async () => {
  await insert('rentas', { id: id('nueva'), vehiculo_id: id('v23'), conductor_id: id('d24'), fecha_inicio: '2026-10-14', tarifa_semanal: 3000, km_entrega: 100000 })
  const rentado = (await one('select estado from vehiculos where id = $1', [id('v23')])).estado
  await db.query("update rentas set estado = 'finalizada', fecha_fin = '2026-10-20', km_devolucion = 101300 where id = $1", [id('nueva')])
  const devuelto = (await one('select estado from vehiculos where id = $1', [id('v23')])).estado
  ok(rentado === 'rentado' && devuelto === 'disponible', 'iniciar pone el coche en rentado y finalizar lo regresa a disponible')
})

console.log('\nEstado del coche')
await rechaza('no se marca "rentado" a mano', () => db.query("update vehiculos set estado = 'rentado' where id = $1", [id('v23')]), /lo ponen y lo quitan/)
await rechaza('un coche rentado no se manda a taller sin finalizar la renta', () => db.query("update vehiculos set estado = 'taller' where id = $1", [id('v01')]), /lo ponen y lo quitan/)
await rechaza('no se da de alta un coche como rentado', () =>
  insert('vehiculos', { marca: 'Kia', modelo: 'Rio', anio: 2024, placas: 'ZZZ-999-A', estado: 'rentado' }), /rentado/)
await rechaza('placas duplicadas', () => insert('vehiculos', { marca: 'Kia', modelo: 'Rio', anio: 2024, placas: seed.vehicles[0].plates }), /placas/)
await rechaza('un coche rentado no se da de baja', () => db.query("update vehiculos set estado = 'baja' where id = $1", [id('v01')]), /Finaliza la renta/)
await enTransaccion(async () => {
  await db.query("update vehiculos set estado = 'baja' where id = $1", [id('v23')])
  const e = await insert('rentas', { vehiculo_id: id('v23'), conductor_id: id('d24'), fecha_inicio: '2026-10-14', tarifa_semanal: 3000, km_entrega: 0 }).then(() => null, (err) => err)
  ok(/no está disponible/.test(e?.message), 'un coche dado de baja no se renta', e?.message ?? 'la base lo aceptó')
})

console.log('\nKilometraje')
{
  const v01 = seed.vehicles[0]
  await rechaza('no acepta un km menor que el anterior', () => insert('registros_km', { vehiculo_id: id('v01'), fecha: '2026-10-14', km: v01.currentKm - 1, origen: 'manual' }), /inconsistente/)
  await rechaza('ni uno mayor que una lectura posterior', () => insert('registros_km', { vehiculo_id: id('v01'), fecha: '2020-01-01', km: v01.currentKm + 1, origen: 'manual' }), /inconsistente/)
  await rechaza('una lectura de Orión debe venir de una sincronización', () => insert('registros_km', { vehiculo_id: id('v01'), fecha: '2026-10-14', km: v01.currentKm + 5, origen: 'orion' }), /check/)
  await enTransaccion(async () => {
    await insert('registros_km', { id: id('km-error'), vehiculo_id: id('v01'), fecha: '2026-10-14', km: v01.currentKm + 90000, origen: 'manual' })
    const subio = (await one('select km_actual from vehiculos where id = $1', [id('v01')])).km_actual
    await db.query('delete from registros_km where id = $1', [id('km-error')])
    const bajo = (await one('select km_actual from vehiculos where id = $1', [id('v01')])).km_actual
    ok(subio === v01.currentKm + 90000 && bajo === v01.currentKm, 'km_actual sigue al último registro y se corrige al borrar una captura errónea')
  })
}

console.log('\nPagos')
{
  const pago = id(seed.payments[0].id)
  await rechaza('no se borran', () => db.query('delete from pagos where id = $1', [pago]), /no se borran/)
  await rechaza('no se editan', () => db.query('update pagos set monto = 1 where id = $1', [pago]), /no se editan/)
  await rechaza('cancelar exige motivo', () => db.query("update pagos set cancelado_en = now(), cancelado_por = $2, motivo_cancelacion = ' ' where id = $1", [pago, id('u1')]), /check/)
  await enTransaccion(async () => {
    const renta = id(seed.payments[0].rentalId)
    const antes = num((await one('select saldo from v_saldos_rentas where renta_id = $1', [renta])).saldo)
    await db.query("update pagos set cancelado_en = now(), cancelado_por = $2, motivo_cancelacion = 'Capturado dos veces' where id = $1", [pago, id('u1')])
    const despues = num((await one('select saldo from v_saldos_rentas where renta_id = $1', [renta])).saldo)
    ok(despues - antes === seed.payments[0].amount, 'un pago cancelado deja de contar para el saldo')
    let error
    try { await db.query("update pagos set motivo_cancelacion = 'otro' where id = $1", [pago]) } catch (e) { error = e }
    ok(/ya está cancelado/.test(error?.message), 'y ya no se puede tocar')
  })
}

console.log('\nInspecciones y fotos')
await rechaza('la inspección debe ser del mismo coche que su renta', () =>
  insert('inspecciones', { vehiculo_id: id('v02'), renta_id: id('r01'), tipo: 'recepcion', fecha: '2026-10-14', km: 1, combustible: 4 }), /foreign key/)
await rechaza('una sola entrega por renta', () =>
  insert('inspecciones', { vehiculo_id: id('v01'), renta_id: id('r01'), tipo: 'entrega', fecha: '2026-10-14', km: 1, combustible: 4 }), /inspecciones_renta_id_tipo/)
{
  await insert('inspecciones', { vehiculo_id: id('v01'), renta_id: id('r01'), tipo: 'intermedia', fecha: '2026-10-21', km: 1, combustible: 4 })
  await insert('inspecciones', { vehiculo_id: id('v01'), renta_id: id('r01'), tipo: 'intermedia', fecha: '2026-10-28', km: 1, combustible: 4 })
  const r = await one("select count(*)::int n from inspecciones where renta_id = $1 and tipo = 'intermedia'", [id('r01')])
  ok(r.n === 2, 'varias revisiones intermedias en la misma renta')
}
await rechaza('combustible en octavos (0–8)', () =>
  insert('inspecciones', { vehiculo_id: id('v01'), tipo: 'entrega', fecha: '2026-10-14', km: 1, combustible: 9 }), /combustible/)
await rechaza('una foto pertenece a una inspección o a un incidente', async () =>
  insert('fotos', { archivo_id: await archivo('x.jpg'), etiqueta: 'Frente' }), /check/)

console.log('\nAuditoría')
await enTransaccion(async () => {
  await db.query("select set_config('request.jwt.claims', $1, true), set_config('app.accion', 'Registró pago', true)", [JSON.stringify({ sub: id('u3') })])
  await insert('pagos', { id: id('p-audit'), renta_id: id('r01'), fecha: '2026-10-14', monto: 500, metodo: 'efectivo', registrado_por: id('u3') })
  const a = await one("select * from auditoria where tabla = 'pagos' and registro_id = $1", [id('p-audit')])
  ok(a?.usuario_id === id('u3') && a.accion === 'Registró pago' && a.operacion === 'alta' && num(a.despues.monto) === 500, 'registra quién, qué acción y el registro completo')
  ok(a.modulo === 'cobranza' && a.texto.includes(id('r01')) && a.texto.includes('Registró pago'), 'calcula el módulo y el texto para buscar', `${a.modulo} · ${a.texto}`)
  const sinModulo = await one("select count(*) n from auditoria where modulo = 'otro'")
  ok(Number(sinModulo.n) === 0, 'todos los movimientos de la demo caen en un módulo')

  await db.query("select set_config('app.accion', 'Editó renta', true)")
  await db.query('update rentas set tarifa_semanal = 2750 where id = $1', [id('r10')])
  const c = await one("select antes, despues from auditoria where tabla = 'rentas' and operacion = 'cambio' and registro_id = $1", [id('r10')])
  ok(Object.keys(c.despues).join() === 'tarifa_semanal' && num(c.despues.tarifa_semanal) === 2750, 'en un cambio guarda solo los campos que cambiaron', JSON.stringify(c))

  const filas = async () => (await one('select count(*) n from auditoria')).n
  const antes = await filas()
  await db.query('update vehiculos set notas = notas where id = $1', [id('v01')])
  ok((await filas()) === antes, 'un update sin cambios reales no ensucia la bitácora')
})
await rechaza('la bitácora no se edita', () => db.query("update auditoria set accion = 'x'"), /no se modifica/)
await rechaza('ni se borra', () => db.query('delete from auditoria'), /no se modifica/)

// ============================================================
// Permisos: lo que ve y hace cada rol a través de la Data API de Supabase
// ============================================================

// Corre fn como lo haría una petición de supabase-js con la sesión de ese usuario (null = anon), y revierte.
const como = async (demoUserId, fn) => {
  await db.exec('begin')
  try {
    if (demoUserId) await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: id(demoUserId), role: 'authenticated' })])
    await db.exec(`set local role ${demoUserId ? 'authenticated' : 'anon'}`)
    return await fn()
  } finally {
    await db.exec('rollback')
  }
}
const intenta = async (fn) => { try { await fn(); return null } catch (e) { return e } }
const cuenta = async (tabla) => num((await one(`select count(*) n from ${tabla}`)).n)
const SUPER = 'u1', ADMIN = 'u2', OPERADOR = 'u3', CON_FINANZAS = 'u5'

console.log('\nPermisos · sin sesión')
ok(/permission denied/.test((await como(null, () => intenta(() => q('select * from vehiculos'))))?.message), 'anon no lee ninguna tabla')
ok(/permission denied/.test((await como(null, () => intenta(() => q('select * from v_saldos_rentas'))))?.message), 'ni las vistas')
ok(/permission denied/.test((await como(null, () => intenta(() => q("select generar_cargos()"))))?.message), 'ni llama funciones')

console.log('\nPermisos · plantilla Operador')
await como(OPERADOR, async () => {
  const vistas = { vehiculos: await cuenta('vehiculos'), rentas: await cuenta('rentas'), pagos: await cuenta('pagos'), usuarios: await cuenta('usuarios') }
  ok(vistas.vehiculos === 30 && vistas.rentas === 27 && vistas.pagos > 600 && vistas.usuarios === 5, 'consulta flota, rentas, cobranza y personal', JSON.stringify(vistas))
  ok(num((await one('select sum(saldo) s from v_saldos_rentas')).s) > 0, 've los saldos (las vistas respetan su RLS)')
  ok((await cuenta('gastos')) === 0 && (await cuenta('auditoria')) === 0 && (await cuenta('orion_sincronizaciones')) === 0, 'no ve gastos, auditoría ni Orión')
})
ok(/row-level security/.test((await como(OPERADOR, () => intenta(() => insert('gastos', { fecha: '2026-10-14', categoria: 'otro', monto: 1, concepto: 'x' }))))?.message), 'no captura gastos')
ok(/row-level security/.test((await como(OPERADOR, () => intenta(() => insert('pagos', { renta_id: id('r01'), fecha: '2026-10-14', monto: 1, metodo: 'efectivo', registrado_por: id(ADMIN) }))))?.message), 'no registra pagos a nombre de otro')
ok(/row-level security/.test((await como(OPERADOR, () => intenta(() => insert('cargos', { renta_id: id('r01'), tipo: 'renta', fecha: '2026-11-30', periodo_inicio: '2026-11-30', periodo_fin: '2026-12-06', monto: 1, concepto: 'x' }))))?.message), 'no crea semanas de renta a mano')
ok(/Sin permiso/.test((await como(OPERADOR, () => intenta(() => q('select cancelar_pago($1, $2)', [id(seed.payments[0].id), 'x']))))?.message), 'no cancela pagos')
ok(/Sin permiso/.test((await como(OPERADOR, () => intenta(() => q('select editar_renta($1, 1, 1)', [id('r01')]))))?.message), 'no edita tarifas')
ok(/No tienes permiso para dar de baja/.test((await como(OPERADOR, () => intenta(() => q("update vehiculos set estado = 'baja' where id = $1", [id('v23')]))))?.message), 'no da de baja coches')
await como(OPERADOR, async () => {
  const r = await db.query('update rentas set tarifa_semanal = 1 where id = $1', [id('r01')])
  ok(r.affectedRows === 0, 'no toca rentas directo')
})
ok(/permission denied/.test(await como(OPERADOR, () => intenta(() => q('delete from registros_km where vehiculo_id = $1', [id('v01')]))).then((e) => e?.message)), 'ni borra kilometraje')
ok(/permission denied/.test((await como(OPERADOR, () => intenta(() => q("update usuarios set rol = 'admin' where id = $1", [id(OPERADOR)]))))?.message), 'no edita usuarios directo')
ok(/Sin permiso/.test((await como(OPERADOR, () => intenta(() => q("select guardar_usuario($1, 'Lupita May', 'admin', '{usuarios.editar}', true)", [id(OPERADOR)]))))?.message), 'ni se sube de rol por RPC')
await como(OPERADOR, async () => {
  await insert('pagos', { id: id('p-op'), renta_id: id('r01'), fecha: '2026-10-14', monto: 500, metodo: 'efectivo' })
  await insert('cargos', { renta_id: id('r01'), tipo: 'danio', fecha: '2026-10-14', monto: 1200, concepto: 'Rayón en puerta' })
  await db.exec('reset role')
  const p = await one('select registrado_por from pagos where id = $1', [id('p-op')])
  const a = await one("select usuario_id from auditoria where tabla = 'pagos' and registro_id = $1", [id('p-op')])
  ok(p.registrado_por === id(OPERADOR) && a.usuario_id === id(OPERADOR), 'registra pagos y cargos por daños; quedan a su nombre y en la bitácora')
})
await como(OPERADOR, async () => {
  const rentaId = (await one("select iniciar_renta($1, $2, 3000, 5000) id", [id('v23'), id('d24')])).id
  const tras = await one(`select (select estado from vehiculos where id = $2) estado,
    (select count(*) from cargos where renta_id = $1) cargos,
    (select count(*) from registros_km where renta_id = $1 and origen = 'entrega') km`, [rentaId, id('v23')])
  const kmEntrega = (await one('select km_entrega from rentas where id = $1', [rentaId])).km_entrega
  await q("select finalizar_renta($1, $2, 'devuelto')", [rentaId, kmEntrega + 300])
  const fin = await one('select (select estado from vehiculos where id = $1) estado, (select finalizada_por from rentas where id = $2) por', [id('v23'), rentaId])
  await db.exec('reset role')
  const acciones = (await q('select distinct accion from auditoria where usuario_id = $1 order by 1', [id(OPERADOR)])).map((x) => x.accion)
  ok(tras.estado === 'rentado' && num(tras.cargos) === 1 && num(tras.km) === 1 && kmEntrega === seed.vehicles[22].currentKm,
    'iniciar_renta: coche rentado, primer cargo y km de entrega tomado del coche', JSON.stringify(tras))
  ok(fin.estado === 'disponible' && fin.por === id(OPERADOR), 'finalizar_renta: coche disponible y queda quién la cerró')
  ok(acciones.join() === 'Finalizó renta,Inició renta', 'la bitácora dice qué acción fue', acciones.join())
})

console.log('\nPermisos · admin')
await como(ADMIN, async () => {
  await q("update vehiculos set estado = 'baja' where id = $1", [id('v23')])
  await q("update vehiculos set estado = 'disponible' where id = $1", [id('v23')])
  ok((await one('select estado from vehiculos where id = $1', [id('v23')])).estado === 'disponible', 'da de baja y reactiva un coche')
})
await como(ADMIN, async () => {
  ok((await cuenta('gastos')) === seed.expenses.length && (await cuenta('auditoria')) > 0, 've gastos y auditoría')
  const pago = seed.payments[0]
  await q("select cancelar_pago($1, 'Capturado dos veces')", [id(pago.id)])
  await q('select editar_renta($1, 2750, 6000)', [id('r10')])
  const r = await one('select tarifa_semanal, deposito from rentas where id = $1', [id('r10')])
  const c = await one('select cancelado_por from pagos where id = $1', [id(pago.id)])
  ok(c.cancelado_por === id(ADMIN) && num(r.tarifa_semanal) === 2750 && num(r.deposito) === 6000, 'cancela pagos y edita tarifas')
  await q("select guardar_usuario($1, 'Mariana Poot', 'admin', '{finanzas.editar}', false)", [id('u5')])
  ok((await one('select activo from usuarios where id = $1', [id('u5')])).activo === false, 'administra usuarios')
})

console.log('\nPermisos · por usuario')
// Cada rechazo va en su propia sesión: dentro de una transacción, el primer error invalida lo que sigue.
const rechazaComo = (u, sql, params = []) => como(u, () => intenta(() => q(sql, params))).then((e) => e?.message ?? 'la base lo aceptó')
const guardar = "select guardar_usuario($1, $2, $3, $4, $5)"

await como(CON_FINANZAS, async () => {
  ok((await cuenta('gastos')) === seed.expenses.length && (await cuenta('auditoria')) === 0, 'un operador con finanzas ve gastos, pero no la bitácora')
})
ok(/Sin permiso/.test(await rechazaComo(CON_FINANZAS, 'select editar_renta($1, 1, 1)', [id('r01')])), 'y sigue sin editar tarifas')
await como(SUPER, async () => {
  ok((await cuenta('gastos')) === seed.expenses.length && (await cuenta('auditoria')) > 0, 'el superadmin lo ve todo sin lista de permisos')
  await q(guardar, [id(OPERADOR), 'Lupita May', 'admin', ['finanzas.ver', 'cobranza.cancelar_pago', 'finanzas.ver'], true])
  const u = await one('select permisos from usuarios where id = $1', [id(OPERADOR)])
  ok(u.permisos.join() === 'cobranza.ver,cobranza.editar,cobranza.cancelar_pago,finanzas.ver', 'otorga permisos sueltos con lo que requieren (en el orden del catálogo y sin repetir)', u.permisos.join())
  await q(guardar, [id(ADMIN), 'Jorge Pech', 'superadmin', ['finanzas.ver'], true])
  const j = await one('select rol, permisos from usuarios where id = $1', [id(ADMIN)])
  ok(j.rol === 'superadmin' && j.permisos.length === 0, 'nombra a otro superadmin (sin lista)')
})
ok(/tu propio rol/.test(await rechazaComo(SUPER, guardar, [id(SUPER), 'Ana Canul', 'admin', [], true])), 'el superadmin no se quita su propio rol')
ok(/Solo un superadmin puede modificar/.test(await rechazaComo(ADMIN, guardar, [id(SUPER), 'Ana', 'superadmin', [], false])), 'un admin no toca al superadmin')
ok(/Solo un superadmin puede nombrar/.test(await rechazaComo(ADMIN, guardar, [id(OPERADOR), 'Lupita May', 'superadmin', [], true])), 'ni nombra superadmins')
ok(/tu propio rol/.test(await rechazaComo(ADMIN, guardar, [id(ADMIN), 'Jorge Pech', 'admin', [], true])), 'ni se quita sus propios permisos')
await como(ADMIN, async () => {
  const { permisos } = await one('select permisos from usuarios where id = $1', [id(ADMIN)])
  await q(guardar, [id(ADMIN), 'Jorge Pech Canché', 'admin', permisos, true])
  ok((await one('select nombre from usuarios where id = $1', [id(ADMIN)])).nombre === 'Jorge Pech Canché', 'pero sí cambia su nombre')
})

// Un admin al que le quitaron todo salvo "usuarios", frente a Mariana (finanzas y orion) y Lupita (plantilla Operador)
const conAdminLimitado = (fn) => como(SUPER, async () => {
  await q(guardar, [id(ADMIN), 'Jorge Pech', 'admin', ['usuarios.editar'], true])
  await q(guardar, [id('u5'), 'Mariana Poot', 'admin', ['finanzas.ver', 'orion.ver'], true])
  await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: id(ADMIN), role: 'authenticated' })])
  return fn()
})
const msg = (e) => e?.message ?? 'la base lo aceptó'
ok(/que tú no tienes/.test(msg(await conAdminLimitado(() => intenta(() => q(guardar, [id(OPERADOR), 'Lupita May', 'admin', ['finanzas.ver'], true]))))), 'nadie otorga permisos que no tiene')
ok(/que tú no tienes/.test(msg(await conAdminLimitado(() => intenta(() => q("select validar_usuario(null, 'admin', '{finanzas.ver}')"))))), 'tampoco al crear una cuenta')
await conAdminLimitado(async () => {
  await q(guardar, [id('u5'), 'Mariana Poot', 'admin', ['finanzas.ver'], true])
  ok((await one('select permisos from usuarios where id = $1', [id('u5')])).permisos.join() === 'finanzas.ver', 'pero sí conserva o quita los que el otro ya tenía')
})

console.log('\nPermisos · usuario nuevo')
{
  await insert('auth.users', { id: id('nuevo'), email: 'Nuevo@Empresa.mx', raw_user_meta_data: { nombre: 'Persona Nueva' } })
  const perfil = await one('select nombre, correo, rol, permisos, activo from usuarios where id = $1', [id('nuevo')])
  ok(perfil.rol === 'admin' && perfil.permisos.length === 0 && perfil.activo === false && perfil.correo === 'nuevo@empresa.mx' && perfil.nombre === 'Persona Nueva',
    'al crear la cuenta nace un perfil inactivo y sin permisos')
  await como('nuevo', async () => {
    ok((await cuenta('vehiculos')) === 0 && (await cuenta('usuarios')) === 1, 'inactivo no ve nada salvo su propio perfil')
    ok(/permission denied/.test((await intenta(() => q('select generar_cargos()')))?.message), 'ni genera cargos')
  })
}

console.log('\nPermisos · borrar usuario')
{
  const borrar = 'select borrar_usuario($1)'
  ok(/Solo un superadmin/.test(await rechazaComo(ADMIN, borrar, [id('nuevo')])), 'un admin (aun con usuarios.editar) no borra usuarios')
  ok(/tu propia cuenta/.test(await rechazaComo(SUPER, borrar, [id(SUPER)])), 'el superadmin no se borra a sí mismo')
  const conHistorial = (await one('select registrado_por id from pagos where registrado_por <> $1 limit 1', [id(SUPER)])).id
  ok(/movimientos registrados/.test(await rechazaComo(SUPER, borrar, [conHistorial])), 'ni borra a quien ya capturó algo (se desactiva)')
  const r = await como(SUPER, async () => {
    await q(guardar, [id(ADMIN), 'Jorge Pech', 'superadmin', [], true])
    // Un error aborta la transacción de como(): el intento fallido va en su savepoint.
    await q('savepoint s')
    const otroSuper = await intenta(() => q(borrar, [id(ADMIN)]))
    await q('rollback to savepoint s')
    await q(borrar, [id('nuevo')])
    const perfil = num((await one('select count(*) n from usuarios where id = $1', [id('nuevo')])).n)
    const bit = await one("select usuario_id, accion, operacion from auditoria where tabla = 'usuarios' and registro_id = $1 order by id desc limit 1", [id('nuevo')])
    await q('reset role') // auth.users no la lee authenticated
    const cuenta = num((await one('select count(*) n from auth.users where id = $1', [id('nuevo')])).n)
    return { otroSuper: otroSuper?.message ?? '', perfil, cuenta, bit }
  })
  ok(/a un superadmin/.test(r.otroSuper), 'ni a otro superadmin', r.otroSuper)
  ok(r.perfil === 0 && r.cuenta === 0, 'borra una cuenta sin historial: el perfil y la cuenta de Auth', JSON.stringify(r))
  ok(r.bit?.operacion === 'baja' && r.bit.accion === 'Borró usuario' && r.bit.usuario_id === id(SUPER), 'y la baja queda en la bitácora', JSON.stringify(r.bit))
}

console.log('\nDepósito')
{
  // Renta de 3 semanas sin pagos (9,000) con depósito de 5,000: entregada en domingo (no se cobra) hace dos semanas.
  const rentaDe3Semanas = async (u) => (await one("select iniciar_renta($1, $2, 3000, 5000, date_trunc('week', hoy_merida())::date - 15) id", [id('v23'), id('d24')])).id
  const saldo = async (renta) => num((await one('select saldo from v_saldos_rentas where renta_id = $1', [renta])).saldo)
  await como(OPERADOR, async () => {
    const renta = await rentaDe3Semanas()
    const antes = await saldo(renta)
    const aplicado = num((await one("select finalizar_renta($1, $2, 'aplicado') n", [renta, seed.vehicles[22].currentKm + 900])).n)
    const p = await one("select monto, metodo, registrado_por from pagos where renta_id = $1", [renta])
    ok(antes === 9000 && aplicado === 5000 && (await saldo(renta)) === 4000 && p.metodo === 'deposito' && p.registrado_por === id(OPERADOR),
      'aplicarlo al finalizar registra el pago y baja el saldo', JSON.stringify({ antes, aplicado, p }))
  })
  await como(OPERADOR, async () => {
    const renta = await rentaDe3Semanas()
    await insert('pagos', { renta_id: renta, fecha: '2026-11-01', monto: 8000, metodo: 'efectivo' })
    const aplicado = num((await one("select finalizar_renta($1, $2, 'aplicado') n", [renta, seed.vehicles[22].currentKm + 900])).n)
    ok(aplicado === 1000 && (await saldo(renta)) === 0, 'nunca aplica más que el adeudo (el resto se devuelve)', String(aplicado))
  })
  await como(OPERADOR, async () => {
    const renta = await rentaDe3Semanas()
    await q("select finalizar_renta($1, $2, 'retenido')", [renta, seed.vehicles[22].currentKm + 900])
    const sigue = await saldo(renta)
    const aplicado = num((await one("select resolver_deposito($1, 'aplicado') n", [renta])).n)
    const despues = await saldo(renta)
    const e = await intenta(() => q("select resolver_deposito($1, 'devuelto')", [renta]))
    ok(sigue === 9000 && aplicado === 5000 && despues === 4000 && /ya no está retenido/.test(e?.message), 'uno retenido se aplica después, una sola vez', e?.message)
  })
  await como(OPERADOR, async () => {
    const renta = await rentaDe3Semanas()
    const pago = (monto) => insert('pagos', { renta_id: renta, fecha: '2026-11-01', monto, metodo: 'deposito' })
    // Un error aborta la transacción de como(): cada intento fallido va en su savepoint.
    const rechazado = async (monto) => {
      await q('savepoint intento')
      const e = await intenta(() => pago(monto))
      await q(e ? 'rollback to savepoint intento' : 'release savepoint intento')
      return e
    }
    const demasiado = await rechazado(6000)
    await pago(3000)
    const resto = await rechazado(2500)
    await pago(2000)
    ok(/solo tiene/.test(demasiado?.message) && /solo tiene/.test(resto?.message) && (await saldo(renta)) === 4000,
      'un pago de depósito a mano nunca pasa de lo que queda del depósito', resto?.message)
  })
}

console.log('\nCorrección de cargos')
{
  const cargo = id(seed.charges.find((c) => c.rentalId === 'r01').id)
  const renta = id('r01')
  ok(/Sin permiso/.test(await rechazaComo(OPERADOR, "select cancelar_cargo($1, 'x')", [cargo])), 'la plantilla Operador no cancela cargos')
  await como(ADMIN, async () => {
    const r = await db.query('update cargos set monto = 1 where id = $1', [cargo])
    ok(r.affectedRows === 0, 'nadie edita un cargo directo, solo por RPC')
  })
  await como(ADMIN, async () => {
    const antes = num((await one('select saldo from v_saldos_rentas where renta_id = $1', [renta])).saldo)
    const monto = num((await one('select monto from cargos where id = $1', [cargo])).monto)
    await q("select corregir_cargo($1, $2, 'Renta semana 1 (tarifa acordada)', 'Se acordó descuento')", [cargo, monto - 500])
    const corregido = num((await one('select saldo from v_saldos_rentas where renta_id = $1', [renta])).saldo)
    await q("select cancelar_cargo($1, 'Semana que no se usó el coche')", [cargo])
    const cancelado = num((await one('select saldo from v_saldos_rentas where renta_id = $1', [renta])).saldo)
    // generar_cargos ya no la llama la app, solo la tarea programada (sin rol de la API).
    await db.exec('reset role')
    const regenera = (await one("select generar_cargos('2026-10-08', $1) n", [renta])).n
    await db.exec('set local role authenticated')
    const acc = (await q("select accion from auditoria where tabla = 'cargos' and operacion = 'cambio' and registro_id = $1 order by id", [cargo])).map((x) => x.accion)
    ok(antes - corregido === 500 && corregido - cancelado === monto - 500 && regenera === 0,
      'corregir baja el saldo, cancelar lo quita y generar_cargos no lo vuelve a crear', JSON.stringify({ antes, corregido, cancelado, regenera }))
    ok(acc.join() === 'Corrigió cargo: Se acordó descuento,Canceló cargo', 'el motivo queda en la bitácora', acc.join())
    const e = await intenta(() => q("select corregir_cargo($1, 10, 'x', 'y')", [cargo]))
    ok(/cancelado/.test(e?.message), 'un cargo cancelado ya no se corrige')
  })
}

console.log('\nPrecio de compra')
await como(OPERADOR, async () => {
  ok(/permission denied/.test((await intenta(() => q('select precio_compra from vehiculos limit 1')))?.message), 'sin finanzas no se lee el precio de compra')
})
await como(OPERADOR, async () => {
  const filas = await q('select id, placas, km_actual, fecha_compra from vehiculos')
  ok(filas.length === 30 && (await q('select * from precios_compra()')).length === 0, 'pero sí el resto del coche; precios_compra() le llega vacía')
})
await como(CON_FINANZAS, async () => {
  ok((await q('select * from precios_compra()')).length === 30, 'con el permiso de finanzas llegan los 30 precios')
})
ok(/permiso de finanzas/.test(await rechazaComo(OPERADOR, "update vehiculos set precio_compra = 1 where id = $1", [id('v01')])), 'sin el permiso no lo cambia directo')
await como(OPERADOR, async () => {
  const antes = (await (async () => { await db.exec('reset role'); const r = await one('select precio_compra from vehiculos where id = $1', [id('v01')]); await db.exec('set local role authenticated'); return r })()).precio_compra
  const v = seed.vehicles[0]
  await q('select guardar_vehiculo($1, $2)', [id('v01'), { unidad: v.unit ?? null, marca: v.brand, modelo: v.model, anio: v.year, placas: v.plates, color: 'Rojo', vin: v.vin, notas: 'x', precio_compra: 1, fecha_compra: v.purchaseDate, km: v.currentKm + 50 }])
  await db.exec('reset role')
  const d = await one('select precio_compra, color, km_actual from vehiculos where id = $1', [id('v01')])
  ok(num(d.precio_compra) === num(antes) && d.color === 'Rojo' && d.km_actual === v.currentKm + 50, 'al editar el coche, guardar_vehiculo conserva el precio y registra el km', JSON.stringify(d))
})

console.log('\nEscrituras de varios pasos')
await como(OPERADOR, async () => {
  const c = await one('select guardar_conductor(null, $1, $2) id', [{ nombre: 'Prueba Uno', telefono: '999' }, [{ nombre: 'Mamá', parentesco: 'Madre' }, { nombre: ' ' }]])
  await q('select guardar_conductor($1, $2, $3)', [c.id, { nombre: 'Prueba Uno', telefono: '999' }, [{ nombre: 'Papá' }, { nombre: 'Tía' }]])
  const refs = (await q('select nombre from referencias_conductor where conductor_id = $1 order by orden', [c.id])).map((r) => r.nombre)
  ok(refs.join() === 'Papá,Tía', 'guardar_conductor reemplaza las referencias completas', refs.join())
})
// Un error dentro de la RPC revierte todo lo que hizo: las referencias que alcanzó a borrar siguen ahí.
await como(OPERADOR, async () => {
  await db.exec('savepoint antes')
  const c = await one('select guardar_conductor(null, $1, $2) id', [{ nombre: 'Prueba Dos' }, [{ nombre: 'Mamá' }]])
  await db.exec('savepoint intento')
  const e = await intenta(() => q('select guardar_conductor($1, $2, $3)', [c.id, { nombre: '' }, [{ nombre: 'Otro' }]]))
  await db.exec('rollback to savepoint intento')
  const refs = (await q('select nombre from referencias_conductor where conductor_id = $1', [c.id])).map((r) => r.nombre)
  ok(/nombre/.test(e?.message) && refs.join() === 'Mamá', 'si algo falla no guarda nada a medias', `${e?.message} · ${refs.join()}`)
})
await como(OPERADOR, async () => {
  const incidente = randomUUID()
  const a1 = await archivo('fotos/a.jpg', OPERADOR), a2 = await archivo('fotos/b.jpg', OPERADOR)
  const datos = { vehiculo_id: id('v01'), conductor_id: id(seed.rentals.find((r) => r.vehicleId === 'v01' && r.status === 'activa').driverId), fecha: '2026-11-10', tipo: 'Rayón', costo: 800, responsable: 'conductor' }
  const fotos = [{ archivo_id: a1, etiqueta: 'Puerta' }, { archivo_id: a2, etiqueta: 'Defensa', con_danio: true }]
  await q('select registrar_incidente($1, $2, $3)', [incidente, datos, fotos])
  await q('select registrar_incidente($1, $2, $3)', [incidente, datos, fotos]) // reintento
  const r = await one('select (select count(*) from incidentes where id = $1) n, (select count(*) from fotos where incidente_id = $1) f, (select renta_id from incidentes where id = $1) renta', [incidente])
  ok(num(r.n) === 1 && num(r.f) === 2 && r.renta === id('r01'), 'registrar_incidente guarda fotos, liga la renta y un reintento no duplica', JSON.stringify(r))
})
await como(OPERADOR, async () => {
  const servicio = randomUUID()
  const km = seed.vehicles[0].currentKm + 100
  const tipo = (await one("select id from tipos_servicio where nombre = 'Cambio de llantas'")).id
  await q('select registrar_servicio($1, $2, $3)', [servicio, { vehiculo_id: id('v01'), tipo_servicio_id: tipo, fecha: '2026-11-15', km, costo: 6000, reinicia_contador: false },
    [{ posicion: 'DI', marca: 'Michelin', anio_dot: 2026 }, { posicion: 'DD', marca: 'Michelin', anio_dot: 2026 }]])
  const ll = await q("select posicion, marca, retirada_en is null vigente from llantas where vehiculo_id = $1 and posicion in ('DI', 'DD') order by vigente, posicion", [id('v01')])
  const v = await one('select km_actual from vehiculos where id = $1', [id('v01')])
  ok(ll.length === 4 && ll.filter((x) => x.vigente).every((x) => x.marca === 'Michelin') && v.km_actual === km,
    'registrar_servicio retira las llantas cambiadas, instala las nuevas y sube el km', JSON.stringify(ll))
})
await como(OPERADOR, async () => {
  const insp = randomUUID()
  const km = seed.vehicles[22].currentKm + 10
  await q('select registrar_inspeccion($1, $2, $3)', [insp, { vehiculo_id: id('v23'), tipo: 'entrega', fecha: '2026-11-15', km, combustible: 6 }, [{ archivo_id: await archivo('fotos/c.jpg', OPERADOR), etiqueta: 'Frente' }]])
  const r = await one("select (select count(*) from fotos where inspeccion_id = $1) f, (select count(*) from registros_km where vehiculo_id = $2 and km = $3 and origen = 'entrega') k", [insp, id('v23'), km])
  ok(num(r.f) === 1 && num(r.k) === 1, 'registrar_inspeccion guarda fotos y la lectura de km')
})

console.log('\nOrión GPS')
{
  // Dos coches sin equipo ligado (que no estén de baja): uno se reconoce por placas, otro por número de unidad.
  const [a, b] = await q("select id, placas, unidad, km_actual from vehiculos where estado <> 'baja' and orion_equipo_id is null and unidad is not null and id <> all($1) order by placas limit 2", [[id('v01'), id('v23')]])
  const placasConGuiones = a.placas.toLowerCase().replace(/^(...)(.*)$/, '$1-$2')
  const equipos = (kmA, kmB, vel = 40) => JSON.stringify([
    { id: '9001', nombre: 'Equipo A', placas: placasConGuiones, estado: 'online', lat: 20.97, lng: -89.62, velocidad: vel, odometro: kmA, datos: { x: 1 } },
    { id: '9002', nombre: b.unidad.replace('-', ' '), placas: null, estado: 'offline', lat: 21, lng: -89.6, odometro: kmB },
    { id: '9003', nombre: 'Sin coche', placas: 'ZZZ999' },
  ])
  // Las sincronizaciones de la demo se mandan al pasado para que no cuenten como "la de esta hora".
  await q("update orion_sincronizaciones set iniciada_en = iniciada_en - interval '1 day'")
  const n0 = num((await one('select count(*) n from orion_sincronizaciones')).n)
  const r1 = await one('select orion_guardar($1::jsonb, true) r', [equipos(a.km_actual + 120, b.km_actual - 10)])
  const pos = Object.fromEntries((await q('select orion_equipo_id, vehiculo_id from gps_posiciones')).map((p) => [p.orion_equipo_id, p.vehiculo_id]))
  ok(pos['9001'] === a.id && pos['9002'] === b.id && pos['9003'] === null, 'liga equipos por placas (sin guiones/minúsculas) o por unidad', JSON.stringify(pos))
  const sync = await one("select estado, vehiculos_actualizados n, lecturas_descartadas d from orion_sincronizaciones order by iniciada_en desc limit 1")
  const kmA = await one('select km_actual from vehiculos where id = $1', [a.id])
  ok(kmA.km_actual === a.km_actual + 120 && sync.estado === 'ok' && sync.n === 1 && sync.d.length === 1 && /menor/.test(sync.d[0].motivo),
    'registra el km de Orión y descarta lecturas menores al actual', JSON.stringify({ r1: r1.r, sync, kmA }))

  await q('select orion_guardar($1::jsonb, true)', [equipos(a.km_actual + 200, null, 80)])
  const tras = await one("select (select km_actual from vehiculos where id = $1) km, (select velocidad from gps_posiciones where orion_equipo_id = '9001') vel, (select count(*) from orion_sincronizaciones) - $2 s", [a.id, n0])
  ok(tras.km === a.km_actual + 120 && num(tras.vel) === 80 && num(tras.s) === 1, 'cada minuto actualiza posiciones, pero el km solo una vez por hora', JSON.stringify(tras))

  await q("update orion_sincronizaciones set iniciada_en = iniciada_en - interval '2 hours'")
  await q('select orion_guardar($1::jsonb, true)', [equipos(a.km_actual + 200, null)])
  const hoy = await q("select km from registros_km where vehiculo_id = $1 and origen = 'orion'", [a.id])
  ok(hoy.length === 1 && hoy[0].km === a.km_actual + 200, 'un solo registro de Orión por coche y día, que se va subiendo', JSON.stringify(hoy))

  await q("update orion_sincronizaciones set iniciada_en = iniciada_en - interval '2 hours'")
  await q('select orion_guardar($1::jsonb, true)', [JSON.stringify([{ id: '9001', placas: a.placas, odometro: a.km_actual + 99999 }])])
  const salto = await one("select lecturas_descartadas d from orion_sincronizaciones order by iniciada_en desc limit 1")
  ok(salto.d.some((x) => /salto/.test(x.motivo)), 'descarta saltos absurdos de kilometraje', JSON.stringify(salto.d))

  await q('select orion_guardar($1::jsonb, false)', [equipos(null, null)])
  ok(num((await one("select count(*) n from orion_sincronizaciones")).n) === n0 + 3, 'sin ORION_REGISTRAR_KM solo guarda posiciones')

  await q("select orion_error('Orión respondió 500')"); await q("select orion_error('Orión respondió 500')")
  ok(num((await one("select count(*) n from orion_sincronizaciones where estado = 'error'")).n) === 1, 'los errores se anotan una vez por hora')

  // Nombres como vienen de Orión: "C-10 YNN-954-H", placas vacías o equivocadas.
  await q('update vehiculos set orion_equipo_id = null')
  const [c, e] = await q("select id, placas, unidad from vehiculos where orion_equipo_id is null and unidad ~ '^C-\\d+$' and id <> all($1) order by placas limit 2", [[a.id, b.id]])
  const liga = (nombre, placas) => one('select orion_vehiculo($1, $2, $3) v', ['8000', nombre, placas]).then((r) => r.v)
  const sinUnidad = await one("select id, placas from vehiculos where orion_equipo_id is null and id <> all($1) order by placas limit 1", [[a.id, b.id, c.id, e.id]])
  ok(await liga(`${c.unidad} ${c.placas}`, null) === c.id
     && await liga(`${e.unidad}  KIA K3 2025`, 'UVA-605-M') === e.id
     && await liga(`MG BCO ${sinUnidad.placas}`, null) === sinUnidad.id
     && await liga(`${c.unidad}9 XXX-000-X`, null) !== c.id
     && await liga('LAMBO URUS', null) === null,
     'reconoce unidad o placas dentro del nombre del equipo (C-1 no es C-19)')

  ok(await como(OPERADOR, async () => num((await one('select count(*) n from gps_posiciones')).n)) === 3, 'el personal ve las posiciones')
  ok(/denied|permiso/.test(await rechazaComo(OPERADOR, "select orion_guardar('[]'::jsonb, true)")), 'el personal no puede llamar orion_guardar')
  ok(/denied|policy|permiso/.test(await rechazaComo(OPERADOR, "update gps_posiciones set lat = 0")), 'ni escribir posiciones directo')
}

// ============================================================
// Permisos por módulo (migración 20261122000100). Lo que se puede, se recorre desde el catálogo:
// un permiso nuevo queda probado sin escribir pruebas nuevas.
// ============================================================

console.log('\nPermisos por módulo · catálogo')
{
  const db_ = await q('select clave, modulo, nombre, descripcion, requiere from catalogo_permisos order by orden')
  const app = PERMISSIONS.map((p) => ({ clave: p.key, modulo: p.module, nombre: p.label, descripcion: p.hint, requiere: [...p.requires] }))
  ok(JSON.stringify(db_) === JSON.stringify(app), 'el catálogo de la app (permissions.ts) es igual al de la base, en el mismo orden',
    JSON.stringify(db_.filter((x, i) => JSON.stringify(x) !== JSON.stringify(app[i])).map((x) => x.clave)))
  const plantillas = await q('select nombre, permisos from plantillas_permisos order by orden')
  ok(JSON.stringify(plantillas) === JSON.stringify(seed.templates.map((t) => ({ nombre: t.name, permisos: t.permissions }))),
    'las plantillas de la demo (mock.ts) son las que siembra la migración')
  const norm = (await one("select normalizar_permisos('{cobranza.cancelar_pago,flota.ver,flota.ver}') p")).p
  ok(norm.join() === withRequired(['cobranza.cancelar_pago', 'flota.ver']).join(), 'normalizar_permisos agrega lo que requiere, igual que la app', norm.join())
  await rechaza('un permiso que no está en el catálogo no se guarda', () => db.query("update usuarios set permisos = '{finanzas}' where id = $1", [id('u4')]), /desconocido/)
  await rechaza('ni en una plantilla', () => db.query("update plantillas_permisos set permisos = '{flota.borrar}'"), /desconocido/)
  await rechaza('ya no existe el rol operador', () => db.query("update usuarios set rol = 'operador' where id = $1", [id('u4')]), /usuarios_rol_check/)
}

console.log('\nPermisos por módulo · tablas')
{
  const tablas = (await q("select c.relname t, c.relrowsecurity rls from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'"))
  const conLeer = new Set((await q("select tablename from pg_policies where schemaname = 'public' and policyname = 'leer'")).map((x) => x.tablename))
  const sinRegla = tablas.filter((x) => !x.rls || !conLeer.has(x.t)).map((x) => x.t)
  ok(sinRegla.length === 0, 'toda tabla tiene RLS y su política de lectura (definir_acceso)', sinRegla.join())
  const borrables = (await q(`select table_name from information_schema.role_table_grants
    where table_schema = 'public' and privilege_type = 'DELETE' and grantee in ('anon', 'authenticated')`)).map((x) => x.table_name)
  ok(borrables.length === 0, 'ninguna tabla se puede borrar desde la app', borrables.join())
}

// Corre fn como un admin con exactamente esos permisos (más lo que requieren), y revierte.
const PRUEBA = 'u4'
const comoCon = async (perms, fn) => {
  await db.exec('begin')
  try {
    await db.query("update usuarios set rol = 'admin', permisos = $2 where id = $1", [id(PRUEBA), perms])
    await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: id(PRUEBA), role: 'authenticated' })])
    await db.exec('set local role authenticated')
    return await fn()
  } finally {
    await db.exec('rollback')
  }
}
const intentaCon = (perms, sql, params = []) => comoCon(perms, () => intenta(() => q(sql, params))).then((e) => e?.message ?? '')

console.log('\nPermisos por módulo · lectura')
{
  const ve = (perms, tablas) => comoCon(perms, async () => Object.fromEntries(await Promise.all(tablas.map(async (t) => [t, await cuenta(t)]))))
  const sinNada = await ve([], ['vehiculos', 'conductores', 'registros_km', 'tipos_servicio', 'rentas', 'cargos', 'pagos', 'servicios', 'incidentes', 'inspecciones', 'gastos', 'auditoria'])
  ok(sinNada.vehiculos === 30 && sinNada.conductores === 24 && sinNada.registros_km > 0 && sinNada.tipos_servicio > 0,
    'sin permisos, un usuario activo ve los datos básicos (coches, conductores, km y catálogos)', JSON.stringify(sinNada))
  ok(['rentas', 'cargos', 'pagos', 'servicios', 'incidentes', 'inspecciones', 'gastos', 'auditoria'].every((t) => sinNada[t] === 0),
    'pero nada de rentas, cobranza, taller, incidentes, inspecciones, finanzas ni bitácora')
  const basicas = await comoCon([], async () => num((await one('select count(*) n from rentas_basicas()')).n))
  ok(basicas === 27, 'qué coche tiene quién (rentas_basicas, sin tarifa ni depósito) sí lo ve todo el personal', String(basicas))

  const consulta = seed.templates.find((t) => t.name === 'Consulta').permissions
  const c = await ve(consulta, ['servicios', 'incidentes', 'inspecciones', 'rentas', 'cargos', 'pagos', 'gastos'])
  ok(c.servicios > 0 && c.incidentes > 0 && c.inspecciones > 0 && c.rentas === 0 && c.cargos === 0 && c.pagos === 0 && c.gastos === 0,
    'la plantilla Consulta ve taller, incidentes e inspecciones, pero no rentas, cobranza ni finanzas', JSON.stringify(c))
  const r = await ve(['rentas.ver'], ['rentas', 'cargos', 'pagos', 'gastos'])
  ok(r.rentas === 27 && r.cargos === 0 && r.pagos === 0 && r.gastos === 0, 'rentas.ver ve las rentas con tarifa, pero no los pagos', JSON.stringify(r))
  const f = await ve(['finanzas.ver'], ['rentas', 'cargos', 'pagos', 'gastos', 'servicios', 'incidentes', 'auditoria'])
  ok(f.rentas > 0 && f.cargos > 0 && f.pagos > 0 && f.gastos > 0 && f.servicios > 0 && f.incidentes > 0 && f.auditoria === 0,
    'finanzas.ver lee lo que necesita para el estado de resultados', JSON.stringify(f))
}

console.log('\nPermisos por módulo · escritura')
{
  // Cada acción con el permiso que la abre. Sin él: "Sin permiso". Con él (y nada más), la base sí la intenta
  // (falla después por los datos de prueba, que son ids que no existen).
  const u = () => randomUUID()
  const ACCIONES = [
    ['flota.editar', 'select guardar_vehiculo(null, $1)', [{}]],
    ['conductores.editar', "select guardar_conductor(null, $1, '[]'::jsonb)", [{}]],
    ['rentas.editar', 'select iniciar_renta($1, $2, 3000)', [u(), u()]],
    ['rentas.editar', "select finalizar_renta($1, 1, 'devuelto')", [u()]],
    ['rentas.editar', "select pausar_renta($1, 'x')", [u()]],
    ['rentas.editar', 'select reanudar_renta($1)', [u()]],
    ['rentas.editar', "select resolver_deposito($1, 'devuelto')", [u()]],
    ['rentas.tarifa', 'select editar_renta($1, 1, 1)', [u()]],
    ['cobranza.cancelar_pago', "select cancelar_pago($1, 'x')", [u()]],
    ['cobranza.corregir', "select corregir_cargo($1, 1, 'x', 'y')", [u()]],
    ['cobranza.corregir', "select cancelar_cargo($1, 'x')", [u()]],
    ['mantenimiento.editar', 'select registrar_servicio($1, $2)', [u(), {}]],
    ['mantenimiento.corregir_km', "select corregir_km($1, 1, 'x')", [u()]],
    ['mantenimiento.editar', "select editar_servicio($1, $2, 'x')", [u(), {}]],
    ['incidentes.editar', 'select registrar_incidente($1, $2)', [u(), {}]],
    ['incidentes.editar', 'select marcar_multas_revisadas($1)', [[u()]]],
    ['incidentes.editar', "select agregar_fotos_incidente($1, '[]'::jsonb)", [u()]],
    ['inspecciones.editar', 'select registrar_inspeccion($1, $2)', [u(), {}]],
    ['finanzas.editar', "select cancelar_gasto($1, 'x')", [u()]],
    ['flota.seguros', 'select guardar_poliza(null, $1)', [{}]],
    ['flota.seguros', "select cancelar_poliza($1, 'x')", [u()]],
    ['usuarios.editar', "select guardar_usuario($1, 'x', 'admin', '{}', true)", [u()]],
    ['usuarios.editar', "select guardar_plantilla(null, 'Prueba', '', '{}', true)", []],
  ]
  const todos = PERMISSIONS.map((p) => p.key)
  const fallan = []
  for (const [perm, sql, params] of ACCIONES) {
    // Todo menos ese permiso (y lo que depende de él): sigue sin poder.
    const sin = todos.filter((p) => !withRequired([p]).includes(perm))
    const sinEl = await intentaCon(sin, sql, params)
    const conEl = await intentaCon([perm], sql, params)
    if (!/Sin permiso/.test(sinEl) || /Sin permiso/.test(conEl)) fallan.push(`${sql} (${perm}): sin → "${sinEl}", con → "${conEl}"`)
  }
  ok(fallan.length === 0, `cada una de las ${ACCIONES.length} acciones exige exactamente su permiso`, fallan.join(' | '))

  const tabla = async (perms, sql, params) => comoCon(perms, async () => (await db.query(sql, params)).affectedRows)
  const cambia = "update vehiculos set notas = 'x' where id = $1"
  ok(await tabla(['flota.ver'], cambia, [id('v01')]) === 0 && await tabla(['flota.editar'], cambia, [id('v01')]) === 1,
    'ver no edita; editar sí (las políticas de escritura van por permiso)')
  ok(/row-level security/.test(await intentaCon(['cobranza.ver'], "insert into pagos (renta_id, fecha, monto, metodo) values ($1, '2026-10-14', 1, 'efectivo')", [id('r01')])),
    'cobranza.ver no registra pagos')
  ok(/row-level security/.test(await intentaCon(['flota.editar'], "insert into registros_km (vehiculo_id, fecha, km, origen) values ($1, '2026-11-20', 999999, 'manual')", [id('v01')])),
    'capturar km es de mantenimiento.editar')
  ok(/No tienes permiso para dar de baja/.test(await intentaCon(['flota.editar'], "update vehiculos set estado = 'baja' where id = $1", [id('v23')])),
    'dar de baja pide flota.baja aunque se pueda editar')
}

console.log('\nPermisos por módulo · nada se borra')
{
  const gasto = (await one('select id from gastos order by fecha limit 1')).id
  await comoCon(['finanzas.editar'], async () => {
    const antes = num((await one('select count(*) n from gastos where cancelado_en is null')).n)
    await q("select cancelar_gasto($1, 'Se capturó dos veces')", [gasto])
    const g = await one('select cancelado_por, motivo_cancelacion from gastos where id = $1', [gasto])
    const despues = num((await one('select count(*) n from gastos where cancelado_en is null')).n)
    ok(g.cancelado_por === id(PRUEBA) && g.motivo_cancelacion === 'Se capturó dos veces' && despues === antes - 1, 'un gasto se cancela con motivo y deja de contar')
    const e = await intenta(() => q("update gastos set monto = 1 where id = $1", [gasto]))
    ok(/ya está cancelado/.test(e?.message), 'y ya no se edita')
  })
  ok(/permission denied/.test(await intentaCon(['finanzas.editar'], 'delete from gastos where id = $1', [gasto])), 'borrar un gasto ya no se puede')

  const v = seed.vehicles[0]
  await comoCon(['mantenimiento.corregir_km', 'bitacora.ver'], async () => {
    const otra = await one("insert into registros_km (vehiculo_id, fecha, km, origen) values ($1, hoy_merida(), $2, 'manual') returning id", [id(v.id), v.currentKm + 90000])
    const subio = (await one('select km_actual from vehiculos where id = $1', [id(v.id)])).km_actual
    await q("select corregir_km($1, $2, 'Se tecleó un 9 de más')", [otra.id, v.currentKm + 100])
    const quedo = (await one('select km_actual from vehiculos where id = $1', [id(v.id)])).km_actual
    const acc = (await one("select accion from auditoria where tabla = 'registros_km' and registro_id = $1 and operacion = 'cambio'", [otra.id]))?.accion
    ok(subio === v.currentKm + 90000 && quedo === v.currentKm + 100 && acc === 'Corrigió km: Se tecleó un 9 de más',
      'una lectura mal capturada se corrige con motivo y el km del coche se recalcula', JSON.stringify({ subio, quedo, acc }))
  })
  const entrega = await one("select id from registros_km where origen = 'entrega' limit 1")
  ok(/parte de una renta/.test(await intentaCon(['mantenimiento.corregir_km'], "select corregir_km($1, 1, 'x')", [entrega.id])), 'las de entrega y recepción no se tocan')
}

console.log('\nPermisos por módulo · plantillas')
{
  const crea = "select guardar_plantilla(null, 'Patio', 'Recepción de coches', $1, true) id"
  const t = await comoCon(['usuarios.editar', 'inspecciones.editar'], async () => {
    const { id: tid } = await one(crea, [['inspecciones.editar']])
    return one('select permisos, activa from plantillas_permisos where id = $1', [tid])
  })
  ok(t.permisos.join() === 'inspecciones.ver,inspecciones.editar' && t.activa, 'se crea una plantilla con lo que requiere cada permiso', JSON.stringify(t))
  ok(/que tú no tienes/.test(await intentaCon(['usuarios.editar'], crea, [['finanzas.ver']])), 'nadie pone en una plantilla permisos que no tiene')
  ok(/Sin permiso/.test(await intentaCon(['usuarios.ver'], crea, [[]])), 'usuarios.ver las consulta pero no las edita')
  const n = await comoCon(['usuarios.ver'], async () => cuenta('plantillas_permisos'))
  ok(n === seed.templates.length, 'usuarios.ver sí las consulta', String(n))
}

console.log('\nPermisos por módulo · migración de los permisos de antes')
{
  // Base con las migraciones anteriores, usuarios con los permisos viejos y luego la migración nueva.
  const vieja = await baseDePrueba({ hasta: '20261122000100' })
  const alta = async (uid, correo, rol, permisos) => {
    await vieja.query('insert into auth.users (id, email) values ($1, $2)', [uid, correo])
    await vieja.query('update usuarios set rol = $2, permisos = $3, activo = true where id = $1', [uid, rol, permisos])
  }
  const [op, ad, su] = [randomUUID(), randomUUID(), randomUUID()]
  await alta(op, 'op@x.mx', 'operador', ['finanzas'])
  await alta(ad, 'ad@x.mx', 'admin', ['auditoria', 'bajas', 'cancelar_pagos', 'catalogos', 'corregir_registros', 'editar_rentas', 'finanzas', 'orion', 'usuarios'])
  await alta(su, 'su@x.mx', 'superadmin', [])
  await aplicarMigraciones(vieja, { desde: '20261122000100' })
  const r = Object.fromEntries((await vieja.query('select id, rol, permisos from usuarios')).rows.map((x) => [x.id, x]))
  const operador = seed.templates.find((t) => t.name === 'Operador').permissions
  ok(r[op].rol === 'admin' && r[op].permisos.join() === withRequired([...operador, 'finanzas.editar']).join(),
    'un operador pasa a admin con la plantilla Operador más sus permisos sueltos', r[op].permisos.join())
  ok(r[ad].rol === 'admin' && r[ad].permisos.length === PERMISSIONS.length, 'un admin con todo conserva todo', r[ad].permisos.join())
  ok(r[su].rol === 'superadmin' && r[su].permisos.length === 0, 'el superadmin no cambia')
  await vieja.close()
}

console.log('\nCargos de los lunes')
{
  ok(/permission denied/.test(await intentaCon(['cobranza.editar'], 'select generar_cargos()')), 'la app ya no genera cargos: solo la tarea programada')
  // La tarea corre hasta el domingo de la semana: el lunes crea la semana de cada renta activa, empiece el día que empiece.
  const sabado = '2026-10-24', lunes = '2026-10-26', domingo = '2026-11-01'
  await enTransaccion(async () => {
    const activas = num((await one("select count(*) n from rentas where estado = 'activa'")).n)
    await q('select generar_cargos($1)', [sabado]) // al día hasta antes de esa semana
    const n = (await one('select generar_cargos($1) n', [domingo])).n
    const fuera = num((await one("select count(*) n from cargos where tipo = 'renta' and periodo_inicio > $1", [domingo])).n)
    const enSemana = num((await one("select count(*) n from cargos where tipo = 'renta' and periodo_inicio between $1 and $2", [lunes, domingo])).n)
    ok(n === activas && fuera === 0 && enSemana === activas, `el lunes crea las ${activas} semanas que empiezan de lunes a domingo, ninguna después`, JSON.stringify({ n, fuera, enSemana }))
    ok((await one('select generar_cargos($1) n', [domingo])).n === 0, 'las demás noches de la semana no crean nada')
  })
  // Una semana cobrada el lunes que empieza después de la devolución se cancela sola al finalizar.
  await enTransaccion(async () => {
    const r = await one("select id, fecha_inicio, vehiculo_id from rentas where estado = 'activa' order by fecha_inicio limit 1")
    await q('select generar_cargos($1, $2)', [domingo, r.id])
    const ultima = await one("select id, periodo_inicio from cargos where renta_id = $1 and tipo = 'renta' order by periodo_inicio desc limit 1", [r.id])
    const km = (await one('select km_actual from vehiculos where id = $1', [r.vehiculo_id])).km_actual
    await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: id(ADMIN), role: 'authenticated' })])
    const antesDeEmpezar = (await one("select ($1::date - 1)::text d", [ultima.periodo_inicio])).d
    await q("select finalizar_renta($1, $2, 'devuelto', $3)", [r.id, km + 10, antesDeEmpezar])
    const c = await one('select cancelado_en, motivo_cancelacion from cargos where id = $1', [ultima.id])
    ok(c.cancelado_en && /antes de que empezara/.test(c.motivo_cancelacion), 'si la renta termina antes de que empiece la semana cobrada, esa semana se cancela', JSON.stringify(c))
  })
}

console.log('\nPausar rentas')
{
  // Renta de 7,000 por semana (1,000 por día) entregada hace 5 lunes y cobrada hasta el domingo de esta semana.
  const caso = (fn) => comoCon(['rentas.editar', 'cobranza.ver', 'bitacora.ver'], async () => {
    const f = await one('select (hoy_merida() - (extract(isodow from hoy_merida())::int - 1))::text lunes, hoy_merida()::text hoy')
    const dia = (n) => new Date(Date.parse(f.lunes) + n * 86400000).toISOString().slice(0, 10)
    const renta = (await one('select iniciar_renta($1, $2, 7000, 0, $3) id', [id('v23'), id('d24'), dia(-35)])).id
    const vigentes = () => q('select periodo_inicio::text ini, periodo_fin::text fin, monto::float from cargos where renta_id = $1 and cancelado_en is null order by 1', [renta])
    const comoTarea = async (sql, params) => {
      await db.exec('reset role')
      const r = await one(sql, params)
      await db.exec('set local role authenticated')
      return r
    }
    const generar = async (hasta) => (await comoTarea('select generar_cargos($1, $2) n', [hasta, renta])).n
    return fn({ renta, dia, vigentes, generar, comoTarea, hoy: f.hoy })
  })

  await caso(async ({ renta, dia, vigentes, generar }) => {
    const antes = await vigentes()
    await q("select pausar_renta($1, 'Baja del conductor', $2)", [renta, dia(-14)])
    const tras = await vigentes()
    const st = await one('select r.estado, v.estado coche from rentas r join vehiculos v on v.id = r.vehiculo_id where r.id = $1', [renta])
    ok(antes.length === 6 && tras.length === 3 && tras.at(-1).fin === dia(-15) && st.estado === 'activa' && st.coche === 'rentado',
      'pausar cancela las semanas desde esa fecha y el coche sigue asignado', JSON.stringify({ antes, tras, st }))
    ok(await generar(dia(20)) === 0, 'en pausa no se generan cargos')
    const acc = await one("select accion from auditoria where tabla = 'rentas' and registro_id = $1 order by id desc limit 1", [renta])
    ok(acc.accion === 'Pausó renta: Baja del conductor', 'queda en la bitácora con su motivo', acc.accion)
    // Reanudar el jueves de una semana que la pausa canceló.
    await q('select reanudar_renta($1, $2)', [renta, dia(-4)])
    const fin = await vigentes()
    ok(fin.length === 5 && fin[3].ini === dia(-4) && fin[3].fin === dia(-1) && fin[3].monto === 4000 && fin[4].ini === dia(0) && fin[4].monto === 7000,
      'reanudar cobra la parte hasta el domingo y luego semanas completas; la pausa no se cobra', JSON.stringify(fin))
    ok(await generar(dia(6)) === 0 && await generar(dia(13)) === 1, 'después sigue la semana normal del lunes, sin duplicar')
  })
  await caso(async ({ renta, dia, vigentes }) => {
    const antes = await vigentes()
    await q("select pausar_renta($1, 'x', $2)", [renta, dia(-12)])
    const media = await vigentes()
    await q('select reanudar_renta($1, $2)', [renta, dia(-12)])
    ok(media.length === 4 && media.at(-1).fin === dia(-8) && JSON.stringify(await vigentes()) === JSON.stringify(antes),
      'la semana en curso se queda completa, y reanudar el mismo día deja todo como estaba', JSON.stringify(media))
    for (const desde of [dia(-4), dia(-14)]) {
      await q("select pausar_renta($1, 'x', $2)", [renta, dia(-14)])
      await q('select reanudar_renta($1, $2)', [renta, desde])
    }
    const dos = await vigentes()
    ok(dos.reduce((a, c) => a + c.monto, 0) === antes.reduce((a, c) => a + c.monto, 0), 'pausar y reanudar varias veces no duplica ni pierde días', JSON.stringify(dos))
  })
  await caso(async ({ renta, dia, vigentes, generar, comoTarea }) => {
    await comoTarea('delete from cargos where renta_id = $1 and periodo_inicio >= $2', [renta, dia(-21)])
    await q("select pausar_renta($1, 'x', $2)", [renta, dia(-21)])
    await generar(dia(6))
    await q('select reanudar_renta($1, $2)', [renta, dia(0)])
    const c = await vigentes()
    ok(c.length === 3 && c[2].ini === dia(0) && c[2].monto === 7000, 'tras una pausa larga no se cobran las semanas que nunca se generaron', JSON.stringify(c))
  })
  await caso(async ({ renta, dia, vigentes, hoy }) => {
    await q("select pausar_renta($1, 'x', $2)", [renta, dia(-14)])
    const n = (await vigentes()).length
    await q("select finalizar_renta($1, (select km_actual from vehiculos where id = $3), 'devuelto', $2)", [renta, hoy, id('v23')])
    const v = await one('select estado from vehiculos where id = $1', [id('v23')])
    ok((await vigentes()).length === n && v.estado === 'disponible', 'una renta en pausa se puede finalizar sin cobrar la pausa')
  })
  const falla = (sql, dias = []) => caso(async ({ renta, dia }) => (await intenta(() => q(sql, [renta, ...dias.map(dia)])))?.message ?? '')
  ok(/motivo/.test(await falla("select pausar_renta($1, ' ')")) && /va del inicio/.test(await falla("select pausar_renta($1, 'x', $2)", [30]))
    && /no está en pausa/.test(await falla('select reanudar_renta($1)')), 'pide motivo y fecha válida, y solo se reanuda lo que está en pausa')
}

console.log('\nLista negra')
{
  const conductor = id('d24')
  ok(/Sin permiso/.test(await intentaCon(['conductores.editar'], "select vetar_conductor($1, 'x')", [conductor])), 'agregar a la lista negra pide su permiso')
  ok(/permiso de lista negra/.test(await intentaCon(['conductores.editar'], "update conductores set vetado_en = now(), vetado_por = $2, motivo_veto = 'x' where id = $1", [conductor, id(PRUEBA)])),
    'ni se puede marcar editando el conductor directo')
  const bloqueo = await comoCon(['conductores.lista_negra', 'rentas.editar', 'bitacora.ver'], async () => {
    await q("select vetar_conductor($1, 'Abandonó el coche')", [conductor])
    const v = await one('select vetado_por, motivo_veto from conductores where id = $1', [conductor])
    const acc = (await one("select accion from auditoria where tabla = 'conductores' and registro_id = $1 order by id desc limit 1", [conductor])).accion
    await q('savepoint s')
    const e = await intenta(() => q('select iniciar_renta($1, $2, 3000)', [id('v23'), conductor]))
    await q('rollback to savepoint s')
    await q("select quitar_veto($1, 'Pagó el adeudo')", [conductor])
    const renta = await one('select iniciar_renta($1, $2, 3000) id', [id('v23'), conductor])
    return { v, acc, e: e?.message, renta: !!renta.id }
  })
  ok(bloqueo.v.vetado_por === id(PRUEBA) && bloqueo.v.motivo_veto === 'Abandonó el coche' && bloqueo.acc === 'Agregó a lista negra: Abandonó el coche',
    'se agrega con motivo y queda en la bitácora', JSON.stringify(bloqueo))
  ok(/lista negra: Abandonó el coche/.test(bloqueo.e ?? ''), 'a quien está en la lista negra no se le renta', bloqueo.e)
  ok(bloqueo.renta, 'al quitarlo (con motivo) se le vuelve a poder rentar')
}

console.log('\nGastos · quién autorizó')
{
  const g = await comoCon(['finanzas.editar'], async () => {
    await q("insert into gastos (fecha, categoria, monto, concepto, autorizo) values ('2026-11-20', 'otro', 500, 'Lavado', 'Jorge Pech')")
    return one("select autorizo, registrado_por from gastos where concepto = 'Lavado'")
  })
  ok(g.autorizo === 'Jorge Pech' && g.registrado_por === id(PRUEBA), 'el gasto guarda quién lo autorizó, aparte de quién lo registró', JSON.stringify(g))
}

console.log('\nServicios: editar y el primer contador que llegue')
{
  const s = seed.services.find((x) => x.resetsCounter)
  const sid = (await one('select id from servicios where vehiculo_id = $1 and km = $2 and fecha = $3', [id(s.vehicleId), s.km, s.date])).id
  const otroTipo = (await one('select id from tipos_servicio where not reinicia_contador limit 1')).id
  const r = await comoCon(['mantenimiento.editar', 'bitacora.ver'], async () => {
    await q("select editar_servicio($1, $2, 'La factura traía otro monto')", [sid, { tipo_servicio_id: otroTipo, fecha: s.date, km: s.km, costo: 1234, taller: 'Otro taller', notas: '', km_orion: 50000 }])
    const x = await one('select costo, taller, reinicia_contador, km_orion from servicios where id = $1', [sid])
    const acc = (await one("select accion from auditoria where tabla = 'servicios' and registro_id = $1 order by id desc limit 1", [sid])).accion
    return { ...x, acc }
  })
  ok(num(r.costo) === 1234 && r.taller === 'Otro taller' && r.reinicia_contador === false && r.km_orion === 50000 && r.acc === 'Editó servicio: La factura traía otro monto',
    'un servicio pasado se edita con motivo; si reinicia el contador lo decide el tipo', JSON.stringify(r))
  ok(/motivo/.test(await intentaCon(['mantenimiento.editar'], "select editar_servicio($1, $2, ' ')", [sid, { tipo_servicio_id: otroTipo, fecha: s.date, km: s.km }])), 'sin motivo no se edita')

  // La alerta: lo recorrido en el km capturado contra lo recorrido en Orión desde el servicio; manda el mayor.
  const v = { id: 'vx', currentKm: 50000 }
  const serv = [{ id: 's1', vehicleId: 'vx', date: '2026-09-01', km: 45000, resetsCounter: true, orionKm: 60000 }]
  const capt = demo.maintenanceStatus(v, serv, [], [{ vehicleId: 'vx', odometer: 63000 }])
  const orion = demo.maintenanceStatus(v, serv, [], [{ vehicleId: 'vx', odometer: 69500 }])
  ok(capt.since === 5000 && capt.by === 'capturado' && orion.since === 9500 && orion.by === 'orion' && orion.level === 'proximo' && orion.nextKm === 50500,
    'si Orión recorrió más desde el servicio, la alerta llega con Orión', JSON.stringify({ capt: capt.since, orion: orion.since, next: orion.nextKm }))
  const sinBase = demo.maintenanceStatus(v, [{ ...serv[0], orionKm: undefined }], [{ vehicleId: 'vx', date: '2026-08-30', km: 61000, source: 'orion' }], [{ vehicleId: 'vx', odometer: 72000 }])
  ok(sinBase.since === 11000 && sinBase.level === 'vencido', 'sin km de Orión en el servicio, cuenta desde la lectura de Orión anterior', String(sinBase.since))
  ok(demo.maintenanceStatus(v, [{ ...serv[0], orionKm: undefined }], [], [{ vehicleId: 'vx', odometer: 99999 }]).by === 'capturado', 'sin ninguna base de Orión, solo cuenta el km capturado')
}

console.log('\nSeguros')
{
  const v = id('v23')
  const datos = (extra = {}) => ({ vehiculo_id: v, aseguradora: 'Qualitas', numero: 'Q-123', cobertura: 'amplia', vigencia_inicio: '2026-11-20', vigencia_fin: '2027-11-19', telefono_siniestros: '800 800 2880', ...extra })
  const n = await comoCon([], async () => cuenta('polizas'))
  ok(n === seed.policies.length, 'las pólizas las ve todo el personal, sin permisos', String(n))
  ok(/row-level security/.test(await intentaCon(['flota.seguros'], "insert into polizas (vehiculo_id, aseguradora, numero, vigencia_inicio, vigencia_fin) values ($1, 'x', 'y', '2026-01-01', '2026-12-31')", [v])),
    'no se escriben directo en la tabla: solo con sus RPC')
  ok(/Sin permiso/.test(await intentaCon(['flota.seguros'], 'select guardar_poliza(null, $1, $2)', [datos(), { monto: 9000, autorizo: 'Jorge' }])),
    'capturar el pago junto con la póliza pide además finanzas.editar')
  ok(/polizas_check/.test(await intentaCon(['flota.seguros'], 'select guardar_poliza(null, $1)', [datos({ vigencia_fin: '2026-11-20' })])), 'el fin de la vigencia va después del inicio')

  const r = await comoCon(['flota.seguros', 'finanzas.editar', 'bitacora.ver'], async () => {
    const pdf = await archivo('polizas/prueba.pdf', PRUEBA)
    const { pid } = await one('select guardar_poliza(null, $1, $2) pid', [datos({ archivo_id: pdf }), { monto: 9100, fecha: '2026-11-18', autorizo: 'Jorge Pech' }])
    const gasto = await one('select categoria, monto, fecha::text, autorizo, vehiculo_id, concepto from gastos where poliza_id = $1', [pid])
    await q('select guardar_poliza($1, $2)', [pid, datos({ numero: 'Q-124', notas: 'deducible 5%' })])
    const editada = await one('select numero, notas, archivo_id from polizas where id = $1', [pid])
    await q('savepoint s')
    const sinMotivo = await intenta(() => q("select cancelar_poliza($1, ' ')", [pid]))
    await q('rollback to savepoint s')
    await q("select cancelar_poliza($1, 'Era de otro coche')", [pid])
    const cancelada = await one('select cancelado_por, motivo_cancelacion from polizas where id = $1', [pid])
    await q('savepoint s2')
    const otraVez = await intenta(() => q('select guardar_poliza($1, $2)', [pid, datos()]))
    await q('rollback to savepoint s2')
    const bit = await q("select accion, modulo from auditoria where tabla = 'polizas' and registro_id = $1 order by id", [pid])
    return { pdf, gasto, editada, sinMotivo: sinMotivo?.message, cancelada, otraVez: otraVez?.message, bit }
  })
  ok(r.gasto?.categoria === 'seguro' && num(r.gasto.monto) === 9100 && r.gasto.fecha === '2026-11-18' && r.gasto.autorizo === 'Jorge Pech' && r.gasto.vehiculo_id === v
    && r.gasto.concepto === 'Póliza Qualitas Q-123', 'con finanzas.editar, el pago queda como gasto de seguro ligado a la póliza', JSON.stringify(r.gasto))
  ok(r.editada.numero === 'Q-124' && r.editada.notas === 'deducible 5%' && r.editada.archivo_id === r.pdf, 'al editarla sin archivo nuevo se conserva el PDF', JSON.stringify(r.editada))
  ok(/motivo/.test(r.sinMotivo ?? '') && r.cancelada.cancelado_por === id(PRUEBA) && r.cancelada.motivo_cancelacion === 'Era de otro coche',
    'no se borra: se cancela con motivo', JSON.stringify(r.cancelada))
  ok(/cancelada/.test(r.otraVez ?? ''), 'una póliza cancelada ya no se edita', r.otraVez)
  ok(r.bit.map((b) => b.accion).join() === 'Registró póliza,Editó póliza,Canceló póliza: Era de otro coche' && r.bit.every((b) => b.modulo === 'flota'),
    'todo queda en la bitácora, en el módulo de flota', JSON.stringify(r.bit))

  // Vigencia (la calcula la app): renovaciones encadenadas, aviso 30 días antes, vencida y sin póliza.
  const pol = (start, end, extra = {}) => ({ id: start, vehicleId: 'vx', insurer: 'X', number: '1', coverage: 'amplia', start, end, claimsPhone: '', notes: '', userId: 'u1', ...extra })
  const st = (policies, today = '2026-11-23') => demo.insuranceStatus({ policies }, 'vx', today)
  const vig = st([pol('2026-06-01', '2027-05-31')])
  const pronto = st([pol('2025-12-10', '2026-12-09')])
  const renovada = st([pol('2025-12-10', '2026-12-09'), pol('2026-12-10', '2027-12-09')])
  const hueco = st([pol('2025-12-10', '2026-12-09'), pol('2026-12-15', '2027-12-14')])
  const vencida = st([pol('2025-11-01', '2026-10-31')])
  const cancelada = st([pol('2026-06-01', '2027-05-31', { voided: { reason: 'x', userId: 'u1', at: '' } })])
  ok(vig.level === 'vigente' && pronto.level === 'por_vencer' && pronto.days === 16, 'vigente, y por vencer 30 días antes', JSON.stringify([vig.level, pronto.level, pronto.days]))
  ok(renovada.level === 'vigente' && renovada.until === '2027-12-09' && hueco.level === 'por_vencer' && hueco.until === '2026-12-09',
    'una renovación que empieza al día siguiente quita el aviso; si deja días sin seguro, no', JSON.stringify([renovada.until, hueco.until]))
  ok(vencida.level === 'vencida' && cancelada.level === 'sin_poliza' && st([]).level === 'sin_poliza', 'vencida, y una cancelada no cuenta')
  ok(st([pol('2026-12-01', '2027-11-30')]).level === 'sin_poliza' && st([pol('2025-11-01', '2026-10-31'), pol('2026-12-01', '2027-11-30')]).level === 'vencida',
    'una que todavía no empieza no cubre hoy')
}

console.log('\nRevisión de multas')
{
  const activa = seed.rentals.find((r) => r.status === 'activa')
  const r = await comoCon(['incidentes.editar', 'bitacora.ver'], async () => {
    await q('select marcar_multas_revisadas($1)', [[id(activa.vehicleId), id('v23')]])
    const filas = await q('select vehiculo_id, renta_id, renta_estado, registrado_por, fecha = hoy_merida() as hoy from revisiones_multas')
    const bit = await q("select accion, modulo from auditoria where tabla = 'revisiones_multas'")
    return { filas, bit }
  })
  const fila = r.filas.find((x) => x.vehiculo_id === id(activa.vehicleId))
  ok(r.filas.length === 2 && fila?.renta_id === id(activa.id) && fila.renta_estado === 'activa' && fila.hoy && fila.registrado_por === id(PRUEBA),
    'marca varios coches a la vez, con quién, cuándo y la renta en curso', JSON.stringify(r.filas))
  ok(r.bit.length === 2 && r.bit.every((b) => b.accion === 'Revisó multas' && b.modulo === 'incidentes'), 'queda en la bitácora, en incidentes', JSON.stringify(r.bit))
  ok(/row-level security/.test(await intentaCon(['incidentes.editar'], 'insert into revisiones_multas (vehiculo_id) values ($1)', [id('v23')])), 'no se escribe directo en la tabla')

  // Avisos (los calcula la app). 2026-12-28 es lunes.
  const hoy = '2026-12-30'
  const renta = (x) => ({ id: 'r1', vehicleId: 'vx', driverId: 'd1', startDate: '2026-12-29', status: 'activa', ...x })
  const rev = (date, x = {}) => ({ id: date, vehicleId: 'vx', date, returned: false, userId: 'u1', ...x })
  const st = (rentals, fineChecks, today = hoy, status = 'disponible') => demo.fineReviews({ vehicles: [{ id: 'vx', status }], rentals, fineChecks }, today)[0]
  ok(st([], []).weekly && st([], [rev('2026-12-27')]).weekly && !st([], [rev('2026-12-28')]).weekly && st([], [rev('2026-12-28')], '2027-01-04').weekly,
    'la revisión semanal vale de lunes a domingo y se vuelve a pedir el lunes')
  ok(st([renta()], [rev('2026-12-29')]).event?.kind === 'entrega' && !st([renta()], [rev('2026-12-29', { rentalId: 'r1' })]).event,
    'al entregar se pide aunque ya se hubiera revisado ese mismo día, hasta que se revise con esa renta')
  const fin = renta({ status: 'finalizada', endDate: '2026-12-30' })
  ok(st([fin], [rev('2026-12-30', { rentalId: 'r1' })]).event?.kind === 'devolucion' && !st([fin], [rev('2026-12-30', { rentalId: 'r1', returned: true })]).event,
    'al devolver se pide otra vez; la revisión de la entrega no cuenta')
  ok(st([fin, renta({ id: 'r2', startDate: '2026-12-30' })], []).event?.kind === 'entrega', 'si se volvió a entregar el mismo día, un solo recordatorio')
  ok(!st([renta({ startDate: '2026-12-01' })], []).event && !st([], [], hoy, 'baja'), 'no recuerda entregas viejas ni coches dados de baja')
}

console.log('\nPernoctas')
{
  const activa = seed.rentals.find((r) => r.status === 'activa')
  const [veh, renta, cond] = [id(activa.vehicleId), id(activa.id), id(activa.driverId)]
  const casa = [21.0, -89.6], lejos = [21.05, -89.6] // unos 5.5 km
  // Orión reporta en hora de Mérida; `hora` es la del 10 de enero, o la del 11 si es de madrugada.
  const reporte = async (hora, [lat, lng], corre = hora) => {
    const dia = (h) => (Number(h.slice(0, 2)) >= 12 ? '10' : '11')
    await q(`insert into gps_posiciones (orion_equipo_id, vehiculo_id, lat, lng, reportado_en) values ('pern', $1, $2, $3, $4)
             on conflict (orion_equipo_id) do update set lat = excluded.lat, lng = excluded.lng, reportado_en = excluded.reportado_en`,
      [veh, lat, lng, `${dia(hora)}-01-2027 ${hora}:00`])
    return num((await one('select registrar_pernoctas($1) n', [`2027-01-${dia(corre)}T${corre}:00-06:00`])).n)
  }
  const fila = () => one('select fecha::text, lat, lng, minutos, ultimo_reporte from pernoctas where renta_id = $1', [renta])
  const noche = (fn) => enTransaccion(async () => { await q('delete from gps_posiciones'); return fn() })

  await noche(async () => {
    const fuera = await reporte('21:50', casa)
    await reporte('22:00', casa); await reporte('23:00', casa); await reporte('23:30', lejos); await reporte('00:30', lejos)
    await reporte('01:00', [casa[0] + 0.0005, casa[1]]); await reporte('07:00', casa)
    const dia = await reporte('08:30', lejos)
    const f = await fila()
    ok(fuera === 0 && dia === 0 && f.fecha === '2027-01-10' && Math.abs(f.lat - casa[0]) < 0.001 && f.minutos === 360,
      'guarda la parada más larga de la noche, aunque haya salido, y nada fuera de 22:00 a 08:00', JSON.stringify({ fuera, dia, f }))
  })
  await noche(async () => {
    await reporte('20:00', casa, '22:05'); await reporte('20:00', casa, '03:00'); await reporte('20:00', casa, '07:55')
    const f = await fila()
    ok(f.minutos === 0 && new Date(f.ultimo_reporte).toISOString() === '2027-01-11T02:00:00.000Z', 'un GPS apagado no cuenta como coche estacionado', JSON.stringify(f))
  })
  await noche(async () => {
    await reporte('20:00', casa, '22:05'); await reporte('06:00', casa)
    ok((await fila()).minutos === 480, 'si estuvo callado y reaparece en el mismo lugar, sí cuenta')
  })
  await noche(async () => {
    await reporte('12:00', casa)
    await q("update gps_posiciones set vehiculo_id = (select v.id from vehiculos v where not exists (select 1 from rentas r where r.vehiculo_id = v.id and r.estado = 'activa') limit 1)")
    const n = num((await one("select registrar_pernoctas('2027-01-10T23:00:00-06:00') n")).n)
    ok(n === 0, 'solo registra coches rentados')
  })

  const ubicar = 'select ubicar_casa($1, $2, $3)'
  const r = await comoCon(['conductores.editar', 'bitacora.ver'], async () => {
    await q(ubicar, [cond, ...casa])
    const antes = await one('select casa_lat, casa_ubicada_por from conductores where id = $1', [cond])
    const bit = await one("select accion, modulo from auditoria where tabla = 'conductores' order by id desc limit 1")
    await q('update conductores set domicilio = upper(domicilio) where id = $1', [cond])
    const igual = await one('select casa_lat from conductores where id = $1', [cond])
    await q("update conductores set domicilio = 'Otra calle 123' where id = $1", [cond])
    return { antes, bit, igual, despues: await one('select casa_lat, casa_lng, casa_ubicada_por, casa_ubicada_en from conductores where id = $1', [cond]) }
  })
  ok(r.antes.casa_lat === casa[0] && r.antes.casa_ubicada_por === id(PRUEBA) && r.bit.accion === 'Ubicó la casa en el mapa' && r.bit.modulo === 'conductores',
    'ubicar la casa queda con quién y en la bitácora', JSON.stringify(r))
  ok(r.igual.casa_lat === casa[0] && Object.values(r.despues).every((x) => x === null), 'si cambia el domicilio, hay que volver a ubicarla')
  ok(/permiso/.test(await intentaCon(['conductores.ver'], ubicar, [cond, ...casa])), 'ubicarla pide conductores.editar')
  ok(/México/.test(await intentaCon(['conductores.editar'], ubicar, [cond, casa[1], casa[0]])), 'rechaza latitud y longitud al revés')
  ok(/denied|permiso/.test(await intentaCon(['orion.ver'], 'select registrar_pernoctas()')), 'el personal no puede correr la tarea')
  ok(/denied|row-level/.test(await intentaCon(['conductores.editar'], "insert into pernoctas (renta_id, fecha, lat, lng, parada_lat, parada_lng, parada_desde) values ($1, '2027-01-10', 21, -89, 21, -89, now())", [renta])), 'ni escribir pernoctas')

  // Reglas de la app.
  const hogar = { lat: casa[0], lng: casa[1] }
  const n = (date, p, minutes = 400, lastReport = undefined) => ({ rentalId: 'r1', date, lat: p[0], lng: p[1], minutes, lastReport })
  const chk = (nights, home = hogar, now = '2027-01-15T09:00:00-06:00') =>
    demo.homeCheck({ rentals: [{ id: 'r1', driverId: 'd1', vehicleId: 'vx', status: 'activa' }], nights, gps: [{ vehicleId: 'vx' }] }, { id: 'd1', home }, '2027-01-15', Date.parse(now))
  const st = (x) => demo.nightStatus(x, hogar).status
  ok(st(n('2027-01-14', [21.002, -89.6])) === 'en_casa' && st(n('2027-01-14', [21.004, -89.6])) === 'fuera' && st(n('2027-01-14', casa, 0)) === 'sin_senal'
     && st(n('2027-01-14', casa, 100, '2027-01-15T07:58:00-06:00')) === 'en_movimiento' && demo.nightStatus(n('2027-01-14', casa)).status === 'sin_ubicar',
    'cada noche: en casa hasta 300 m, fuera, sin señal, en movimiento o sin ubicar')
  const dias = ['2027-01-12', '2027-01-13', '2027-01-14']
  ok(chk(dias.map((d) => n(d, casa))).level === 'comprobada' && chk(dias.map((d) => n(d, lejos))).level === 'no_coincide'
     && chk([n(dias[2], lejos)]).level === 'por_comprobar' && chk(dias.map((d) => n(d, casa)), null).level === 'sin_ubicar'
     && chk(['2027-01-01', '2027-01-02', '2027-01-03'].map((d) => n(d, casa))).level === 'por_comprobar',
    'el domicilio se comprueba con las noches de la última semana')
  ok(chk([n(dias[2], lejos)], hogar, '2027-01-15T07:00:00-06:00').nights.length === 0, 'la noche en curso no se juzga antes de las 08:00')
  ok(chk([n(dias[1], lejos), n(dias[2], casa)], hogar, '2027-01-15T07:00:00-06:00').last?.date === dias[1] && chk([n(dias[2], casa)]).last?.date === dias[2],
    'la última noche es la última que ya terminó')
}

// ============================================================
console.log('\nRutas')
{
  const activa = seed.rentals.find((r) => r.status === 'activa')
  const [veh, renta, cond] = [id(activa.vehicleId), id(activa.id), id(activa.driverId)]
  const casa = [20.97, -89.62], centro = [20.99, -89.60], progreso = [21.28, -89.66], cancun = [21.16, -86.85], halacho = [20.48, -90.07]
  // Un reporte por minuto a partir de `hora`; regresa cuántos coches procesó el último.
  const viaja = async (dia, hora, puntos, vehiculo = veh) => {
    let n
    for (const [i, [lat, lng]] of puntos.entries()) {
      const h = `${hora}:${String(i).padStart(2, '0')}:00`
      await q(`insert into gps_posiciones (orion_equipo_id, vehiculo_id, lat, lng, reportado_en) values ('ruta', $1, $2, $3, $4)
               on conflict (orion_equipo_id) do update set lat = excluded.lat, lng = excluded.lng, reportado_en = excluded.reportado_en`,
        [vehiculo, lat, lng, `${String(dia).padStart(2, '0')}-01-2027 ${h}`])
      n = num((await one('select vigilar_rutas($1) n', [`2027-01-${String(dia).padStart(2, '0')}T${h}-06:00`])).n)
    }
    return n
  }
  const avisos = () => q('select id, tipo, fin, metros, resolucion, renta_id from alertas_ruta order by inicio, tipo')
  const zona = () => one('select dias, zona_m, limite_m, en_estado from vigilancia where vehiculo_id = $1', [veh])
  const limpio = (fn) => enTransaccion(async () => { await q('delete from gps_posiciones'); return fn() })
  const rutina = async (dias) => { for (let d = 1; d <= dias; d++) await viaja(d, '09', [casa, centro, casa]) }
  const atiende = async (aviso, res) => {
    await q("update usuarios set rol = 'admin', permisos = '{orion.ver,orion.atender}' where id = $1", [id('u4')])
    await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: id('u4'), role: 'authenticated' })])
    await q('select atender_alerta_ruta($1, $2, $3)', [aviso, res, ' Avisó '])
  }

  const lugares = { merida: casa, progreso, celestun: [20.86, -90.40], cuyo: [21.52, -87.68], valladolid: [20.69, -88.20], halacho, peto: [20.13, -88.92] }
  const fuera = { calkini: [20.37, -90.05], campeche: [19.84, -90.53], cancun, holbox: [21.52, -87.38], tulum: [20.21, -87.46], morelos: [19.75, -88.71] }
  const dentro = async (o) => (await Promise.all(Object.values(o).map(([lat, lng]) => one('select limite_yucatan() @> point($1, $2) d', [lng, lat])))).map((r) => r.d)
  ok((await dentro(lugares)).every((x) => x) && (await dentro(fuera)).every((x) => !x), 'el límite separa Yucatán de Campeche y Quintana Roo, y la costa es Yucatán')
  const frontera = num((await one('select metros_al_limite(20.97, -89.62) m')).m)
  ok(frontera > 55000 && frontera < 85000, 'mide la distancia al límite', frontera)

  await limpio(async () => {
    await rutina(6)
    await viaja(6, '15', [progreso, progreso])
    const antes = await avisos(), z = await zona()
    ok(antes.length === 0 && z.dias === 6, 'los primeros días solo aprende', JSON.stringify({ antes, z }))
  })
  await limpio(async () => {
    await rutina(7)
    const n = await viaja(8, '09', [casa, centro])
    const cerca = await viaja(8, '10', [[21.0, -89.61], [21.0, -89.61]])
    ok(n === 1 && cerca === 1 && (await avisos()).length === 0, 'moverse por sus zonas no avisa')
    await viaja(8, '11', [progreso])
    const uno = (await avisos()).length
    await viaja(8, '12', [centro, progreso])
    const brinco = (await avisos()).length
    await viaja(8, '13', [progreso])
    const a = await avisos()
    ok(uno === 0 && brinco === 0 && a.length === 1 && a[0].tipo === 'ruta' && a[0].renta_id === renta && a[0].metros > 25000 && a[0].metros < 40000,
      'lejos de sus zonas avisa con 2 reportes seguidos; un brinco del GPS no', JSON.stringify({ uno, brinco, a }))
    const repite = num((await one("select vigilar_rutas('2027-01-08T13:30:00-06:00') n")).n)
    ok(repite === 0, 'sin reporte nuevo no hace nada')
    for (const d of [9, 10, 11]) await viaja(d, '09', [progreso, [21.27, -89.65], progreso])
    ok((await avisos())[0].fin === null && (await zona()).zona_m > 25000, 'un lugar raro no se vuelve habitual solo por pasar días ahí')
    await viaja(12, '09', [casa, casa])
    ok((await avisos()).length === 1 && (await avisos())[0].fin !== null, 'al volver, el aviso se cierra')
    await viaja(12, '12', [progreso, progreso])
    const otra = (await avisos()).find((x) => !x.fin)
    ok(!!otra, 'y si vuelve a ir, avisa otra vez')
    await atiende(otra.id, 'normal')
    await db.exec('savepoint s')
    const doble = (await intenta(() => q('select atender_alerta_ruta($1, $2)', [otra.id, 'revisada'])))?.message
    await db.exec('rollback to savepoint s')
    const bit = await q("select accion, modulo, despues from auditoria where tabla = 'alertas_ruta'")
    ok(bit.length === 1 && bit[0].accion === 'Marcó ruta como normal' && bit[0].modulo === 'orion' && bit[0].despues.nota === 'Avisó' && /ya atendió/.test(doble),
      'atender queda una sola vez en la bitácora, y lo automático no', JSON.stringify({ bit, doble }))
    await viaja(12, '13', [progreso, progreso]); await viaja(12, '15', [casa, casa]); await viaja(13, '09', [progreso, progreso])
    ok((await avisos()).every((x) => x.fin), 'marcado como normal, ya no avisa por ese lugar', JSON.stringify(await avisos()))
  })
  await limpio(async () => {
    await viaja(1, '09', [casa, cancun, cancun, [21.15, -86.84]])
    const a = await avisos(), z = await one('select count(*) n from zonas_conductor where conductor_id = $1 and x > -8700', [cond])
    ok(a.length === 1 && a[0].tipo === 'estado' && num(z.n) === 0, 'salir del estado avisa desde el primer día y no se aprende', JSON.stringify({ a, z }))
    await viaja(1, '12', [casa, casa])
    ok((await avisos()).every((x) => x.fin), 'y se cierra al regresar')
  })
  await limpio(async () => {
    await viaja(1, '09', [halacho, halacho])
    const uno = await avisos()
    await viaja(2, '09', [[20.482, -90.07], halacho, halacho]); await viaja(3, '09', [halacho, halacho])
    const dos = await avisos()
    ok(uno.length === 1 && uno[0].tipo === 'limite' && dos.length === 1 && !!dos[0].fin, 'avisa cerca del límite, salvo que sea su zona', JSON.stringify({ uno, dos }))
  })
  await limpio(async () => {
    const libre = (await one("select v.id from vehiculos v where estado <> 'baja' and not exists (select 1 from rentas r where r.vehiculo_id = v.id and r.estado = 'activa') limit 1")).id
    await viaja(1, '09', [cancun, cancun], libre)
    const a = await avisos()
    ok(a.length === 1 && a[0].tipo === 'estado' && a[0].renta_id === null, 'también avisa si sale un coche sin rentar', JSON.stringify(a))
    await q("insert into recorridos (vehiculo_id, hora, lat, lng) values ($1, now() - interval '31 days', 21, -89), ($1, now(), 21, -89)", [veh])
    await q("insert into zonas_conductor values ($1, 1, 1, 5, hoy_merida() - 61), ($1, 2, 2, 5, hoy_merida() - 59)", [cond])
    await q('select limpiar_recorridos()')
    ok(num((await one('select count(*) n from recorridos where vehiculo_id = $1', [veh])).n) === 1 && num((await one('select count(*) n from zonas_conductor')).n) === 1,
      'borra recorridos de más de 30 días y olvida zonas a las que no va en 60')
  })
  ok(/permiso/.test(await intentaCon(['orion.ver'], 'select atender_alerta_ruta($1, $2)', [randomUUID(), 'normal'])), 'atender pide orion.atender')
  ok(/denied|permiso/.test(await intentaCon(['orion.atender'], 'select vigilar_rutas()')) && /denied|row-level/.test(await intentaCon(['orion.atender'], 'update alertas_ruta set nota = $1', ['x'])),
    'el personal no corre la tarea ni escribe avisos directo')

  // Reglas de la app.
  const al = (kind, extra = {}) => ({ id: kind, vehicleId: 'v', rentalId: 'r', kind, start: '2027-01-08T10:00:00-06:00', lat: 21, lng: -89, meters: 5000, note: '', ...extra })
  const d = { routeAlerts: [al('limite'), al('ruta'), al('estado')], watch: [{ vehicleId: 'v', rentalId: 'r', days: 9, borderMeters: 1 }, { vehicleId: 'w', rentalId: 's', days: 3, borderMeters: 1 }] }
  ok(demo.openRouteAlerts(d).map((a) => a.kind).join() === 'estado' && demo.routeLevel(d, 'v') === 'ruta_estado' && demo.routeLevel(d, 'w') === 'ruta_aprendiendo' && demo.routeLevel(d, 'z') === 'sin_gps',
    'muestra un aviso por coche, el más grave')
  ok(demo.openRouteAlerts({ routeAlerts: [al('ruta', { resolution: 'revisada' }), al('estado', { end: 'x' })] }).length === 0
     && demo.pastRouteAlerts({ routeAlerts: [al('estado', { end: 'x' }), al('limite', { end: 'x' })] }).length === 1, 'los atendidos ya no se muestran; los que volvieron quedan por revisar')
}

await db.close()
console.log(fallas ? `\n${fallas} verificaciones fallaron` : '\nTodo en orden')
process.exit(fallas ? 1 : 0)
