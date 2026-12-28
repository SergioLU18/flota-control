// Reglas de negocio derivadas. En producción vivirían en el backend (servicios/consultas SQL).
import type { Coverage, Data, DocType, Driver, GpsPosition, LatLng, MileageRecord, Night, Permission, Policy, Rental, RouteAlert, Service, Vehicle } from '../data/types'
import { CURRENT_MONDAY, TODAY, addDays, diffDays, fecha, mondayOf } from './format'

export const MAINTENANCE_INTERVAL = 10000
export const MAINTENANCE_WARN = 9000

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

/** Pagos vigentes: los cancelados no cuentan para saldos ni ingresos. */
export const validPayments = (d: Data) => d.payments.filter((p) => !p.voided)

/** Cargos vigentes: los cancelados no cuentan para saldos ni finanzas. */
export const validCharges = (d: Data) => d.charges.filter((c) => !c.voided)

/** Lo que queda del depósito de una renta, descontando lo que ya se aplicó al adeudo. */
export function depositLeft(d: Data, r: Rental) {
  const applied = sum(validPayments(d).filter((p) => p.rentalId === r.id && p.method === 'deposito').map((p) => p.amount))
  return Math.max(0, r.deposit - applied)
}

/** Depósitos en garantía que el negocio tiene en su poder (retenidos y sin aplicar). No son ingreso. */
export const depositsHeld = (d: Data) => sum(d.rentals.filter((r) => r.depositStatus === 'retenido').map((r) => depositLeft(d, r)))

export function rentalBalance(d: Data, rentalId: string) {
  const charged = sum(validCharges(d).filter((c) => c.rentalId === rentalId).map((c) => c.amount))
  const paid = sum(validPayments(d).filter((p) => p.rentalId === rentalId).map((p) => p.amount))
  return { charged, paid, balance: charged - paid }
}

const balanceOf = (d: Data, rentals: Rental[]) => {
  const parts = rentals.map((r) => rentalBalance(d, r.id))
  return { charged: sum(parts.map((p) => p.charged)), paid: sum(parts.map((p) => p.paid)), balance: sum(parts.map((p) => p.balance)) }
}

export const driverBalance = (d: Data, driverId: string) => balanceOf(d, d.rentals.filter((r) => r.driverId === driverId))
export const vehicleBalance = (d: Data, vehicleId: string) => balanceOf(d, d.rentals.filter((r) => r.vehicleId === vehicleId))
/**
 * Totales de la flota. `balance` es el neto (cargado − pagado); `debt` suma solo lo que deben los conductores con
 * saldo en contra y `credit` lo que tienen a favor los que pagaron de más: un adelanto no reduce la deuda de otro.
 */
export const globalBalance = (d: Data) => {
  const total = balanceOf(d, d.rentals)
  const byDriver = d.drivers.map((dr) => driverBalance(d, dr.id).balance)
  return { ...total, debt: sum(byDriver.filter((b) => b > 0)), credit: -sum(byDriver.filter((b) => b < 0)) }
}

export const activeRentalOf = (d: Data, vehicleId: string) => d.rentals.find((r) => r.vehicleId === vehicleId && r.status === 'activa')
export const activeRentalOfDriver = (d: Data, driverId: string) => d.rentals.find((r) => r.driverId === driverId && r.status === 'activa')

/** Renta que se está cobrando: activa y sin pausa. */
export const isBilling = (r: Rental) => r.status === 'activa' && !r.paused

export const incomeBetween = (d: Data, from: string, to: string) =>
  sum(validPayments(d).filter((p) => p.date >= from && p.date <= to).map((p) => p.amount))
export const weekIncome = (d: Data) => incomeBetween(d, CURRENT_MONDAY, addDays(CURRENT_MONDAY, 6))
export const monthIncome = (d: Data) => incomeBetween(d, TODAY.slice(0, 8) + '01', TODAY)

export type MaintLevel = 'ok' | 'proximo' | 'vencido'
/**
 * Km desde el último servicio que reinicia el contador. Si el coche no tiene ninguno registrado y se pasan las
 * lecturas de km, cuenta desde la primera lectura (no desde 0: un coche que llegó con 80,000 km no está "vencido").
 */
