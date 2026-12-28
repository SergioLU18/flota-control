// Pestaña "Rutas" de Orión: avisos de coches fuera de sus rutas o del estado, y el recorrido de cada uno.
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useStore } from '../data/store'
import { can } from '../data/permissions'
import type { RouteAlert, TrackPoint, Zone } from '../data/types'
import { LEARN_DAYS, carName, distancia, inFleet, meters, openRouteAlerts, pastRouteAlerts, routeAlertText, routeLevel, type RouteLevel } from '../lib/calc'
import { TODAY, addDays, fechaHora, km } from '../lib/format'
import { hace } from './gps'
import { Select } from './pickers'
import { Badge, Card, Empty, Field, Modal, StatusBadge } from './ui'

const RouteMap = lazy(() => import('./RouteMap'))

const RESOLUTION = { normal: 'Era normal', revisada: 'Revisado' }

function ResolveForm({ alert, onDone }: { alert: RouteAlert; onDone: () => void }) {
  const { resolveRouteAlert, data } = useStore()
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async (resolution: 'normal' | 'revisada') => {
    setBusy(true); setError('')
    try { await resolveRouteAlert(alert.id, resolution, note); onDone() }
    catch (e) { setError((e as Error).message); setBusy(false) }
  }
  return (
    <form className="form" onSubmit={(e) => e.preventDefault()}>
      <p className="field-full" style={{ margin: 0 }}>{routeAlertText(data, alert)}</p>
      <Field label="Nota (opcional)" full><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Avisó que iba a ver a su familia" /></Field>
      <p className="field-full muted small" style={{ margin: 0 }}>
        <b>Es normal</b>{alert.rentalId ? ' aprende ese recorrido y no vuelve a avisar por esos lugares' : ' deja anotado que no hubo problema'}. <b>Solo revisado</b> quita
        este aviso, pero si vuelve a pasar, avisa otra vez. Salir de Yucatán avisa siempre.
      </p>
      {error && <p className="form-error">{error}</p>}
      <div className="form-actions">
        <button className="btn" type="button" disabled={busy} onClick={() => save('revisada')}>Solo revisado</button>
        <button className="btn btn-primary" type="button" disabled={busy} onClick={() => save('normal')}>Es normal</button>
      </div>
    </form>
  )
}

const ORDER: RouteLevel[] = ['ruta_estado', 'ruta_ruta', 'ruta_limite', 'ruta_normal', 'ruta_aprendiendo', 'ruta_sin_renta', 'sin_gps']

