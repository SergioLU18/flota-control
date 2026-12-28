// Dónde duerme el coche: la casa del conductor en el mapa contra la parada más larga de cada noche (Orión GPS).
import { lazy, Suspense, useState } from 'react'
import { Link } from 'react-router-dom'
import { useStore } from '../data/store'
import type { Driver, LatLng } from '../data/types'
import { can } from '../data/permissions'
import { HOME_RADIUS, carName, distancia, homeCheck, lastNight, type HomeLevel } from '../lib/calc'
import { fecha, fechaCorta, fechaHora } from '../lib/format'
import { Select } from './pickers'
import { Badge, Card, Empty, Field, Modal, StatusBadge } from './ui'

const HomeMap = lazy(() => import('./HomeMap'))

type CheckedNight = ReturnType<typeof homeCheck>['nights'][number]

const mapsUrl = (p: LatLng) => `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`
const duracion = (min: number) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`)

/** Lee "20.97, -89.62" o una liga larga de Google Maps. Las ligas cortas no traen las coordenadas. */
export function parseCoords(text: string): LatLng | undefined {
  const m = text.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/)
    ?? text.match(/[?&](?:q|query|destination)=(-?\d+\.\d+)(?:,|%2C)\+?(-?\d+\.\d+)/i)
    ?? text.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/)
    ?? text.match(/^\s*\(?(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)\)?\s*$/)
  return m ? { lat: Number(m[1]), lng: Number(m[2]) } : undefined
}

function HomeForm({ driver, onDone }: { driver: Driver; onDone: () => void }) {
  const { setDriverHome } = useStore()
  const [home, setHome] = useState<LatLng | undefined>(driver.home)
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const paste = (s: string) => {
    setText(s)
    const p = parseCoords(s)
    if (p) setHome(p)
    setError(!s.trim() || p ? '' : /goo\.gl/.test(s)
      ? 'Las ligas cortas no traen la ubicación. Ábrela y copia las coordenadas o la liga completa.' : 'No encontré coordenadas ahí.')
  }
  const here = () => {
    setError('')
    if (!navigator.geolocation) return setError('Este equipo no da su ubicación.')
    navigator.geolocation.getCurrentPosition(
      (p) => setHome({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => setError('No se pudo leer tu ubicación. Revisa el permiso del navegador.'), { enableHighAccuracy: true, timeout: 15_000 })
  }

  return (
    <form className="form" onSubmit={async (e) => {
      e.preventDefault()
      if (!home) return setError('Marca la casa en el mapa.')
      setBusy(true); setError('')
      try { await setDriverHome(driver.id, home); onDone() }
      catch (err) { setError((err as Error).message); setBusy(false) }
    }}>
      <p className="field-full muted small" style={{ margin: 0 }}>
        Domicilio que dio: <b>{driver.address || 'sin capturar'}</b>
        {driver.address && <> · <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(driver.address)}`} target="_blank" rel="noreferrer">Buscarlo en Google Maps</a></>}
      </p>
      <div className="field-full">
        <Suspense fallback={<div className="gps-map" style={{ height: 320 }} />}><HomeMap home={home} onPick={(p) => { setHome(p); setError('') }} /></Suspense>
        <p className="muted small">Haz clic en el mapa donde está la casa. Usa el comprobante de domicilio, no el lugar donde se estaciona el coche: eso es justo lo que se va a comparar.</p>
      </div>
      <Field label="O pega las coordenadas o la liga de Google Maps" full>
        <input value={text} onChange={(e) => paste(e.target.value)} placeholder="20.97123, -89.62345" />
      </Field>
      {error && <p className="form-error">{error}</p>}
      <div className="form-actions">
        <button className="btn" type="button" onClick={here}>Estoy en su casa: usar mi ubicación</button>
        <button className="btn btn-primary" type="submit" disabled={busy || !home}>{busy ? 'Guardando…' : 'Guardar ubicación'}</button>
      </div>
    </form>
  )
}