/**
 * Km desde el último servicio que reinicia el contador, con el primer contador que llegue: el km capturado o el
 * odómetro de Orión. Orión no coincide con el tablero, así que se compara lo recorrido en cada uno desde el servicio:
 * Orión cuenta desde lo que marcaba ese día (km_orion del servicio o, si no lo tiene, su lectura más cercana anterior).
 */
export function maintenanceStatus(v: Vehicle, services: Service[], mileage?: MileageRecord[], gps?: GpsPosition[]) {
  const last = services
    .filter((s) => s.vehicleId === v.id && s.resetsCounter)
    .sort((a, b) => b.km - a.km)[0]
  const first = !last && mileage ? Math.min(...mileage.filter((m) => m.vehicleId === v.id).map((m) => m.km)) : Infinity
  const fromFirstReading = !last && Number.isFinite(first)
  const baseKm = last?.km ?? (fromFirstReading ? first : 0)
  const capturedSince = v.currentKm - baseKm
  const odometer = gps?.find((g) => g.vehicleId === v.id)?.odometer
  const orionBase = last && (last.orionKm ?? mileage?.filter((m) => m.vehicleId === v.id && m.source === 'orion' && m.date <= last.date)
    .sort((a, b) => (a.date < b.date ? 1 : -1))[0]?.km)
  const orionSince = last && odometer != null && orionBase != null ? Math.round(odometer) - orionBase : undefined
  const byOrion = orionSince != null && orionSince > capturedSince
  const since = byOrion ? orionSince : capturedSince
  const level: MaintLevel = since >= MAINTENANCE_INTERVAL ? 'vencido' : since >= MAINTENANCE_WARN ? 'proximo' : 'ok'
  const remaining = MAINTENANCE_INTERVAL - since
  // El próximo servicio, en km del tablero: si Orión va adelante, llega antes.
  return { last, since, remaining, nextKm: byOrion ? v.currentKm + remaining : baseKm + MAINTENANCE_INTERVAL, level, fromFirstReading, baseKm,
    capturedSince, orionSince, by: (byOrion ? 'orion' : 'capturado') as 'orion' | 'capturado' }
}

/** "según Orión · capturado 9,200" cuando Orión va adelante; vacío si manda el km capturado. */
export const maintenanceCounterNote = (m: ReturnType<typeof maintenanceStatus>) =>
  m.by === 'orion' ? `según Orión · capturado ${m.capturedSince.toLocaleString('es-MX')} km` : ''

export type LicenseLevel = 'ok' | 'por_vencer' | 'vencida' | 'sin_fecha'
export function licenseStatus(dr: Driver): LicenseLevel {
  if (!dr.licenseExpires) return 'sin_fecha'
  const days = diffDays(dr.licenseExpires, TODAY)
  return days < 0 ? 'vencida' : days <= 30 ? 'por_vencer' : 'ok'
}

/** Documentos que se piden al dar de alta a un conductor. */
export const REQUIRED_DOCS: DocType[] = ['ine', 'licencia', 'domicilio']
export const DOC_LABEL: Record<DocType, string> = {
  ine: 'INE', licencia: 'Licencia de conducir', no_penales: 'Carta de no antecedentes penales', domicilio: 'Comprobante de domicilio', referencias: '2 referencias familiares',
}
export const missingRequiredDocs = (dr: Driver) => REQUIRED_DOCS.filter((t) => !dr.documents.find((x) => x.type === t)?.uploaded)

