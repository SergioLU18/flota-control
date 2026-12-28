import { useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useLookup, useStore } from '../data/store'
import { BackLink, Badge, Card, Empty, Field, Modal, PageHeader, Stat, StatusBadge, Tabs } from '../components/ui'
import { ChargeForm, CorrectChargeForm, DepositForm, DriverForm, PaymentForm, StartRentalForm } from '../components/forms'
import { DOC_LABEL, carName, activeRentalOfDriver, driverBalance, licenseStatus, rentalBalance } from '../lib/calc'
import { TODAY, fecha, mes, mxn } from '../lib/format'
import { downloadCsv } from '../lib/files'
import { Select } from '../components/pickers'
import type { Charge, DocType, DriverDocument, Rental } from '../data/types'
import { can } from '../data/permissions'
import { Icon } from '../components/Icon'
import { DriverHome } from '../components/DriverHome'

type Tab = 'expediente' | 'casa' | 'cuenta' | 'estado' | 'rentas'

export default function DriverDetail() {
  const { id } = useParams()
  const { data, user, uploadDriverDocument, fileUrl, blacklistDriver, unblacklistDriver } = useStore()
  const L = useLookup()
  const d = data.drivers.find((x) => x.id === id)
  // ?tab=casa abre directo esa pestaña (así llegan los avisos del dashboard).
  const [params] = useSearchParams()
  const [tab, setTab] = useState<Tab>(params.get('tab') === 'casa' ? 'casa' : 'expediente')
  const [modal, setModal] = useState<'edit' | 'pay' | 'rent' | 'charge' | 'veto' | null>(null)
  const [vetoReason, setVetoReason] = useState('')
  const [vetoError, setVetoError] = useState('')
  const [deposit, setDeposit] = useState<Rental | null>(null)
  const [correcting, setCorrecting] = useState<Charge | null>(null)
  const [notice, setNotice] = useState('')
  const canEdit = can(user, 'conductores.editar')
  const seesRentals = can(user, 'rentas.ver') // tarifa y depósito
  const canRent = can(user, 'rentas.editar')
  const seesMoney = can(user, 'cobranza.ver') // saldos, cargos y pagos
  const canCharge = can(user, 'cobranza.editar')
  const canCorrect = can(user, 'cobranza.corregir')
  const canVeto = can(user, 'conductores.lista_negra')
  const [month, setMonth] = useState(TODAY.slice(0, 7))
  const [preview, setPreview] = useState<(DriverDocument & { url?: string }) | null>(null)
  const [docError, setDocError] = useState('')
  const [uploading, setUploading] = useState<DocType | null>(null)
  if (!d) return <Empty>No existe ese conductor. <Link to="/conductores">Volver</Link></Empty>

  const rentals = data.rentals.filter((r) => r.driverId === d.id).sort((a, b) => (a.startDate < b.startDate ? 1 : -1))
  const active = activeRentalOfDriver(data, d.id)
  const bal = driverBalance(data, d.id)
  const rentalIds = new Set(rentals.map((r) => r.id))
  const lic = licenseStatus(d)

  const upload = async (doc: DriverDocument, f: File) => {
    setUploading(doc.type); setDocError('')
    try { await uploadDriverDocument(d.id, doc.type, f, doc.type === 'licencia' ? d.licenseExpires : undefined) }
    catch (e) { setDocError((e as Error).message) }
    finally { setUploading(null) }
  }
  const open = async (doc: DriverDocument) => {
    setDocError('')
    try { setPreview({ ...doc, url: doc.fileKey ? await fileUrl(doc.fileKey) : undefined }) }
    catch (e) { setDocError((e as Error).message) }
  }

  // movimientos (cargos y pagos) para estado de cuenta
  const moves = [
    ...data.charges.filter((c) => !c.voided && rentalIds.has(c.rentalId)).map((c) => ({ date: c.date, concept: `${c.concept} (${L.vehicle(L.rental(c.rentalId).vehicleId).plates})`, charge: c.amount, payment: 0, source: c })),
    ...data.payments.filter((p) => !p.voided && rentalIds.has(p.rentalId)).map((p) => ({ date: p.date, concept: p.method === 'deposito' ? `Depósito aplicado${p.notes && p.notes !== 'Depósito aplicado al adeudo' ? ` · ${p.notes}` : ''}` : `Pago ${p.method}${p.notes ? ` · ${p.notes}` : ''}`, charge: 0, payment: p.amount, source: undefined as Charge | undefined })),
  ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : b.charge - a.charge))
  let run = 0
  const ledger = moves.map((m) => ({ ...m, balance: (run += m.charge - m.payment) }))
  // El mes actual siempre está en la lista (es el que se elige al abrir), aunque todavía no tenga movimientos.
  const months = [...new Set([TODAY.slice(0, 7), ...ledger.map((m) => m.date.slice(0, 7))])].sort().reverse()
  const opening = ledger.filter((m) => m.date.slice(0, 7) < month).at(-1)?.balance ?? 0
  const monthRows = ledger.filter((m) => m.date.slice(0, 7) === month)

  const exportCsv = () => downloadCsv(`estado-cuenta-${d.name.replace(/\s+/g, '-')}.csv`,
    [['Fecha', 'Concepto', 'Cargo', 'Pago', 'Saldo'], ...ledger.map((m) => [m.date, m.concept, m.charge || '', m.payment || '', m.balance])])

  return (
    <>
      <BackLink to="/conductores">Conductores</BackLink>
      <PageHeader module="conductores" title={d.name}
        subtitle={<>{d.phone}{d.curp && <> · CURP {d.curp}</>}</>}
        actions={<>
          {canEdit && <button className="btn" onClick={() => setModal('edit')}>Editar</button>}
          {canCharge && rentals.length > 0 && <button className="btn" onClick={() => setModal('charge')}>Agregar cargo</button>}
          {/* Sin coche pero con adeudo de una renta anterior: también se le cobra desde aquí. */}
          {canCharge && (active || bal.balance > 0) && <button className={`btn ${active ? 'btn-primary' : ''}`} onClick={() => setModal('pay')}>Registrar pago</button>}
          {canRent && !active && !d.blacklisted && <button className="btn btn-primary" onClick={() => setModal('rent')}>Asignar coche</button>}
          {canVeto && <button className={`btn ${d.blacklisted ? '' : 'btn-danger'}`} onClick={() => { setVetoReason(''); setVetoError(''); setModal('veto') }}>
            {d.blacklisted ? 'Quitar de lista negra' : 'Lista negra'}</button>}
        </>} />

      {d.blacklisted && (
        <div className="banner banner-red">
          <span><b>En la lista negra</b> desde el {fecha(d.blacklisted.at.slice(0, 10))} ({L.user(d.blacklisted.userId)?.name ?? 'sistema'}): {d.blacklisted.reason}. No se le puede rentar.</span>
        </div>
      )}
      {notice && <div className="banner banner-green" onClick={() => setNotice('')}>{notice}</div>}
      <div className="stats" data-tour="indicadores">
        {seesMoney && <Stat label="Saldo / adeudo" value={mxn(bal.balance)} tone={bal.balance > 0 ? 'red' : 'green'} icon="wallet" />}
        {seesMoney && <Stat label="Total pagado" value={mxn(bal.paid)} icon="cash" />}
        <Stat label="Coche actual" value={active ? L.vehicle(active.vehicleId).plates : '—'} hint={active && <Link to={`/flota/${active.vehicleId}`}>{L.vehicle(active.vehicleId).brand} {L.vehicle(active.vehicleId).model}</Link>} icon="car" />
        <Stat label="Licencia" value={fecha(d.licenseExpires)} tone={lic === 'vencida' ? 'red' : lic === 'por_vencer' || lic === 'sin_fecha' ? 'amber' : undefined}
          hint={lic === 'vencida' ? 'Vencida' : lic === 'por_vencer' ? 'Vence en menos de 30 días' : lic === 'sin_fecha' ? 'Sin vigencia capturada: edita al conductor' : 'Vigente'} icon="id" />
      </div>

      <Tabs value={tab} onChange={setTab} tabs={[['expediente', 'Expediente'], ['casa', 'Dónde duerme'], ['rentas', `Coches rentados (${rentals.length})`],
        ...(seesMoney ? [['cuenta', 'Movimientos'], ['estado', 'Estado de cuenta mensual']] as [Tab, string][] : [])]} />

      {tab === 'expediente' && (
        <div className="grid-2">
          <Card title="Datos de contacto">
            <dl className="dl">
              <dt>Teléfono</dt><dd>{d.phone}</dd>
              <dt>Correo</dt><dd>{d.email ?? '—'}</dd>
              <dt>Domicilio</dt><dd>{d.address}</dd>
              <dt>Licencia</dt><dd>{d.licenseNumber}</dd>
              <dt>Alta</dt><dd>{fecha(d.createdAt)}</dd>
              <dt>Notas</dt><dd>{d.notes || '—'}</dd>
            </dl>
          </Card>
          <Card title="Documentos">
            {docError && <p className="form-error">{docError}</p>}
            <ul className="doc-list">
              {d.documents.map((doc) => (
                <li key={doc.type}>
                  <span>{doc.uploaded ? <span className="doc-ok" aria-label="Subido"><Icon name="check" /></span> : <span className="doc-missing" aria-label="Pendiente" />}{DOC_LABEL[doc.type]}</span>
                  <span className="muted small">{doc.expires && `vence ${fecha(doc.expires)}`}</span>
                  <span className="row-actions">
                    {doc.uploaded && <button className="btn btn-sm btn-ghost" onClick={() => open(doc)}>Ver</button>}
                    {canEdit && <label className="btn btn-sm">{uploading === doc.type ? 'Subiendo…' : doc.uploaded ? 'Reemplazar' : 'Subir'}
                      <input type="file" hidden disabled={!!uploading} accept="image/jpeg,image/png,image/webp,image/heic,application/pdf" onChange={(e) => {
                        const f = e.target.files?.[0]; e.target.value = ''
                        if (f) upload(doc, f)
                      }} />
                    </label>}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
          <Card title="Referencias familiares" className="span-2">
            {d.references.length === 0 ? <Empty>Sin referencias capturadas.</Empty> : (
              <table className="table compact"><thead><tr><th>Nombre</th><th>Parentesco</th><th>Teléfono</th></tr></thead>
                <tbody>{d.references.map((r, i) => <tr key={i}><td>{r.name}</td><td>{r.relation}</td><td>{r.phone}</td></tr>)}</tbody></table>
            )}
          </Card>
        </div>
      )}

      {tab === 'casa' && <DriverHome driver={d} />}

      {tab === 'rentas' && (
        <Card title="Historial de coches rentados">
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Coche</th><th>Inicio</th><th>Fin</th>{seesRentals && <th className="num">Tarifa</th>}<th className="num">Km recorridos</th>{seesRentals && <th>Depósito</th>}{seesMoney && <th className="num">Saldo</th>}</tr></thead>
            <tbody>{rentals.map((r) => {
              const v = L.vehicle(r.vehicleId)
              return (
                <tr key={r.id}>
                  <td><Link to={`/flota/${v.id}`}>{carName(v)}</Link> <span className="muted small">{v.plates}</span></td>
                  <td>{fecha(r.startDate)}</td><td>{r.endDate ? fecha(r.endDate) : <StatusBadge value={r.paused ? 'pausada' : 'activa'} />}</td>
                  {seesRentals && <td className="num">{mxn(r.weeklyRate)}</td>}
                  <td className="num">{((r.endKm ?? v.currentKm) - r.startKm).toLocaleString('es-MX')}</td>
                  {seesRentals && <td><StatusBadge value={r.depositStatus} /> <span className="muted small">{mxn(r.deposit)}</span>
                    {canRent && r.status === 'finalizada' && r.depositStatus === 'retenido' && <button className="btn btn-sm btn-ghost" onClick={() => setDeposit(r)}>Resolver</button>}</td>}
                  {seesMoney && <td className="num">{mxn(rentalBalance(data, r.id).balance)}</td>}
                </tr>
              )
            })}</tbody>
          </table></div>
        </Card>
      )}

      {seesMoney && tab === 'cuenta' && (
        <Card title="Cargos y pagos" actions={<button className="btn btn-sm" onClick={exportCsv}><Icon name="download" />Exportar a Excel (CSV)</button>}>
          <div className="table-wrap"><table className="table compact">
            <thead><tr><th>Fecha</th><th>Concepto</th><th className="num">Cargo</th><th className="num">Pago</th><th className="num">Saldo</th>{canCorrect && <th></th>}</tr></thead>
            <tbody>{[...ledger].reverse().map((m, i) => (
              <tr key={i}><td>{fecha(m.date)}</td><td>{m.concept} {m.source && m.source.kind !== 'renta' && <Badge tone="amber">{m.source.kind === 'danio' ? 'daños' : 'extra'}</Badge>}</td>
                <td className="num">{m.charge ? mxn(m.charge) : ''}</td><td className="num pos">{m.payment ? mxn(m.payment) : ''}</td><td className="num">{mxn(m.balance)}</td>
                {canCorrect && <td className="row-actions">{m.source && <button className="btn btn-sm btn-ghost" onClick={() => setCorrecting(m.source!)}>Corregir</button>}</td>}</tr>
            ))}</tbody>
          </table></div>
        </Card>
      )}

      {seesMoney && tab === 'estado' && (
        <Card title={`Estado de cuenta · ${mes(month)}`} className="printable" actions={<>
          <Select label="Mes" value={month} onChange={setMonth} options={months.map((m) => ({ value: m, label: mes(m) }))} />
          <button className="btn btn-sm" onClick={() => window.print()}>Imprimir / PDF</button>
        </>}>
          <p><b>{d.name}</b> · {d.phone}</p>
          <table className="table compact">
            <thead><tr><th>Fecha</th><th>Concepto</th><th className="num">Cargo</th><th className="num">Pago</th><th className="num">Saldo</th></tr></thead>
            <tbody>
              <tr className="muted"><td></td><td>Saldo inicial</td><td></td><td></td><td className="num">{mxn(opening)}</td></tr>
              {monthRows.map((m, i) => <tr key={i}><td>{fecha(m.date)}</td><td>{m.concept}</td><td className="num">{m.charge ? mxn(m.charge) : ''}</td><td className="num">{m.payment ? mxn(m.payment) : ''}</td><td className="num">{mxn(m.balance)}</td></tr>)}
              <tr className="total"><td></td><td>Saldo al cierre</td><td className="num">{mxn(monthRows.reduce((a, m) => a + m.charge, 0))}</td><td className="num">{mxn(monthRows.reduce((a, m) => a + m.payment, 0))}</td><td className="num">{mxn(monthRows.at(-1)?.balance ?? opening)}</td></tr>
            </tbody>
          </table>
        </Card>
      )}

      <Modal open={!!preview} title={preview ? DOC_LABEL[preview.type] : ''} onClose={() => setPreview(null)} wide>
        {preview && (
          <div className="doc-preview">
            {preview.url
              ? (preview.fileName?.toLowerCase().endsWith('.pdf') ? <iframe src={preview.url} title={preview.fileName} /> : <img src={preview.url} alt={preview.fileName} />)
              : <div className="doc-placeholder"><strong>{preview.fileName}</strong><span className="muted small">No se encontró el archivo.</span></div>}
            <p className="muted small">{preview.fileName}{preview.expires && ` · vence ${fecha(preview.expires)}`}</p>
          </div>
        )}
      </Modal>
      <Modal open={modal === 'edit'} title="Editar conductor" onClose={() => setModal(null)} wide><DriverForm driver={d} onDone={() => setModal(null)} /></Modal>
      <Modal open={modal === 'pay'} title="Registrar pago" onClose={() => setModal(null)}>{active ? <PaymentForm rentalId={active.id} onDone={() => setModal(null)} /> : <PaymentForm driverId={d.id} onDone={() => setModal(null)} />}</Modal>
      <Modal open={modal === 'charge'} title="Agregar cargo" onClose={() => setModal(null)}><ChargeForm driverId={d.id} onDone={() => setModal(null)} /></Modal>
      <Modal open={!!correcting} title="Corregir cargo" onClose={() => setCorrecting(null)}>{correcting && <CorrectChargeForm charge={correcting} onDone={() => setCorrecting(null)} />}</Modal>
      <Modal open={!!deposit} title="Resolver depósito" onClose={() => setDeposit(null)}>
        {deposit && <DepositForm rental={deposit} onDone={(applied) => { setDeposit(null); setNotice(applied ? `Se aplicaron ${mxn(applied)} del depósito al adeudo.` : 'Depósito actualizado.') }} />}
      </Modal>
      <Modal open={modal === 'veto'} title={d.blacklisted ? 'Quitar de la lista negra' : 'Agregar a la lista negra'} onClose={() => setModal(null)}>
        <form className="form" onSubmit={async (e) => {
          e.preventDefault()
          if (!vetoReason.trim()) return setVetoError('Escribe el motivo.')
          try {
            await (d.blacklisted ? unblacklistDriver : blacklistDriver)(d.id, vetoReason.trim())
            setModal(null)
          } catch (err) { setVetoError((err as Error).message) }
        }}>
          <p className="muted small">{d.blacklisted
            ? 'Se le podrá volver a rentar. El motivo queda en la bitácora.'
            : `A ${d.name.split(' ')[0]} ya no se le podrá rentar y, si alguien lo vuelve a dar de alta con la misma CURP, teléfono, licencia o nombre, la app avisa. El motivo queda en la bitácora.`}</p>
          <Field label="Motivo (obligatorio)"><input value={vetoReason} onChange={(e) => setVetoReason(e.target.value)} autoFocus
            placeholder={d.blacklisted ? 'Ej. se aclaró el adeudo' : 'Ej. abandonó el coche, adeudo sin pagar, daños intencionales'} /></Field>
          {vetoError && <p className="form-error">{vetoError}</p>}
          <div className="form-actions"><button className={`btn ${d.blacklisted ? 'btn-primary' : 'btn-danger'}`} type="submit">{d.blacklisted ? 'Quitar de la lista negra' : 'Agregar a la lista negra'}</button></div>
        </form>
      </Modal>
      <Modal open={modal === 'rent'} title="Asignar coche" onClose={() => setModal(null)}><StartRentalForm driverId={d.id} onDone={() => setModal(null)} /></Modal>
    </>
  )
}