const LEVEL_TEXT: Record<HomeLevel, string> = {
  comprobada: 'El coche sí duerme en el domicilio que dio.',
  no_coincide: 'El coche casi no duerme en el domicilio que dio. Pregúntale dónde lo guarda y confirma la dirección.',
  por_comprobar: 'Todavía no hay suficientes noches para confirmarlo: se necesitan 3 en su casa durante la última semana.',
  sin_ubicar: 'Falta marcar su casa en el mapa para poder comparar.',
  sin_gps: 'El coche que trae no tiene GPS, así que no se puede comprobar.',
}

const nightDetail = (n: CheckedNight) =>
  n.status === 'sin_senal' ? (n.lastReport ? `Último reporte: ${fechaHora(n.lastReport)}` : 'El equipo no reportó')
    : n.status === 'en_movimiento' ? `La parada más larga fue de ${duracion(n.minutes)}` : `${duracion(n.minutes)} estacionado`

/** Pestaña "Dónde duerme" del expediente. */
export function DriverHome({ driver }: { driver: Driver }) {
  const { data, user } = useStore()
  const [editing, setEditing] = useState(false)
  const canEdit = can(user, 'conductores.editar')
  const c = homeCheck(data, driver)
  const by = data.users.find((u) => u.id === driver.home?.userId)?.name
  const points = c.nights.map((n) => ({
    key: `${n.rentalId}-${n.date}`, lat: n.lat, lng: n.lng, label: `Noche del ${fechaCorta(n.date)}`,
    tone: n.status === 'en_casa' ? 'green' as const : n.status === 'fuera' ? 'red' as const : 'gray' as const,
  }))
  const car = (rentalId: string) => {
    const r = data.rentals.find((x) => x.id === rentalId)
    return data.vehicles.find((v) => v.id === r?.vehicleId)
  }

  return (
    <div className="stack">
      <Card title="¿El coche duerme en su casa?" actions={canEdit && <button className={`btn btn-sm ${driver.home ? '' : 'btn-primary'}`} onClick={() => setEditing(true)}>{driver.home ? 'Corregir ubicación' : 'Ubicar su casa'}</button>}>
        <p><StatusBadge value={c.level} /> {LEVEL_TEXT[c.level]} {c.home + c.away > 0 && <span className="muted">Últimos 7 días: {c.home} en su casa, {c.away} fuera.</span>}</p>
        <dl className="dl">
          <dt>Domicilio</dt><dd>{driver.address || '—'}</dd>
          <dt>En el mapa</dt><dd>{driver.home ? <>Ubicada{by && <> por {by}</>}{driver.home.at && <> el {fechaHora(driver.home.at)}</>}</> : 'Sin ubicar'}</dd>
        </dl>
        {(driver.home || points.length > 0) && (
          <Suspense fallback={<div className="gps-map" style={{ height: 320 }} />}>
            <HomeMap key={driver.home?.at} home={driver.home} nights={points} />
          </Suspense>
        )}
        <p className="muted small">Cada punto es una noche: verde en su casa, rojo fuera, gris sin poder comparar. El círculo marca {HOME_RADIUS} m alrededor de la casa, lo que todavía cuenta como dormir ahí.</p>
      </Card>
      <Card title="Últimos 30 días">
        {c.nights.length === 0 ? <Empty>Todavía no hay noches registradas. Se guardan solas mientras tenga un coche con GPS.</Empty> : (
          <div className="table-wrap"><table className="table compact">
            <thead><tr><th>Noche del</th><th>Coche</th><th>Resultado</th><th className="num">Distancia a su casa</th><th>Detalle</th><th>Lugar</th></tr></thead>
            <tbody>{c.nights.map((n) => {
              const v = car(n.rentalId)
              return (
                <tr key={`${n.rentalId}-${n.date}`}>
                  <td>{fecha(n.date)}</td><td>{v ? <Link to={`/flota/${v.id}`}>{v.unit ?? v.plates}</Link> : '—'}</td>
                  <td><StatusBadge value={n.status} /></td>
                  <td className="num">{n.distance != null ? distancia(n.distance) : '—'}</td>
                  <td className="small muted">{nightDetail(n)}</td>
                  <td><a className="small" href={mapsUrl(n)} target="_blank" rel="noreferrer">Ver en Google Maps</a></td>
                </tr>
              )
            })}</tbody>
          </table></div>
        )}
      </Card>
      <Modal open={editing} title={`Casa de ${driver.name}`} onClose={() => setEditing(false)} wide><HomeForm driver={driver} onDone={() => setEditing(false)} /></Modal>
    </div>
  )
}

