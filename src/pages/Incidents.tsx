import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useLookup, useStore } from '../data/store'
import { can } from '../data/permissions'
import { Badge, Card, Empty, Lightbox, Modal, PageHeader, Photo, StatusBadge, Tabs } from '../components/ui'
import { Icon } from '../components/Icon'
import { ChargeForm, IncidentForm } from '../components/forms'
import { fecha, mxn } from '../lib/format'
import type { Incident, PhotoRef } from '../data/types'
import { carName, fineReviews } from '../lib/calc'

type Tab = 'abierto' | 'cerrado' | 'todos' | 'multas'

export default function Incidents() {
  // ?tab=multas: así llegan los avisos del dashboard.
  const [params] = useSearchParams()
  const { data, user, closeIncident, reopenIncident } = useStore()
  const canEdit = can(user, 'incidentes.editar')
  const canCharge = can(user, 'cobranza.editar') // cobrar el incidente al conductor
  const seesMoney = can(user, 'cobranza.ver')
  const [editing, setEditing] = useState<Incident | null>(null)
  const [charging, setCharging] = useState<Incident | null>(null)
  const [error, setError] = useState('')
  const L = useLookup()
  const [tab, setTab] = useState<Tab>(params.get('tab') === 'multas' ? 'multas' : 'abierto')
  const [adding, setAdding] = useState(false)
  const [photo, setPhoto] = useState<PhotoRef | null>(null)
  const list = data.incidents.filter((i) => tab === 'todos' || i.status === tab).sort((a, b) => (a.date < b.date ? 1 : -1))

  const finesDue = fineReviews(data).filter((x) => x.weekly || x.event).length

  return (
    <>
      <PageHeader module="incidentes" title="Incidentes y accidentes" actions={canEdit && <button className="btn btn-primary" data-tour="btn-registrar-incidente" onClick={() => setAdding(true)}><Icon name="plus" />Registrar incidente</button>} />
      <Tabs value={tab} onChange={setTab} tabs={[['abierto', 'Abiertos'], ['cerrado', 'Cerrados'], ['todos', 'Todos'], ['multas', `Revisar multas${finesDue ? ` (${finesDue})` : ''}`]]} />
      {error && <div className="banner banner-red" onClick={() => setError('')}>{error}</div>}
      {tab === 'multas' ? <FineReviews /> : <div className="stack">
        {list.map((i, n) => {
          const v = L.vehicle(i.vehicleId)
          const d = L.driver(i.driverId)
          return (
            <Card key={i.id} tour={n === 0 ? 'incidente-0' : undefined} title={<>{i.type} <StatusBadge value={i.status} /></>} actions={<>
              {(() => {
                const charged = data.charges.filter((c) => c.incidentId === i.id && !c.voided).reduce((a, c) => a + c.amount, 0)
                if (!seesMoney) return null
                return charged > 0 ? <span className={`small ${charged !== i.cost ? 'warn' : 'muted'}`} title={charged !== i.cost ? 'El costo del incidente cambió después de cargarlo; corrige el cargo si hace falta' : undefined}>
                  Cargado al conductor: {mxn(charged)}{charged !== i.cost && ` (costo ${mxn(i.cost)})`}</span>
                  : canCharge && i.responsible === 'conductor' && i.cost > 0 && <button className="btn btn-sm" onClick={() => setCharging(i)}>Cobrar al conductor</button>
              })()}
              {canEdit && <button className="btn btn-sm btn-ghost" onClick={() => setEditing(i)}>Editar</button>}
              {canEdit && (i.status === 'abierto'
                ? <button className="btn btn-sm" onClick={() => closeIncident(i.id).catch((e: Error) => setError(e.message))}>Cerrar</button>
                : <button className="btn btn-sm btn-ghost" onClick={() => reopenIncident(i.id).catch((e: Error) => setError(e.message))}>Reabrir</button>)}
            </>}>
              <p className="muted small">
                {fecha(i.date)} · <Link to={`/flota/${v.id}`}>{carName(v)} {v.plates}</Link>
                {d && <> · <Link to={`/conductores/${d.id}`}>{d.name}</Link></>} · Costo {mxn(i.cost)} · Responsable: <b>{i.responsible}</b>
              </p>
              <p>{i.description}</p>
              <div className="photo-row">{i.photos.map((p) => <Photo key={p.id} photo={p} onClick={() => setPhoto(p)} />)}</div>
            </Card>
          )
        })}
      </div>}
      <Modal open={adding} title="Registrar incidente" onClose={() => setAdding(false)} wide><IncidentForm onDone={() => setAdding(false)} /></Modal>
      <Modal open={!!editing} title="Editar incidente" onClose={() => setEditing(null)} wide>{editing && <IncidentForm incident={editing} onDone={() => setEditing(null)} />}</Modal>
      <Modal open={!!charging} title="Cobrar incidente al conductor" onClose={() => setCharging(null)}>{charging && <ChargeForm incident={charging} onDone={() => setCharging(null)} />}</Modal>
      <Lightbox photo={photo} onClose={() => setPhoto(null)} />
    </>
  )
}

