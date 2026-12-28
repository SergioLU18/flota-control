-- Pernoctas: comprobar que el coche duerme en el domicilio que dio el conductor.
--   · La casa se ubica en el mapa (conductores.casa_lat/lng). El texto del domicilio no se puede comparar con el GPS.
--     Si cambia el domicilio, la ubicación se borra y hay que volver a marcarla.
--   · pernoctas: una fila por renta activa y noche, con la parada más larga entre las 22:00 y las 08:00 (hora de Mérida).
--     No es una foto a una hora fija porque hay quien maneja de madrugada.
--   · Una tarea la va llenando cada 5 minutos con lo que ya guarda Orión en gps_posiciones. Solo coches rentados.
--   · Si durmió en su casa o no lo calcula la app (nightStatus en src/lib/calc.ts): así, al ubicar la casa,
--     también se comparan las noches que ya pasaron.

alter table public.conductores
  add column casa_lat          double precision,
  add column casa_lng          double precision,
  add column casa_ubicada_por  uuid references public.usuarios,
  add column casa_ubicada_en   timestamptz,
  add constraint conductores_casa_completa check ((casa_lat is null) = (casa_lng is null)),
  -- México; de paso rechaza latitud y longitud al revés.
  add constraint conductores_casa_en_mexico check (casa_lat between 14 and 33 and casa_lng between -119 and -86);

create function public.conductores_mudanza() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.casa_lat := null; new.casa_lng := null; new.casa_ubicada_por := null; new.casa_ubicada_en := null;
  return new;
end $$;
create trigger conductores_mudanza before update of domicilio on public.conductores
for each row when (lower(btrim(old.domicilio)) is distinct from lower(btrim(new.domicilio)))
execute function public.conductores_mudanza();

create function public.ubicar_casa(p_conductor_id uuid, p_lat double precision, p_lng double precision) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.exigir_permiso('conductores.editar');
  if p_lat is null or p_lng is null or p_lat not between 14 and 33 or p_lng not between -119 and -86 then
    raise exception 'Esa ubicación no está en México';
  end if;
  perform set_config('app.accion', 'Ubicó la casa en el mapa', true);
  update public.conductores
     set casa_lat = p_lat, casa_lng = p_lng, casa_ubicada_por = auth.uid(), casa_ubicada_en = now()
   where id = p_conductor_id;
  if not found then
    raise exception 'Conductor no encontrado';
  end if;
end $$;
grant execute on function public.ubicar_casa(uuid, double precision, double precision) to authenticated;

create table public.pernoctas (
  renta_id       uuid not null references public.rentas,
  fecha          date not null,              -- el día en que empieza la noche
  lat            double precision not null,  -- la parada más larga
  lng            double precision not null,
  minutos        integer not null default 0, -- cuánto duró dentro de la noche
  ultimo_reporte timestamptz,                -- último reporte del equipo; anterior a las 22:00 = sin señal toda la noche
  -- Parada en curso, para saber cuál es la más larga.
  parada_lat     double precision not null,
  parada_lng     double precision not null,
  parada_desde   timestamptz not null,
  primary key (renta_id, fecha)
);
create index pernoctas_fecha_idx on public.pernoctas (fecha);
-- La escribe solo la tarea. Sin auditoría, como gps_posiciones: nadie la captura.
select public.definir_acceso('pernoctas', '{conductores.ver,orion.ver}');
revoke insert, update on public.pernoctas from anon, authenticated;

-- Metros entre dos puntos (haversine).
create function public.metros(lat1 double precision, lng1 double precision, lat2 double precision, lng2 double precision)
returns double precision language sql immutable set search_path = '' as $$
  select 2 * 6371000 * asin(least(1, sqrt(
    sin(radians(lat2 - lat1) / 2) ^ 2 + cos(radians(lat1)) * cos(radians(lat2)) * sin(radians(lng2 - lng1) / 2) ^ 2)))
$$;

-- Orión da la hora como "17-11-2026 11:56:48", en hora de Mérida (igual que gpsTime en src/data/load.ts).
create function public.orion_hora(p text) returns timestamptz
language sql stable set search_path = '' as $$
  select case when p ~ '^\d{2}-\d{2}-\d{4} \d{2}:\d{2}:\d{2}$'
              then to_timestamp(p, 'DD-MM-YYYY HH24:MI:SS')::timestamp at time zone 'America/Merida' end
$$;

-- p_ahora solo cambia en las pruebas.
create function public.registrar_pernoctas(p_ahora timestamptz default now()) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_noche  date := ((p_ahora at time zone 'America/Merida') - interval '12 hours')::date;
  v_inicio timestamptz := (v_noche + time '22:00') at time zone 'America/Merida';
  v_fin    timestamptz := (v_noche + 1 + time '08:00') at time zone 'America/Merida';
  g        record;
  p        public.pernoctas;
  n        integer := 0;
begin
  if p_ahora < v_inicio or p_ahora > v_fin then
    return 0;
  end if;
  for g in
    select distinct on (r.id) r.id as renta_id, x.lat, x.lng, least(public.orion_hora(x.reportado_en), p_ahora) as reporte
      from public.rentas r join public.gps_posiciones x on x.vehiculo_id = r.vehiculo_id
     where r.estado = 'activa' and x.lat is not null and x.lng is not null
     order by r.id, public.orion_hora(x.reportado_en) desc nulls last
  loop
    n := n + 1;
    select * into p from public.pernoctas where renta_id = g.renta_id and fecha = v_noche for update;
    if not found then
      insert into public.pernoctas (renta_id, fecha, lat, lng, ultimo_reporte, parada_lat, parada_lng, parada_desde)
      values (g.renta_id, v_noche, g.lat, g.lng, g.reporte, g.lat, g.lng, greatest(g.reporte, v_inicio));
      continue;
    end if;
    -- Sin reporte nuevo no se suma tiempo: un equipo apagado no cuenta como coche estacionado.
    if g.reporte is null or g.reporte <= p.ultimo_reporte then
      continue;
    end if;
    p.ultimo_reporte := g.reporte;
    -- 150 m: lo que puede brincar el GPS de un coche parado.
    if public.metros(p.parada_lat, p.parada_lng, g.lat, g.lng) > 150 then
      p.parada_lat := g.lat; p.parada_lng := g.lng; p.parada_desde := greatest(g.reporte, v_inicio);
    end if;
    if extract(epoch from g.reporte - p.parada_desde) / 60 >= p.minutos then
      p.lat := p.parada_lat; p.lng := p.parada_lng;
      p.minutos := greatest(0, floor(extract(epoch from g.reporte - p.parada_desde) / 60));
    end if;
    update public.pernoctas
       set lat = p.lat, lng = p.lng, minutos = p.minutos, ultimo_reporte = p.ultimo_reporte,
           parada_lat = p.parada_lat, parada_lng = p.parada_lng, parada_desde = p.parada_desde
     where renta_id = g.renta_id and fecha = v_noche;
  end loop;
  return n;
end $$;
revoke execute on function public.registrar_pernoctas(timestamptz) from public, anon, authenticated;

-- Cada 5 minutos; fuera de la noche no hace nada. Igual que las demás tareas, se salta sin pg_cron (PGlite).
do $$
begin
  if not exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    raise notice 'Sin pg_cron: la tarea de pernoctas no se programa';
    return;
  end if;
  create extension if not exists pg_cron;
  perform cron.schedule('pernoctas', '*/5 * * * *', 'select public.registrar_pernoctas()');
end $$;
