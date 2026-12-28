import { useState } from 'react'
import { useLookup, useStore } from '../data/store'
import { Badge, Card, Field, Modal, PageHeader, ShowMore, Stat, StatusBadge, Tabs, norm, useShowMore } from '../components/ui'
import { Icon } from '../components/Icon'
import { BalanceModal, type BalanceTarget } from '../components/BalanceModal'
import { CorrectChargeForm, PaymentForm } from '../components/forms'
import { carName, depositsHeld, driverBalance, globalBalance, isBilling, monthIncome, vehicleBalance, weekIncome } from '../lib/calc'
import { CURRENT_MONDAY, TODAY, addDays, fecha, fechaCorta, mes, mxn } from '../lib/format'
import type { PaymentMethod } from '../data/types'
import { downloadCsv } from '../lib/files'
import { DateRangePicker } from '../components/pickers'
import type { Charge, Payment, Rental } from '../data/types'
import { can } from '../data/permissions'

type Tab = 'conductores' | 'coches' | 'pagos' | 'cargos'

const METHOD: Record<PaymentMethod, string> = { efectivo: 'efectivo', transferencia: 'transferencia', deposito: 'depósito aplicado' }

/** Por qué un conductor no está entre los activos. */
const situation = (paused: Rental['paused']) => paused
  ? <><StatusBadge value="pausada" /> <span className="muted small">desde el {fecha(paused.since)} · {paused.reason}</span></>
  : <Badge>Sin renta</Badge>