const digits = (s?: string) => (s ?? '').replace(/\D/g, '').slice(-10)
const plain = (s?: string) => (s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toUpperCase()
/**
 * Conductores de la lista negra que coinciden con esos datos: la misma CURP, teléfono, licencia o nombre completo.
 * Sirve para detectar a alguien que regresa con otro registro.
 */
export function blacklistMatches(d: Data, x: Pick<Driver, 'name' | 'phone' | 'curp' | 'licenseNumber'> & { id?: string }) {
  return d.drivers.filter((o) => o.blacklisted && o.id !== x.id).map((o) => {
    const why = [
      x.curp && o.curp && plain(x.curp) === plain(o.curp) && 'CURP',
      digits(x.phone).length === 10 && digits(x.phone) === digits(o.phone) && 'teléfono',
      x.licenseNumber && o.licenseNumber && plain(x.licenseNumber) === plain(o.licenseNumber) && 'licencia',
      x.name && plain(x.name) === plain(o.name) && 'nombre',
    ].filter(Boolean) as string[]
    return { driver: o, why }
  }).filter((m) => m.why.length)
}

/** Lo que conviene revisar antes de entregarle un coche a ese conductor (avisos, no bloqueos; la lista negra sí bloquea). */
export function driverWarnings(d: Data, dr: Driver): string[] {
  const out: string[] = []
  if (dr.blacklisted) out.push(`Está en la lista negra: ${dr.blacklisted.reason}`)
  const req = missingRequiredDocs(dr)
  if (req.length) out.push(`Faltan documentos obligatorios: ${req.map((t) => DOC_LABEL[t]).join(', ')}`)
  const ls = licenseStatus(dr)
  if (ls === 'vencida') out.push(`Licencia vencida (${fecha(dr.licenseExpires)})`)
  else if (ls === 'por_vencer') out.push(`La licencia vence el ${fecha(dr.licenseExpires)}`)
  else if (ls === 'sin_fecha') out.push('No tiene capturada la vigencia de la licencia')
  if (!dr.home) out.push('Su casa no está ubicada en el mapa: no se puede comprobar dónde duerme el coche')
  else if (homeCheck(d, dr).level === 'no_coincide') out.push('Últimamente el coche no dormía en su domicilio')
  const missing = dr.documents.filter((x) => !x.uploaded && !REQUIRED_DOCS.includes(x.type)).length
  if (missing) out.push(`Le falta${missing > 1 ? 'n' : ''} ${missing} documento${missing > 1 ? 's' : ''} más del expediente`)
  const bal = driverBalance(d, dr.id).balance
  if (bal > 0) out.push(`Debe ${Math.round(bal).toLocaleString('es-MX')} MXN de rentas anteriores`)
  return out
}

// ---------- Seguros ----------
/** Días antes del vencimiento en que empieza el aviso. */
export const INSURANCE_WARN_DAYS = 30
export type InsuranceLevel = 'vigente' | 'por_vencer' | 'vencida' | 'sin_poliza'
export const COVERAGE_LABEL: Record<Coverage, string> = { amplia: 'Amplia', limitada: 'Limitada', rc: 'Responsabilidad civil', otra: 'Otra' }

/**
 * Seguro de un coche hoy. `current`: la póliza vigente; `until`: hasta cuándo está cubierto contando las renovaciones
 * ya registradas (una póliza que empieza a más tardar el día siguiente de que termina la otra); `days`: días que faltan.
 * Sin póliza vigente: `last` es la última que tuvo y `next` una que todavía no empieza.
 */
export function insuranceStatus(d: Pick<Data, 'policies'>, vehicleId: string, today = TODAY) {
  const list = d.policies.filter((p) => p.vehicleId === vehicleId && !p.voided)
  const byEnd = [...list].sort((a, b) => (a.end < b.end ? 1 : -1))
  const current = byEnd.find((p) => p.start <= today && p.end >= today)
  const last = byEnd.find((p) => p.end < today)
  const next = [...list].sort((a, b) => (a.start < b.start ? -1 : 1)).find((p) => p.start > today)
  if (!current) {
    const level: InsuranceLevel = list.some((p) => p.start <= today) ? 'vencida' : 'sin_poliza'
    return { level, current, last, next, until: undefined as string | undefined, days: undefined as number | undefined, renewal: undefined as Policy | undefined }
  }
  let until = current.end
  let renewal: Policy | undefined
  for (let grew = true; grew;) {
    grew = false
    const p = list.find((x) => x.start <= addDays(until, 1) && x.end > until)
    if (p) { until = p.end; renewal ??= p; grew = true }
  }
  const days = diffDays(until, today)
  const level: InsuranceLevel = days <= INSURANCE_WARN_DAYS ? 'por_vencer' : 'vigente'
  return { level, current, last, next, until, days, renewal }
}
export type InsuranceStatus = ReturnType<typeof insuranceStatus>

const enDias = (d: number) => (d === 0 ? 'hoy' : `en ${d} día${d === 1 ? '' : 's'}`)

/** "Vigente hasta el 3 dic 2026 (en 10 días)", "Vencido desde el 1 nov 2026", "Sin póliza registrada". */
export function insuranceText(s: InsuranceStatus) {
  if (s.level === 'sin_poliza') return s.next ? `Sin seguro hasta el ${fecha(s.next.start)}` : 'Sin póliza registrada'
  if (s.level === 'vencida') return `Vencido desde el ${fecha(addDays(s.last!.end, 1))}${s.next ? ` · la nueva empieza el ${fecha(s.next.start)}` : ''}`
  return `Vigente hasta el ${fecha(s.until!)}${s.level === 'por_vencer' ? ` (vence ${enDias(s.days!)})` : ''}`
}

/** Coches que siguen en la flota (los dados de baja solo cuentan para historial y finanzas). */
export const inFleet = (v: Vehicle) => v.status !== 'baja'

// ---------- Revisión de multas ----------
/** Días que se recuerda la entrega o la devolución de un coche; después lo cubre la revisión semanal. */
export const FINE_EVENT_DAYS = 7

/**
 * Coches a los que hay que revisarles multas. `weekly`: no se han revisado desde el lunes. `event`: se entregó o se
 * devolvió hace poco y no se ha revisado desde entonces (aunque ya se hubiera revisado esa semana).
 */
export function fineReviews(d: Pick<Data, 'vehicles' | 'rentals' | 'fineChecks'>, today = TODAY) {
  const monday = mondayOf(today)
  return d.vehicles.filter(inFleet).map((v) => {
    const checks = d.fineChecks.filter((c) => c.vehicleId === v.id)
    const last = checks.map((c) => c.date).sort().pop()
    // La última renta manda: si el coche ya se volvió a entregar, revisarlo ahora cubre también la devolución anterior.
    const rental = d.rentals.filter((r) => r.vehicleId === v.id).sort((a, b) =>
      Number(b.status === 'activa') - Number(a.status === 'activa') || b.startDate.localeCompare(a.startDate) || (b.endDate ?? '').localeCompare(a.endDate ?? ''))[0]
    const kind: 'entrega' | 'devolucion' = rental?.endDate ? 'devolucion' : 'entrega'
    const date = rental && (rental.endDate ?? rental.startDate)
    const recent = !!date && diffDays(today, date) <= FINE_EVENT_DAYS
    const done = checks.some((c) => c.rentalId === rental?.id && (kind === 'entrega' || c.returned))
    const event = rental && date && recent && !done ? { kind, date, driverId: rental.driverId } : undefined
    return { vehicle: v, last, weekly: !last || last < monday, event }
  })
}

// ---------- Dónde duermen los coches ----------
/** A esta distancia de la casa todavía cuenta como "en su casa": estacionamientos, la otra cuadra y el error del GPS. */
export const HOME_RADIUS = 300
/** Parada mínima para decir que durmió ahí. */
const SLEEP_MINUTES = 180
/** Más lejos que esto, una sola noche fuera ya es urgente. */
const FAR_METERS = 5000

/** Metros entre dos puntos. */
export function meters(a: LatLng, b: LatLng) {
  const rad = Math.PI / 180
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)))
}
export const distancia = (m: number) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`)

export type NightStatus = 'en_casa' | 'fuera' | 'sin_senal' | 'en_movimiento' | 'sin_ubicar'
/** La noche termina a las 08:00 (UTC−6 todo el año); antes todavía no se juzga. */
const nightEnd = (date: string) => Date.parse(`${addDays(date, 1)}T08:00:00-06:00`)

/** La última noche que ya terminó: la de ayer o, antes de las 08:00, la de antier. */
export const lastNight = (today = TODAY, now = Date.now()) => addDays(today, nightEnd(addDays(today, -1)) <= now ? -1 : -2)

/** `distance`: de la casa a donde durmió o, sin señal, a su última posición conocida. */
export function nightStatus(n: Night, home?: LatLng): { status: NightStatus; distance?: number } {
  const distance = home && meters(home, n)
  if (n.minutes < SLEEP_MINUTES) {
    const silent = !n.lastReport || nightEnd(n.date) - Date.parse(n.lastReport) >= SLEEP_MINUTES * 60_000
    return { status: silent ? 'sin_senal' : 'en_movimiento', distance }
  }
  return { status: distance == null ? 'sin_ubicar' : distance <= HOME_RADIUS ? 'en_casa' : 'fuera', distance }
}

export type HomeLevel = 'comprobada' | 'no_coincide' | 'por_comprobar' | 'sin_ubicar' | 'sin_gps'
/**
 * ¿El coche duerme en la casa del conductor? Con las últimas 7 noches: `comprobada` con 3 o más en su casa y sin que
 * ganen las de fuera; `no_coincide` con 2 o más fuera y mayoría fuera. Lo demás está por comprobar.
 * `nights`: todas las que hay (30 días), de la más reciente a la más vieja.
 */
export function homeCheck(d: Pick<Data, 'rentals' | 'nights' | 'gps'>, dr: Driver, today = TODAY, now = Date.now()) {
  const rentals = d.rentals.filter((r) => r.driverId === dr.id)
  const ids = new Set(rentals.map((r) => r.id))
  const nights = d.nights.filter((n) => ids.has(n.rentalId) && nightEnd(n.date) <= now)
    .sort((a, b) => b.date.localeCompare(a.date)).map((n) => ({ ...n, ...nightStatus(n, dr.home) }))
  const week = nights.filter((n) => n.date > addDays(lastNight(today, now), -7))
  const home = week.filter((n) => n.status === 'en_casa').length
  const away = week.filter((n) => n.status === 'fuera').length
  const active = rentals.find((r) => r.status === 'activa')
  const noGps = !!active && !d.gps.some((g) => g.vehicleId === active.vehicleId)
  const level: HomeLevel = !dr.home ? 'sin_ubicar'
    : away >= 2 && away > home ? 'no_coincide'
    : home >= 3 && home >= away ? 'comprobada'
    : noGps ? 'sin_gps' : 'por_comprobar'
  return { level, home, away, nights, last: nights.find((n) => n.date === lastNight(today, now)) }
}

// ---------- Rutas ----------
// Las reglas (3 km, 10 km al límite, 2 reportes seguidos) las aplica la base: vigilar_rutas en la migración 20261228000400.
/** Días con movimiento que se aprende de un conductor antes de avisar por rutas inusuales. */
export const LEARN_DAYS = 7
const ROUTE_ORDER = ['estado', 'ruta', 'limite']
const byUrgency = (a: RouteAlert, b: RouteAlert) => ROUTE_ORDER.indexOf(a.kind) - ROUTE_ORDER.indexOf(b.kind) || b.start.localeCompare(a.start)

/** Avisos que siguen abiertos y nadie ha atendido: el más grave de cada coche. */
export function openRouteAlerts(d: Pick<Data, 'routeAlerts'>) {
  const seen = new Set<string>()
  return d.routeAlerts.filter((a) => !a.end && !a.resolution).sort(byUrgency)
    .filter((a) => !seen.has(a.vehicleId) && seen.add(a.vehicleId))
}

/** Avisos sin atender de coches que ya volvieron (acercarse al límite y regresar no hace falta revisarlo). */
export const pastRouteAlerts = (d: Pick<Data, 'routeAlerts'>) => d.routeAlerts.filter((a) => a.end && !a.resolution && a.kind !== 'limite')

/** "C-5 (Ana): está fuera de Yucatán, a 12 km del límite". */
export function routeAlertText(d: Data, a: RouteAlert) {
  const v = d.vehicles.find((x) => x.id === a.vehicleId)
  const dr = d.drivers.find((x) => x.id === d.rentals.find((r) => r.id === a.rentalId)?.driverId)
  const w = d.watch.find((x) => x.vehicleId === a.vehicleId)
  const who = `${v ? carName(v) : 'Coche'} (${dr?.name ?? 'sin rentar'})`
  if (a.end) return `${who}: ${a.kind === 'estado' ? `salió de Yucatán (hasta ${distancia(a.meters)} del límite)` : `anduvo fuera de sus rutas (hasta a ${distancia(a.meters)})`} y ya volvió`
  const what = a.kind === 'estado' ? `está fuera de Yucatán, a ${distancia(w?.borderMeters ?? a.meters)} del límite`
    : a.kind === 'ruta' ? `está a ${distancia(w?.zoneMeters ?? a.meters)} de sus rutas habituales`
    : `está a ${distancia(w?.borderMeters ?? a.meters)} de salir de Yucatán`
  const silent = d.gps.some((g) => g.vehicleId === a.vehicleId && g.status === 'sin_senal')
  return `${who}: ${what}${silent ? ' y el GPS dejó de reportar' : ''}`
}

export type RouteLevel = 'ruta_estado' | 'ruta_ruta' | 'ruta_limite' | 'ruta_normal' | 'ruta_aprendiendo' | 'ruta_sin_renta' | 'sin_gps'
/** Cómo va un coche ahora, aunque su aviso ya esté atendido. */
export function routeLevel(d: Pick<Data, 'routeAlerts' | 'watch'>, vehicleId: string): RouteLevel {
  const w = d.watch.find((x) => x.vehicleId === vehicleId)
  if (!w) return 'sin_gps'
  const open = d.routeAlerts.filter((a) => !a.end && a.vehicleId === vehicleId).sort(byUrgency)[0]
  if (open) return `ruta_${open.kind}`
  return !w.rentalId ? 'ruta_sin_renta' : w.days < LEARN_DAYS ? 'ruta_aprendiendo' : 'ruta_normal'
}

/** Avisos internos que se muestran en el dashboard. `perm`: además de poder abrir `to`, lo que hace falta para verlo. */
export function alerts(d: Data) {
  const out: { level: 'alta' | 'media'; text: string; to: string; perm?: Permission }[] = []
  // Lo más urgente: coches que en este momento van fuera de sus rutas o del estado.
  const toRoutes = { to: '/orion?tab=rutas', perm: 'orion.ver' as const }
  openRouteAlerts(d).forEach((a) => out.push({ ...toRoutes, level: a.kind === 'limite' ? 'media' : 'alta', text: routeAlertText(d, a) }))
  pastRouteAlerts(d).forEach((a) => out.push({ ...toRoutes, level: 'media', text: routeAlertText(d, a) }))
  // El dashboard solo muestra los primeros avisos: luego dónde durmieron los coches (riesgo de robo) y después las multas.
  let unlocated = 0
  d.rentals.filter((r) => r.status === 'activa').forEach((r) => {
    const dr = d.drivers.find((x) => x.id === r.driverId)
    const v = d.vehicles.find((x) => x.id === r.vehicleId)
    if (!dr || !v) return
    if (!dr.home) unlocated++
    const c = homeCheck(d, dr)
    const last = c.last?.rentalId === r.id ? c.last : undefined
    const who = `${carName(v)} (${dr.name})`
    const far = last?.distance != null ? distancia(last.distance) : ''
    const to = `/conductores/${dr.id}?tab=casa`
    if (last?.status === 'sin_senal') {
      const atHome = last.distance != null && last.distance <= HOME_RADIUS
      out.push({ level: atHome ? 'media' : 'alta', to, text: `${who}: el GPS dejó de reportar la noche del ${fecha(last.date)}; ${atHome ? 'lo último fue en su casa' : far ? `lo último fue a ${far} de su casa` : 'revisa su última ubicación'}` })
    } else if (c.level === 'no_coincide') out.push({ level: 'alta', to, text: `${who}: no duerme en el domicilio que dio (${c.away} de ${c.home + c.away} noches fuera)` })
    else if (last?.status === 'fuera') out.push({ level: last.distance! > FAR_METERS ? 'alta' : 'media', to, text: `${who}: la noche del ${fecha(last.date)} durmió a ${far} de su casa` })
  })
  if (unlocated) out.push({ level: 'media', to: '/orion?tab=noches', perm: 'conductores.editar', text: `${unlocated} conductor${unlocated === 1 ? '' : 'es'} con coche sin su casa ubicada en el mapa` })
  // Las multas.
  const fines = fineReviews(d)
  const toFines = { level: 'alta' as const, to: '/incidentes?tab=multas', perm: 'incidentes.editar' as const }
  const weekly = fines.filter((x) => x.weekly).length
  if (weekly) out.push({ ...toFines, text: `Revisión semanal de multas: falta${weekly === 1 ? '' : 'n'} ${weekly} coche${weekly === 1 ? '' : 's'}` })
  fines.forEach(({ vehicle: v, event }) => {
    if (event) out.push({ ...toFines, text: `${carName(v)} ${v.plates}: revisar multas, se ${event.kind === 'entrega' ? 'entregó' : 'devolvió'} el ${fecha(event.date)}` })
  })
  d.vehicles.filter(inFleet).forEach((v) => {
    const m = maintenanceStatus(v, d.services, d.mileage, d.gps)
    if (m.level === 'vencido') out.push({ level: 'alta', text: `${carName(v)} ${v.plates}: servicio vencido (${m.since.toLocaleString('es-MX')} km desde el último${m.by === 'orion' ? ', según Orión' : ''})`, to: `/flota/${v.id}` })
    else if (m.level === 'proximo') out.push({ level: 'media', text: `${carName(v)} ${v.plates}: servicio en ${m.remaining.toLocaleString('es-MX')} km${m.by === 'orion' ? ' según Orión' : ''}`, to: `/flota/${v.id}` })
  })
  const uninsured: Vehicle[] = []
  d.vehicles.filter(inFleet).forEach((v) => {
    const s = insuranceStatus(d, v.id)
    const to = `/flota/${v.id}?tab=seguro`
    if (s.level === 'sin_poliza') uninsured.push(v)
    else if (s.level === 'vencida') out.push({ level: 'alta', text: `${carName(v)} ${v.plates}: seguro vencido desde el ${fecha(addDays(s.last!.end, 1))}${activeRentalOf(d, v.id) ? ' y está rentado' : ''}`, to })
    else if (s.level === 'por_vencer') out.push({ level: 'media', text: `${carName(v)} ${v.plates}: el seguro vence ${enDias(s.days!)} (${fecha(s.until!)})`, to })
  })
  if (uninsured.length === 1) out.push({ level: 'media', text: `${carName(uninsured[0])} ${uninsured[0].plates}: no tiene póliza de seguro registrada`, to: `/flota/${uninsured[0].id}?tab=seguro` })
  else if (uninsured.length) out.push({ level: 'media', text: `${uninsured.length} coches sin póliza de seguro registrada`, to: '/seguros?estado=sin_poliza' })
  d.drivers.forEach((dr) => {
    const active = activeRentalOfDriver(d, dr.id)
    const ls = licenseStatus(dr)
    if (active && ls === 'vencida') out.push({ level: 'alta', text: `${dr.name}: licencia vencida y tiene coche asignado`, to: `/conductores/${dr.id}` })
    else if (active && ls === 'por_vencer') out.push({ level: 'media', text: `${dr.name}: licencia vence el ${fecha(dr.licenseExpires)}`, to: `/conductores/${dr.id}` })
    else if (active && ls === 'sin_fecha') out.push({ level: 'media', text: `${dr.name}: tiene coche y no tiene capturada la vigencia de su licencia`, to: `/conductores/${dr.id}` })
    const bal = driverBalance(d, dr.id).balance
    // "Más de una semana" con la tarifa de su renta activa, o de la última si ya devolvió el coche.
    const last = active ?? d.rentals.filter((r) => r.driverId === dr.id).sort((a, b) => (a.startDate < b.startDate ? 1 : -1))[0]
    if (last && bal > last.weeklyRate) out.push({ level: 'alta', text: `${dr.name}: adeuda ${Math.round(bal).toLocaleString('es-MX')} MXN (más de una semana)`, to: `/conductores/${dr.id}`, perm: 'cobranza.ver' })
  })
  d.incidents.filter((i) => i.status === 'abierto').forEach((i) => {
    const v = d.vehicles.find((x) => x.id === i.vehicleId)!
    out.push({ level: 'media', text: `Incidente abierto: ${i.type} · ${carName(v)} ${v.plates}`, to: '/incidentes' })
  })
  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === 'alta' ? -1 : 1))
}

/** "C-14 · Kia K3"; sin unidad, solo marca y modelo. */
export const carName = (v: Vehicle) => `${v.unit ? `${v.unit} · ` : ''}${v.brand} ${v.model}`
export const vehicleLabel = (v: Vehicle) => `${carName(v)} · ${v.plates}`
