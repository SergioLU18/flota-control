// Recorrido de un coche en un día sobre las zonas habituales de su conductor (Leaflet, como GpsMap). Con React.lazy.
import { useEffect } from 'react'
import { CircleMarker, MapContainer, Polyline, Rectangle, TileLayer, Tooltip, useMap } from 'react-leaflet'
import { latLngBounds } from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { LatLng, TrackPoint, Zone } from '../data/types'

const MERIDA: [number, number] = [20.97, -89.62]
const ll = (p: LatLng): [number, number] => [p.lat, p.lng]
const corners = (z: Zone): [[number, number], [number, number]] => [[z.y / 100, z.x / 100], [(z.y + 1) / 100, (z.x + 1) / 100]]

/** Encuadra el recorrido; si ese día no se movió, sus zonas o su última posición. */
function Encuadre({ track, zones, current }: { track: TrackPoint[]; zones: Zone[]; current?: LatLng }) {
  const map = useMap()
  // `current` cambia cada minuto: no vuelve a encuadrar, para no mover el mapa mientras alguien lo ve.
  useEffect(() => {
    const pts = track.length ? track.map(ll) : zones.length ? zones.flatMap(corners) : current ? [ll(current)] : []
    const t = window.setTimeout(() => {
      map.invalidateSize()
      if (pts.length) map.fitBounds(latLngBounds(pts), { padding: [40, 40], maxZoom: 15, animate: false })
    }, 60)
    return () => window.clearTimeout(t)
  }, [map, track, zones]) // eslint-disable-line react-hooks/exhaustive-deps
  return null
}

const hora = (iso: string) => new Date(iso).toLocaleTimeString('es-MX', { timeZone: 'America/Merida', hour: '2-digit', minute: '2-digit' })

export default function RouteMap({ track, zones, current, label, height = 420 }: { track: TrackPoint[]; zones: Zone[]; current?: LatLng; label: string; height?: number }) {
  const first = track[0]
  const last = track[track.length - 1]
  return (
    <div className="gps-map" style={{ height }}>
      <MapContainer center={MERIDA} zoom={11} scrollWheelZoom style={{ height: '100%', width: '100%' }}>
        <TileLayer url="https://tile.openstreetmap.org/{z}/{x}/{y}.png" maxZoom={19}
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' />
        {zones.map((z) => <Rectangle key={`${z.x},${z.y}`} bounds={corners(z)} className="route-zone" interactive={false} />)}
        {track.length > 1 && <Polyline positions={track.map(ll)} className="route-line" interactive={false} />}
        {first && <CircleMarker center={ll(first)} radius={6} weight={2} className="gps-dot route-start"><Tooltip className="gps-label">Empezó a las {hora(first.at)}</Tooltip></CircleMarker>}
        {(current ?? last) && (
          <CircleMarker center={ll(current ?? last)} radius={8} weight={2} className="gps-dot route-end">
            <Tooltip permanent direction="right" offset={[8, 0]} className="gps-label">{current ? label : `${label} · ${hora(last.at)}`}</Tooltip>
          </CircleMarker>
        )}
        <Encuadre track={track} zones={zones} current={current} />
      </MapContainer>
    </div>
  )
}