export function RoutesTab() {
  const { data, user, loadTrack, loadZones } = useStore()
  const [filter, setFilter] = useState<RouteLevel | ''>('')
  const [sel, setSel] = useState<{ vehicleId: string; day: string }>()
  const [route, setRoute] = useState<{ key: string; track: TrackPoint[]; zones: Zone[] }>()
  const [error, setError] = useState('')
  const [resolving, setResolving] = useState<RouteAlert>()
  const mapBox = useRef<HTMLDivElement>(null)
  const canResolve = can(user, 'orion.atender')
  const seesDrivers = can(user, 'conductores.ver')

  const pending = [...openRouteAlerts(data), ...pastRouteAlerts(data)]
  const history = data.routeAlerts.filter((a) => a.resolution)
  const rows = data.vehicles.filter(inFleet).map((v) => {
    const r = data.rentals.find((x) => x.vehicleId === v.id && x.status === 'activa')
    return { v, dr: data.drivers.find((x) => x.id === r?.driverId), w: data.watch.find((x) => x.vehicleId === v.id), level: routeLevel(data, v.id) }
  }).sort((a, b) => ORDER.indexOf(a.level) - ORDER.indexOf(b.level) || carName(a.v).localeCompare(carName(b.v), 'es', { numeric: true }))
  const shown = rows.filter((x) => !filter || x.level === filter)

  const car = rows.find((x) => x.v.id === sel?.vehicleId)
  const driverId = car?.dr?.id
  const key = sel ? `${sel.vehicleId}|${sel.day}|${driverId ?? ''}` : ''
  useEffect(() => {
    if (!sel) return
    let cancelled = false
    setError('')
    Promise.all([loadTrack(sel.vehicleId, sel.day), driverId ? loadZones(driverId) : []])
      .then(([track, zones]) => { if (!cancelled) setRoute({ key, track, zones }) })
      .catch((e: Error) => { if (!cancelled) setError(e.message) })
    return () => { cancelled = true }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps

  // El día del aviso, en hora de Mérida. Un aviso que sigue abierto se ve con el recorrido de hoy.
  const dayOf = (a: RouteAlert) => (a.end ? new Date(Date.parse(a.start) - 6 * 3600_000).toISOString().slice(0, 10) : TODAY)
  const open = (vehicleId: string, day = TODAY) => {
    setSel({ vehicleId, day })
    window.setTimeout(() => mapBox.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50)
  }
  const ready = route?.key === key ? route : undefined
  const gps = data.gps.find((g) => g.vehicleId === sel?.vehicleId)
  const current = sel?.day === TODAY && gps?.lat != null && gps.lng != null ? { lat: gps.lat, lng: gps.lng } : undefined
  const total = ready ? ready.track.slice(1).reduce((s, p, i) => s + meters(ready.track[i], p), 0) / 1000 : 0

  return (
    <div className="stack">
      <Card tour="avisos-ruta" title={<>Avisos por atender {pending.length > 0 && <Badge tone="red">{pending.length}</Badge>}</>}>
        {pending.length === 0 ? <Empty>Ningún coche fuera de sus rutas ni del estado.</Empty> : (
          <div className="table-wrap"><table className="table compact">
            <thead><tr><th>Aviso</th><th style={{ minWidth: 240 }}>Qué pasa</th><th>Empezó</th><th /></tr></thead>
            <tbody>{pending.map((a) => (
              <tr key={a.id}>
                <td>{a.end ? <Badge>Ya volvió</Badge> : <StatusBadge value={`ruta_${a.kind}`} />}</td>
                <td>{routeAlertText(data, a)}</td>
                <td className="small" title={fechaHora(a.start)}>{hace(a.start)}</td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <button className="btn btn-sm" onClick={() => open(a.vehicleId, dayOf(a))}>Ver ruta</button>{' '}
                  {canResolve && <button className="btn btn-sm btn-primary" onClick={() => setResolving(a)}>Atender</button>}
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>

      {sel && car && (
        <div ref={mapBox}>
          <Card title={`Ruta de ${carName(car.v)}${car.dr ? ` · ${car.dr.name}` : ''}`} actions={<div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input type="date" style={{ width: 'auto' }} aria-label="Día" value={sel.day} min={addDays(TODAY, -30)} max={TODAY} onChange={(e) => e.target.value && setSel({ ...sel, day: e.target.value })} />
            <button className="btn btn-sm" onClick={() => setSel(undefined)}>Cerrar</button>
          </div>}>
            {error && <p className="form-error">{error}</p>}
            {ready ? (
              <Suspense fallback={<div className="gps-map" style={{ height: 420 }} />}>
                <RouteMap key={key} track={ready.track} zones={ready.zones} current={current} label={car.v.unit ?? car.v.plates} />
              </Suspense>
            ) : <div className="gps-map" style={{ height: 420 }} />}
            <p className="muted small">
              {ready && (ready.track.length > 1 ? <>Recorrió unos <b>{km(total)}</b> ese día. </> : 'Sin movimiento guardado ese día. ')}
              La línea es por donde anduvo y los cuadros sombreados, sus zonas habituales: por donde ha pasado 2 días o más.
            </p>
          </Card>
        </div>
      )}

      <Card tour="rutas" title="¿Van por donde siempre?" actions={<Select<RouteLevel | ''> label="Ruta" prefix="Ruta" value={filter} onChange={setFilter} options={[
        { value: '', label: 'Todos' }, { value: 'ruta_estado', label: 'Fuera de Yucatán' }, { value: 'ruta_ruta', label: 'Ruta inusual' }, { value: 'ruta_limite', label: 'Cerca del límite' },
        { value: 'ruta_normal', label: 'En su zona' }, { value: 'ruta_aprendiendo', label: 'Aprendiendo' }, { value: 'ruta_sin_renta', label: 'Sin rentar' }, { value: 'sin_gps', label: 'Sin GPS' }]} />}>
        <p className="muted small">Durante sus primeros {LEARN_DAYS} días con movimiento, la app solo aprende por dónde anda cada conductor. Después avisa si el coche se aleja más de 3 km de ahí.
          Salir de Yucatán avisa desde el primer día, esté rentado o no.</p>
        {shown.length === 0 ? <Empty>Ninguno así.</Empty> : (
          <div className="table-wrap"><table className="table compact">
            <thead><tr><th>Coche</th><th>Conductor</th><th>Ahora</th><th className="num">A su zona</th><th className="num">Al límite del estado</th><th>Recorrido</th></tr></thead>
            <tbody>{shown.map(({ v, dr, w, level }) => (
              <tr key={v.id} className={sel?.vehicleId === v.id ? 'row-selected' : undefined}>
                <td><Link to={`/flota/${v.id}`} className="unit">{v.unit ?? v.plates}</Link> <span className="small muted">{v.brand} {v.model}</span></td>
                <td>{!dr ? <span className="muted">—</span> : seesDrivers ? <Link to={`/conductores/${dr.id}`}>{dr.name}</Link> : dr.name}</td>
                <td><StatusBadge value={level} />{level === 'ruta_aprendiendo' && <span className="small muted"> {w!.days} de {LEARN_DAYS} días</span>}</td>
                <td className="num">{w?.zoneMeters == null || !dr ? <span className="muted">—</span> : w.zoneMeters < 1500 ? 'Ahí está' : distancia(w.zoneMeters)}</td>
                <td className="num">{w ? distancia(w.borderMeters) : <span className="muted">—</span>}</td>
                <td>{w && <button className="btn btn-sm" onClick={() => open(v.id)}>Ver ruta</button>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>

      {history.length > 0 && (
        <Card title="Avisos atendidos (30 días)">
          <div className="table-wrap"><table className="table compact">
            <thead><tr><th>Coche</th><th>Aviso</th><th>Empezó</th><th>Volvió</th><th>Resultado</th><th>Atendió</th><th>Nota</th></tr></thead>
            <tbody>{history.map((a) => {
              const v = data.vehicles.find((x) => x.id === a.vehicleId)
              return (
                <tr key={a.id}>
                  <td>{v ? <Link to={`/flota/${v.id}`}>{v.unit ?? v.plates}</Link> : '—'}</td>
                  <td><StatusBadge value={`ruta_${a.kind}`} /></td>
                  <td className="small">{fechaHora(a.start)}</td>
                  <td className="small">{a.end ? fechaHora(a.end) : <span className="muted">Sigue así</span>}</td>
                  <td>{RESOLUTION[a.resolution!]}</td>
                  <td>{data.users.find((u) => u.id === a.userId)?.name ?? '—'}</td>
                  <td className="small">{a.note || <span className="muted">—</span>}</td>
                </tr>
              )
            })}</tbody>
          </table></div>
        </Card>
      )}
      <Modal open={!!resolving} title="Atender aviso" onClose={() => setResolving(undefined)}>{resolving && <ResolveForm key={resolving.id} alert={resolving} onDone={() => setResolving(undefined)} />}</Modal>
    </div>
  )
}