const ORDER: HomeLevel[] = ['no_coincide', 'por_comprobar', 'sin_ubicar', 'sin_gps', 'comprobada']

/** Tabla de Orión: todos los coches rentados y si duermen donde deben. */
export function SleepCard() {
  const { data, user } = useStore()
  const [filter, setFilter] = useState<HomeLevel | ''>('')
  const seesDrivers = can(user, 'conductores.ver')
  const all = data.rentals.filter((r) => r.status === 'activa').flatMap((r) => {
    const dr = data.drivers.find((x) => x.id === r.driverId)
    const v = data.vehicles.find((x) => x.id === r.vehicleId)
    if (!dr || !v) return []
    const c = homeCheck(data, dr)
    return [{ r, dr, v, c, last: c.last?.rentalId === r.id ? c.last : undefined }]
  }).sort((a, b) => ORDER.indexOf(a.c.level) - ORDER.indexOf(b.c.level) || carName(a.v).localeCompare(carName(b.v), 'es', { numeric: true }))
  const rows = all.filter((x) => !filter || x.c.level === filter)
  const away = all.filter((x) => x.last?.status === 'fuera').length

  return (
    <Card tour="pernocta" title={<>¿Dónde durmieron los coches? {away > 0 && <Badge tone="red">{away} fuera de casa</Badge>}</>}
      actions={<Select<HomeLevel | ''> label="Domicilio" prefix="Domicilio" value={filter} onChange={setFilter} options={[
        { value: '', label: 'Todos' }, { value: 'no_coincide', label: 'No duerme ahí' }, { value: 'por_comprobar', label: 'Por comprobar' },
        { value: 'sin_ubicar', label: 'Casa sin ubicar' }, { value: 'sin_gps', label: 'Sin GPS' }, { value: 'comprobada', label: 'Sí duerme ahí' }]} />}>
      <p className="muted small">Compara la parada más larga de cada coche rentado, entre las 22:00 y las 08:00, con la casa del conductor. Última noche completa: {fecha(lastNight())}. El resultado de cada noche sale a las 08:00.</p>
      {rows.length === 0 ? <Empty>{all.length ? 'Ninguno con ese resultado.' : 'No hay coches rentados.'}</Empty> : (
        <div className="table-wrap"><table className="table compact">
          <thead><tr><th>Coche</th><th>Conductor</th><th>Domicilio</th><th>Última noche</th><th className="num">Distancia</th><th className="num">7 días en casa</th></tr></thead>
          <tbody>{rows.map(({ r, dr, v, c, last }) => (
            <tr key={r.id}>
              <td><Link to={`/flota/${v.id}`} className="unit">{v.unit ?? v.plates}</Link> <span className="small muted">{v.brand} {v.model}</span></td>
              <td>{seesDrivers ? <Link to={`/conductores/${dr.id}?tab=casa`}>{dr.name}</Link> : dr.name}</td>
              <td><StatusBadge value={c.level} /></td>
              <td>{last ? (last.status === 'sin_ubicar' ? <a className="small" href={mapsUrl(last)} target="_blank" rel="noreferrer">Ver dónde</a> : <StatusBadge value={last.status} />) : <span className="muted">—</span>}</td>
              <td className="num">{last?.distance != null ? distancia(last.distance) : <span className="muted">—</span>}</td>
              <td className="num">{c.home + c.away ? `${c.home} de ${c.home + c.away}` : <span className="muted">—</span>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </Card>
  )
}
