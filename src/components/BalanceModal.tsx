// Resumen de cobranza de un conductor o de un coche: sus rentas con lo que se debe, los últimos movimientos y las
// acciones de cada renta (cobrar, pausar o reanudar, finalizar) sin salir de Cobranza.
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useLookup, useStore } from '../data/store'
import { canOpen } from '../data/modules'
import { can } from '../data/permissions'
import { carName, driverBalance, rentalBalance, vehicleBalance } from '../lib/calc'
import { fecha, mxn } from '../lib/format'
import { EndRentalForm, PauseRentalForm, PaymentForm, ResumeRentalForm } from './forms'
import { Modal, StatusBadge } from './ui'
import { Icon } from './Icon'

export type BalanceTarget = { kind: 'conductor' | 'coche'; id: string }
type Action = 'pago' | 'pausa' | 'finalizar'

export function BalanceModal({ target, onClose }: { target: BalanceTarget; onClose: () => void }) {
  const { data, user } = useStore()
  const L = useLookup()
  const [step, setStep] = useState<{ action: Action; rentalId: string } | null>(null)
  const canPay = can(user, 'cobranza.editar')
  const canEdit = can(user, 'rentas.editar')
  const isDriver = target.kind === 'conductor'
  const back = () => setStep(null)

  const own = data.rentals.filter((r) => (isDriver ? r.driverId : r.vehicleId) === target.id)
  const total = isDriver ? driverBalance(data, target.id) : vehicleBalance(data, target.id)
  // La renta actual primero; de las pasadas, solo las que tienen saldo.
  const rentals = own
    .map((r) => ({ r, balance: rentalBalance(data, r.id).balance }))
    .filter(({ r, balance }) => r.status === 'activa' || balance !== 0)
    .sort((a, b) => Number(b.r.status === 'activa') - Number(a.r.status === 'activa') || b.r.startDate.localeCompare(a.r.startDate))
  const ids = new Set(own.map((r) => r.id))
  const moves = [
    ...data.charges.filter((c) => !c.voided && ids.has(c.rentalId)).map((c) => ({ id: c.id, rentalId: c.rentalId, date: c.date, text: c.concept, amount: c.amount, paid: false })),
    ...data.payments.filter((p) => !p.voided && ids.has(p.rentalId)).map((p) => ({ id: p.id, rentalId: p.rentalId, date: p.date, text: p.method === 'deposito' ? 'Depósito aplicado' : p.method === 'efectivo' ? 'Pago en efectivo' : 'Pago por transferencia', amount: p.amount, paid: true })),
  ].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6)

  const vehicle = isDriver ? undefined : L.vehicle(target.id)
  const name = vehicle ? `${carName(vehicle)} · ${vehicle.plates}` : L.driver(target.id)?.name ?? ''
  const other = (rentalId: string) => {
    const r = L.rental(rentalId)
    const v = L.vehicle(r.vehicleId)
    return isDriver ? `${carName(v)} · ${v.plates}` : L.driver(r.driverId)?.name
  }
  const page = isDriver ? `/conductores/${target.id}` : `/flota/${target.id}`

  const rental = step && data.rentals.find((r) => r.id === step.rentalId)
  if (step && rental) {
    const title = step.action === 'pago' ? 'Registrar pago' : step.action === 'finalizar' ? 'Finalizar renta' : rental.paused ? 'Reanudar renta' : 'Pausar renta'
    return (
      <Modal open title={title} onClose={onClose}>
        <button type="button" className="link" style={{ marginBottom: 12 }} onClick={back}><Icon name="back" />Volver al resumen</button>
        {step.action === 'pago' && <PaymentForm rentalId={rental.id} onDone={back} />}
        {step.action === 'finalizar' && <EndRentalForm rental={rental} onDone={back} />}
        {step.action === 'pausa' && (rental.paused ? <ResumeRentalForm rental={rental} onDone={back} /> : <PauseRentalForm rental={rental} onDone={back} />)}
      </Modal>
    )
  }

  return (
    <Modal open wide title={name} onClose={onClose}>
      <dl className="dl">
        {vehicle && <><dt>Estado del coche</dt><dd><StatusBadge value={vehicle.status} /></dd></>}
        <dt>Cargado</dt><dd>{mxn(total.charged)}</dd>
        <dt>Pagado</dt><dd>{mxn(total.paid)}</dd>
        <dt>Saldo</dt><dd className={total.balance > 0 ? 'neg' : ''}>{mxn(total.balance)}</dd>
      </dl>

      <h3 className="modal-section">{isDriver ? 'Rentas' : 'Quién lo trae y quién debe'}</h3>
      {rentals.length === 0 ? <p className="muted">Sin renta activa ni saldos pendientes.</p> : (
        <ul className="balance-rentals">
          {rentals.map(({ r, balance }) => (
            <li key={r.id}>
              <div className="balance-rental-info">
                <b>{other(r.id)}</b> <StatusBadge value={r.paused ? 'pausada' : r.status} />
                <div className="muted small">
                  {r.endDate ? `${fecha(r.startDate)} – ${fecha(r.endDate)}` : `Desde el ${fecha(r.startDate)}`} · {mxn(r.weeklyRate)}/sem
                  {r.paused && ` · en pausa desde el ${fecha(r.paused.since)}: ${r.paused.reason}`}
                </div>
              </div>
              <span className={`num ${balance > 0 ? 'neg' : ''}`}>{mxn(balance)}</span>
              <div className="balance-actions">
                {canPay && (r.status === 'activa' || balance > 0) && <button className="btn btn-sm btn-primary" onClick={() => setStep({ action: 'pago', rentalId: r.id })}>Registrar pago</button>}
                {canEdit && r.status === 'activa' && <button className="btn btn-sm" onClick={() => setStep({ action: 'pausa', rentalId: r.id })}>{r.paused ? 'Reanudar' : 'Pausar'}</button>}
                {canEdit && r.status === 'activa' && <button className="btn btn-sm" onClick={() => setStep({ action: 'finalizar', rentalId: r.id })}>Finalizar</button>}
              </div>
            </li>
          ))}
        </ul>
      )}

      <h3 className="modal-section">Últimos movimientos</h3>
      <div className="table-wrap"><table className="table compact">
        <thead><tr><th>Fecha</th><th>Concepto</th><th>{isDriver ? 'Coche' : 'Conductor'}</th><th className="num">Cargo</th><th className="num">Pago</th></tr></thead>
        <tbody>{moves.map((m) => (
          <tr key={m.id}><td>{fecha(m.date)}</td><td>{m.text}</td><td>{other(m.rentalId)}</td><td className="num">{!m.paid && mxn(m.amount)}</td><td className="num">{m.paid && mxn(m.amount)}</td></tr>
        ))}</tbody>
      </table></div>

      {canOpen(user, page) && <div className="form-actions"><Link className="btn" to={page}>Ver expediente completo</Link></div>}
    </Modal>
  )
}