/** Coches con revisión de multas pendiente: primero los que se entregaron o devolvieron, luego los de la semana. */
function FineReviews() {
  const { data, user, markFinesChecked } = useStore()
  const L = useLookup()
  const canEdit = can(user, 'incidentes.editar')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [fined, setFined] = useState<{ vehicleId: string; driverId?: string } | null>(null)
  const [confirming, setConfirming] = useState(false)
  const pending = fineReviews(data).filter((x) => x.weekly || x.event)
    .sort((a, b) => Number(!!b.event) - Number(!!a.event) || carName(a.vehicle).localeCompare(carName(b.vehicle), 'es', { numeric: true }))
  const mark = async (ids: string[]) => {
    setBusy(true); setError('')
    try { await markFinesChecked(ids) } catch (e) { setError((e as Error).message) } finally { setBusy(false); setConfirming(false) }
  }

  return (
    <Card title="Coches por revisar" actions={canEdit && pending.length > 1 && <button className="btn btn-sm" disabled={busy} onClick={() => setConfirming(true)}>Marcar todos sin multas</button>}>
      <p className="muted small">Todos los coches se revisan cada semana, y también cuando se entregan o se devuelven. La lista semanal empieza de nuevo cada lunes.</p>
      {error && <p className="form-error">{error}</p>}
      {pending.length === 0 ? <Empty>Todos los coches están revisados esta semana.</Empty> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Coche</th><th>Motivo</th><th>Última revisión</th>{canEdit && <th></th>}</tr></thead>
            <tbody>{pending.map(({ vehicle: v, last, event }) => (
              <tr key={v.id}>
                <td><Link to={`/flota/${v.id}`}>{carName(v)}</Link><div className="muted small">{v.plates}</div></td>
                <td>{event
                  ? <><Badge tone="amber">{event.kind === 'entrega' ? 'Entregado' : 'Devuelto'}</Badge> <span className="small muted">{fecha(event.date)} · {L.driver(event.driverId)?.name}</span></>
                  : <Badge>Semanal</Badge>}</td>
                <td className="small">{last ? fecha(last) : <span className="muted">Nunca</span>}</td>
                {canEdit && <td className="row-actions">
                  <button className="btn btn-sm" disabled={busy} onClick={() => mark([v.id])}>Sin multas</button>{' '}
                  <button className="btn btn-sm btn-ghost" disabled={busy}
                    onClick={() => setFined({ vehicleId: v.id, driverId: event?.kind === 'devolucion' ? event.driverId : undefined })}>Registrar multa</button>
                </td>}
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <Modal open={confirming} title="Marcar todos sin multas" onClose={() => setConfirming(false)}>
        <p>Se marcarán {pending.length} coches como revisados hoy y sin multas. Si alguno tiene, regístrala primero.</p>
        <div className="form-actions"><button className="btn btn-primary" disabled={busy} onClick={() => mark(pending.map((x) => x.vehicle.id))}>{busy ? 'Guardando…' : 'Ya los revisé todos'}</button></div>
      </Modal>
      <Modal open={!!fined} title="Registrar multa" onClose={() => setFined(null)} wide>
        {fined && <IncidentForm {...fined} type="Multa" onDone={() => { setFined(null); mark([fined.vehicleId]) }} />}
      </Modal>
    </Card>
  )
}