export default function Billing() {
  const { data, user, voidPayment } = useStore()
  const L = useLookup()
  const [tab, setTab] = useState<Tab>('conductores')
  const [paying, setPaying] = useState(false)
  const [detail, setDetail] = useState<BalanceTarget | null>(null)
  const [voiding, setVoiding] = useState<Payment | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const canEdit = can(user, 'cobranza.editar')
  const canVoid = can(user, 'cobranza.cancelar_pago')
  const canCorrect = can(user, 'cobranza.corregir')
  const [correcting, setCorrecting] = useState<Charge | null>(null)
  const g = globalBalance(data)

  const byDriver = data.drivers.map((d) => ({ d, ...driverBalance(data, d.id) })).filter((x) => x.charged > 0).sort((a, b) => b.balance - a.balance)
  const byVehicle = data.vehicles.map((v) => ({ v, ...vehicleBalance(data, v.id) })).filter((x) => x.charged > 0).sort((a, b) => b.balance - a.balance)
  // Los saldos abren solo con lo que se está cobrando; lo que está en pausa o ya sin renta va aparte.
  // El adeudo total los sigue incluyendo a todos.
  const [scope, setScope] = useState<'activos' | 'bajas'>('activos')
  const billing = data.rentals.filter(isBilling)
  const activeDrivers = new Set(billing.map((r) => r.driverId))
  const activeVehicles = new Set(billing.map((r) => r.vehicleId))
  const inScope = (active: boolean) => active === (scope === 'activos')
  const shownDrivers = byDriver.filter((x) => inScope(activeDrivers.has(x.d.id)))
  const shownVehicles = byVehicle.filter((x) => inScope(activeVehicles.has(x.v.id)))
  const inactiveDebt = byDriver.filter((x) => !activeDrivers.has(x.d.id) && x.balance > 0).reduce((a, x) => a + x.balance, 0)
  const totalRow = (rows: { charged: number; paid: number; balance: number }[], span: number) => {
    const sum = (k: 'charged' | 'paid' | 'balance') => mxn(rows.reduce((a, x) => a + x[k], 0))
    return <tfoot><tr className="total"><td colSpan={span}>Total</td><td className="num">{sum('charged')}</td><td className="num">{sum('paid')}</td><td className="num">{sum('balance')}</td></tr></tfoot>
  }
  const emptyRow = <tr><td colSpan={5} className="muted">Nada que mostrar aquí.</td></tr>
  const scopeButtons = (active: number, total: number, labels: [string, string]) => (
    <div className="toolbar">
      <div className="segmented" data-tour="cobranza-bajas">
        <button type="button" aria-pressed={scope === 'activos'} className={scope === 'activos' ? 'active' : ''} onClick={() => setScope('activos')}>{labels[0]} ({active})</button>
        <button type="button" aria-pressed={scope === 'bajas'} className={scope === 'bajas' ? 'active' : ''} onClick={() => setScope('bajas')}>{labels[1]} ({total - active})</button>
      </div>
    </div>
  )
  // Pagos y cargos: búsqueda por conductor, placas, unidad, notas o concepto, y rango de fechas.
  const [pf, setPf] = useState({ q: '', from: '', to: '' })
  const [cf, setCf] = useState({ q: '', from: addDays(CURRENT_MONDAY, -7), to: '' })
  const who = (rentalId: string) => {
    const r = L.rental(rentalId)
    const v = L.vehicle(r.vehicleId)
    return `${L.driver(r.driverId)?.name ?? ''} ${v.plates} ${v.unit ?? ''}`
  }
  const inRange = (date: string, f: { from: string; to: string }) => (!f.from || date >= f.from) && (!f.to || date <= f.to)
  const payments = data.payments
    .filter((p) => inRange(p.date, pf) && norm(`${who(p.rentalId)} ${p.notes ?? ''}`).includes(norm(pf.q.trim())))
    .sort((a, b) => (a.date < b.date ? 1 : -1))
  const charges = data.charges
    .filter((c) => inRange(c.date, cf) && norm(`${who(c.rentalId)} ${c.concept}`).includes(norm(cf.q.trim())))
    .sort((a, b) => (a.date < b.date ? 1 : -1))
  const pMore = useShowMore(60, JSON.stringify(pf))
  const cMore = useShowMore(60, JSON.stringify(cf))
  // Función y no componente: un componente definido aquí se volvería a montar en cada tecla y el campo perdería el foco.
  const filters = (f: { q: string; from: string; to: string }, set: (f: { q: string; from: string; to: string }) => void, placeholder: string) => (
    <div className="toolbar toolbar-row">
      <input className="search" placeholder={placeholder} value={f.q} onChange={(e) => set({ ...f, q: e.target.value })} />
      <DateRangePicker value={{ from: f.from, to: f.to }} onChange={(r) => set({ ...f, ...r })} />
      {(f.q || f.from || f.to) && <button className="btn btn-sm" onClick={() => set({ q: '', from: '', to: '' })}>Limpiar</button>}
    </div>
  )

  const exportAll = () => downloadCsv('historico-pagos.csv', [
    ['Fecha', 'Conductor', 'Coche', 'Monto', 'Método', 'Notas', 'Registró', 'Estado'],
    ...[...data.payments].sort((a, b) => (a.date < b.date ? -1 : 1)).map((p) => {
      const r = L.rental(p.rentalId)
      return [p.date, L.driver(r.driverId)?.name, L.vehicle(r.vehicleId).plates, p.amount, METHOD[p.method], p.notes, L.user(p.userId)?.name, p.voided ? `Cancelado: ${p.voided.reason}` : 'Vigente']
    }),
  ])

  return (
    <>
      <PageHeader module="cobranza" title="Cobranza" subtitle="Los cargos de la semana se generan solos cada lunes. Solo se registra lo que ya se pagó; no hay cobro en línea."
        actions={canEdit && <button className="btn btn-primary" data-tour="btn-registrar-pago" onClick={() => setPaying(true)}><Icon name="plus" />Registrar pago</button>} />
      {error && <div className="banner banner-red" onClick={() => setError('')}>{error}</div>}

      <div className="stats" data-tour="indicadores">
        <Stat label="Cobrado esta semana" value={mxn(weekIncome(data))} icon="trend" tone="green" />
        <Stat label={`Cobrado en ${mes(TODAY.slice(0, 7))}`} value={mxn(monthIncome(data))} icon="calendar" />
        <Stat label="Adeudo total" value={mxn(g.debt)} tone="red" icon="wallet"
          hint={<>{g.credit ? <>Saldos a favor: {mxn(g.credit)} · </> : null}{inactiveDebt > 0 && <>De bajas y pausas: {mxn(inactiveDebt)} · </>}Depósitos en garantía: {mxn(depositsHeld(data))}</>} />
        <Stat label="Histórico cobrado" value={mxn(g.paid)} hint={`de ${mxn(g.charged)} cargado`} icon="cash" />
      </div>

      <Tabs value={tab} onChange={setTab} tabs={[['conductores', 'Saldo por conductor'], ['coches', 'Saldo por coche'], ['pagos', 'Pagos'], ['cargos', 'Cargos recientes']]} />

      {tab === 'conductores' && (
        <Card>{scopeButtons(byDriver.filter((x) => activeDrivers.has(x.d.id)).length, byDriver.length, ['Activos', 'Bajas y pausas'])}<div className="table-wrap"><table className="table">
          <thead><tr><th>Conductor</th>{scope === 'bajas' && <th>Situación</th>}<th className="num">Cargado</th><th className="num">Pagado</th><th className="num">Saldo</th></tr></thead>
          <tbody>{!shownDrivers.length && emptyRow}{shownDrivers.map(({ d, charged, paid, balance }) => (
            <tr key={d.id} className="clickable" onClick={() => setDetail({ kind: 'conductor', id: d.id })}><td><button type="button" className="cell-button">{d.name}</button></td>{scope === 'bajas' && <td>{situation(data.rentals.find((r) => r.paused && r.driverId === d.id)?.paused)}</td>}<td className="num">{mxn(charged)}</td><td className="num">{mxn(paid)}</td><td className={`num ${balance > 0 ? 'neg' : ''}`}>{mxn(balance)}</td></tr>
          ))}</tbody>
          {totalRow(shownDrivers, scope === 'bajas' ? 2 : 1)}
        </table></div></Card>
      )}

      {tab === 'coches' && (
        <Card>{scopeButtons(byVehicle.filter((x) => activeVehicles.has(x.v.id)).length, byVehicle.length, ['Con renta activa', 'Sin renta o en pausa'])}<div className="table-wrap"><table className="table">
          <thead><tr><th>Coche</th><th>Estado</th><th className="num">Cargado</th><th className="num">Pagado</th><th className="num">Saldo</th></tr></thead>
          <tbody>{!shownVehicles.length && emptyRow}{shownVehicles.map(({ v, charged, paid, balance }) => (
            <tr key={v.id} className="clickable" onClick={() => setDetail({ kind: 'coche', id: v.id })}><td><button type="button" className="cell-button">{carName(v)}</button> <span className="muted small">{v.plates}</span></td><td><StatusBadge value={v.status} /> {data.rentals.some((r) => r.paused && r.vehicleId === v.id) && <StatusBadge value="pausada" />}</td><td className="num">{mxn(charged)}</td><td className="num">{mxn(paid)}</td><td className={`num ${balance > 0 ? 'neg' : ''}`}>{mxn(balance)}</td></tr>
          ))}</tbody>
          {totalRow(shownVehicles, 2)}
        </table></div></Card>
      )}

      {tab === 'pagos' && (
        <Card tour="pagos" title="Pagos" actions={<button className="btn btn-sm" onClick={exportAll}><Icon name="download" />Histórico a Excel (CSV)</button>}>
          {filters(pf, setPf, 'Buscar por conductor, placas, unidad o notas…')}
          <div className="table-wrap"><table className="table compact">
            <thead><tr><th>Fecha</th><th>Conductor</th><th>Coche</th><th>Método</th><th className="num">Monto</th><th>Registró</th>{canVoid && <th></th>}</tr></thead>
            <tbody>{payments.slice(0, pMore.n).map((p) => {
              const r = L.rental(p.rentalId)
              return (
                <tr key={p.id} className={p.voided ? 'voided' : ''}>
                  <td>{fecha(p.date)}</td>
                  <td>{L.driver(r.driverId)?.name}{p.notes && <div className="muted small">{p.notes}</div>}
                    {p.voided && <div className="small"><Badge tone="red">Cancelado</Badge> <span className="muted">{p.voided.reason} · {L.user(p.voided.userId)?.name}</span></div>}</td>
                  <td>{L.vehicle(r.vehicleId).plates}</td>
                  <td><Badge tone={p.method === 'efectivo' ? 'green' : p.method === 'deposito' ? 'amber' : 'blue'}>{METHOD[p.method]}</Badge></td>
                  <td className="num amount">{mxn(p.amount)}</td>
                  <td className="muted small">{L.user(p.userId)?.name}</td>
                  {canVoid && <td className="row-actions">{!p.voided && <button className="btn btn-sm btn-ghost" onClick={() => { setReason(''); setVoiding(p) }}>Cancelar</button>}</td>}
                </tr>
              )
            })}</tbody>
          </table></div>
          <ShowMore shown={Math.min(pMore.n, payments.length)} total={payments.length} step={60} onMore={pMore.more} />
        </Card>
      )}

      {tab === 'cargos' && (
        <Card tour="cargos" title="Cargos">
          {filters(cf, setCf, 'Buscar por conductor, placas, unidad o concepto…')}
          <div className="table-wrap"><table className="table compact">
            <thead><tr><th>Fecha</th><th>Conductor</th><th>Coche</th><th>Concepto</th><th className="num">Monto</th>{canCorrect && <th></th>}</tr></thead>
            <tbody>{charges.slice(0, cMore.n).map((c) => {
              const r = L.rental(c.rentalId)
              return (
                <tr key={c.id} className={c.voided ? 'voided' : ''}>
                  <td>{c.kind === 'renta' ? <>{fechaCorta(c.periodStart)} – {fechaCorta(c.periodEnd)}</> : fecha(c.date)}</td>
                  <td>{L.driver(r.driverId)?.name}</td><td>{L.vehicle(r.vehicleId).plates}</td>
                  <td>{c.concept} {c.kind !== 'renta' && <Badge tone="amber">{c.kind === 'danio' ? 'daños' : 'extra'}</Badge>}
                    {c.voided && <div className="small"><Badge tone="red">Cancelado</Badge> <span className="muted">{c.voided.reason} · {L.user(c.voided.userId)?.name}</span></div>}</td>
                  <td className="num amount">{mxn(c.amount)}</td>
                  {canCorrect && <td className="row-actions">{!c.voided && <button className="btn btn-sm btn-ghost" onClick={() => setCorrecting(c)}>Corregir</button>}</td>}
                </tr>
              )
            })}</tbody>
          </table></div>
          <ShowMore shown={Math.min(cMore.n, charges.length)} total={charges.length} step={60} onMore={cMore.more} />
          <p className="muted small">Por omisión se ven la semana actual y la anterior; cambia las fechas para buscar cargos más viejos. Los cargos por daños u otros se agregan desde el expediente del conductor o desde el incidente.</p>
        </Card>
      )}

      {detail && <BalanceModal target={detail} onClose={() => setDetail(null)} />}
      <Modal open={!!correcting} title="Corregir cargo" onClose={() => setCorrecting(null)}>{correcting && <CorrectChargeForm charge={correcting} onDone={() => setCorrecting(null)} />}</Modal>
      <Modal open={paying} title="Registrar pago" onClose={() => setPaying(false)}><PaymentForm onDone={() => setPaying(false)} /></Modal>
      <Modal open={!!voiding} title="Cancelar pago" onClose={() => setVoiding(null)}>
        {voiding && (
          <form className="form" onSubmit={async (e) => {
            e.preventDefault(); if (!reason.trim() || busy) return
            setBusy(true); setError('')
            try { await voidPayment(voiding.id, reason.trim()); setVoiding(null) } catch (err) { setError((err as Error).message) } finally { setBusy(false) }
          }}>
            <p>{L.driver(L.rental(voiding.rentalId).driverId)?.name} · {fecha(voiding.date)} · <b>{mxn(voiding.amount)}</b> {voiding.method}</p>
            <Field label="Motivo (obligatorio)" full><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ej. se capturó dos veces, monto equivocado" autoFocus /></Field>
            <p className="muted small">El pago no se borra: queda tachado en el historial, deja de contar para el saldo y la cancelación se guarda en la auditoría. Si el monto estaba mal, registra después el pago correcto.</p>
            {error && <p className="form-error">{error}</p>}
            <div className="form-actions"><button className="btn btn-danger" type="submit" disabled={!reason.trim() || busy}>Cancelar pago</button></div>
          </form>
        )}
      </Modal>
    </>
  )
}
