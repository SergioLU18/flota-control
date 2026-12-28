// Mapa de la casa de un conductor y de los lugares donde ha dormido el coche (Leaflet, como GpsMap).
// Se carga con React.lazy. Con `onPick`, un clic en el mapa marca la casa.
import { useEffect, useRef } from 'react'
import { Circle, CircleMarker, MapContainer, TileLayer, Tooltip, useMap, useMapEvents } from 'react-leaflet'
import { latLngBounds } from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { LatLng } from '../data/types'
import { HOME_RADIUS } from '../lib/calc'

export interface NightPoint extends LatLng { key: string; label: string; tone: 'green' | 'red' | 'gray' }

const MERIDA: [number, number] = [20.97, -89.62]

function Clicks({ onPick }: { onPick: (p: LatLng) => void }) {
  useMapEvents({ click: (e) => onPick({ lat: e.latlng.lat, lng: e.latlng.lng }) })
  return null
}

/** Encuadra todo al abrir; después solo se mueve si la casa queda fuera de la vista (coordenadas pegadas). */
function Encuadre({ home, nights }: { home?: LatLng; nights: NightPoint[] }) {
  const map = useMap()
  const initial = useRef([...(home ? [home] : []), ...nights].map((p) => [p.lat, p.lng] as [number, number]))
  useEffect(() => {
    // El contenedor termina de medirse después del primer render (Suspense, modal).
    const t = window.setTimeout(() => {
      map.invalidateSize()
      const pts = initial.current
      if (pts.length) map.fitBounds(latLngBounds(pts), { padding: [40, 40], maxZoom: 16, animate: false })
    }, 60)
    return () => window.clearTimeout(t)
  }, [map])
  useEffect(() => {
    if (home && !map.getBounds().contains([home.lat, home.lng])) map.setView([home.lat, home.lng], 17)
  }, [map, home?.lat, home?.lng]) // eslint-disable-line react-hooks/exhaustive-deps
  return null
}

export default function HomeMap({ home, nights = [], onPick, height = 320 }: { home?: LatLng; nights?: NightPoint[]; onPick?: (p: LatLng) => void; height?: number }) {
  return (
    <div className={`gps-map ${onPick ? 'gps-map-pick' : ''}`} style={{ height }}>
      <MapContainer center={MERIDA} zoom={12} scrollWheelZoom style={{ height: '100%', width: '100%' }}>
        <TileLayer url="https://tile.openstreetmap.org/{z}/{x}/{y}.png" maxZoom={19}
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' />
        {home && <Circle center={[home.lat, home.lng]} radius={HOME_RADIUS} className="home-area" interactive={false} />}
        {nights.map((n) => (
          <CircleMarker key={n.key} center={[n.lat, n.lng]} radius={7} weight={2} className={`gps-dot night-${n.tone}`}>
            <Tooltip className="gps-label">{n.label}</Tooltip>
          </CircleMarker>
        ))}
        {home && (
          <CircleMarker center={[home.lat, home.lng]} radius={9} weight={3} className="gps-dot home-dot" interactive={false}>
            <Tooltip permanent direction="top" offset={[0, -8]} className="gps-label">Casa</Tooltip>
          </CircleMarker>
        )}
        {onPick && <Clicks onPick={onPick} />}
        <Encuadre home={home} nights={nights} />
      </MapContainer>
    </div>
  )
}
