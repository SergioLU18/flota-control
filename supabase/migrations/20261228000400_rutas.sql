-- Rutas: aprender por dónde se mueve cada conductor y avisar cuando el coche se sale de ahí o del estado.
--   · Cada reporte de Orión con movimiento se guarda en recorridos (30 días) y va marcando zonas_conductor:
--     cuadros de ~1 km con cuántos días distintos ha pasado por ahí. Con 2 días o más, el cuadro es "habitual".
--   · Los primeros 7 días con movimiento de un conductor solo se aprende. Después se avisa si el coche está a más de
--     3 km de cualquier cuadro habitual, y lo de lejos ya no se aprende solo: hay que marcar el aviso como normal.
--     Así un coche robado no se vuelve "normal" por pasar dos días en otro lado.
--   · Salir de Yucatán avisa siempre, desde el primer día y también en coches sin rentar. Antes, si llega a menos de
--     10 km del límite por una zona que no es habitual, avisa que está cerca.
--   · Cada aviso se abre y se cierra con 2 reportes seguidos, para que un brinco del GPS no cuente.
--   · Permiso nuevo orion.atender: lo reciben quienes ya ven Orión y editan rentas.

-- ============================================================
-- 1. Tablas (las escriben solo la tarea y la RPC; sin DELETE desde la app, como todas)
-- ============================================================

create table public.recorridos (
  vehiculo_id uuid not null references public.vehiculos,
  hora        timestamptz not null,   -- la del reporte
  renta_id    uuid references public.rentas,
  lat         double precision not null,
  lng         double precision not null,
  velocidad   numeric,
  primary key (vehiculo_id, hora)
);
create index recorridos_hora_idx on public.recorridos (hora);

create table public.zonas_conductor (
  conductor_id uuid not null references public.conductores on delete cascade,
  x            integer not null,      -- floor(lng * 100)
  y            integer not null,      -- floor(lat * 100)
  dias         integer not null default 1,
  ultimo_dia   date not null,
  primary key (conductor_id, x, y)
);

-- Cómo va cada coche con su último reporte.
create table public.vigilancia (
  vehiculo_id uuid primary key references public.vehiculos,
  renta_id    uuid references public.rentas,
  reporte     timestamptz not null,
  lat         double precision not null, -- último punto guardado en recorridos
  lng         double precision not null,
  dias        integer not null default 0, -- días que se llevan aprendidos del conductor
  zona_m      double precision,           -- metros a su zona habitual más cercana
  limite_m    double precision not null,  -- metros al límite del estado
  en_estado   boolean not null,
  conteo      smallint[] not null default '{0,0,0}' -- reportes seguidos que contradicen cada aviso: estado, ruta, limite
);

create table public.alertas_ruta (
  id           uuid primary key default gen_random_uuid(),
  vehiculo_id  uuid not null references public.vehiculos,
  renta_id     uuid references public.rentas,
  tipo         text not null check (tipo in ('estado', 'ruta', 'limite')),
  inicio       timestamptz not null,
  fin          timestamptz,               -- cuando volvió
  lat          double precision not null, -- dónde empezó
  lng          double precision not null,
  metros       double precision not null, -- estado y ruta: lo más lejos que llegó; limite: lo más cerca que estuvo
  resolucion   text check (resolucion in ('normal', 'revisada')),
  nota         text not null default '',
  atendida_por uuid references public.usuarios,
  atendida_en  timestamptz,
  check ((resolucion is null) = (atendida_en is null))
);
create unique index alertas_ruta_abierta_idx on public.alertas_ruta (vehiculo_id, tipo) where fin is null;
create index alertas_ruta_inicio_idx on public.alertas_ruta (inicio desc);

select public.definir_acceso(t, '{orion.ver}') from unnest('{recorridos,zonas_conductor,vigilancia,alertas_ruta}'::text[]) t;
revoke insert, update on public.recorridos, public.zonas_conductor, public.vigilancia, public.alertas_ruta from anon, authenticated;

-- A la bitácora solo va lo que hace una persona: atender el aviso.
create trigger alertas_ruta_auditar after update of resolucion on public.alertas_ruta
for each row execute function public.auditar();

insert into public.catalogo_permisos (orden, clave, modulo, nombre, requiere, descripcion)
select orden, 'orion.atender', 'orion', 'Atender avisos', '{orion.ver}',
       'Marcar como normal o revisado un aviso de ruta inusual o de salida del estado'
  from public.catalogo_permisos where clave = 'bitacora.ver';
update public.catalogo_permisos set orden = orden + 1
 where orden >= (select orden from public.catalogo_permisos where clave = 'orion.atender') and clave <> 'orion.atender';
update public.usuarios
   set permisos = public.normalizar_permisos(permisos || '{orion.atender}')
 where rol = 'admin' and permisos @> '{orion.ver,rentas.editar}';
update public.plantillas_permisos
   set permisos = public.normalizar_permisos(permisos || '{orion.atender}')
 where permisos @> '{orion.ver,rentas.editar}';

-- ============================================================
-- 2. Límite de Yucatán
-- ============================================================

-- (lng, lat). Límite por tierra con Campeche y Quintana Roo del INEGI (vía geoBoundaries, CC BY 3.0 IGO), simplificado
-- con un error máximo de 100 m. Del lado del mar se recorre mar adentro: un malecón no es salir del estado.
create function public.limite_yucatan() returns polygon
language sql immutable parallel safe set search_path = '' as $$
  select '(
     (-90.3814,20.8480),(-90.3794,20.8483),(-90.3866,20.5556),(-90.3411,20.5537),(-90.3352,20.5763),(-90.3352,20.5413),(-90.2346,20.5453),(-90.2349,20.5441),
     (-90.2292,20.5436),(-90.2325,20.5199),(-90.2238,20.5192),(-90.2342,20.4705),(-90.1848,20.4610),(-90.1863,20.4369),(-90.1605,20.4419),(-90.1325,20.4397),
     (-90.1316,20.4431),(-90.1293,20.4404),(-90.1078,20.4315),(-90.1010,20.4253),(-90.0672,20.4252),(-90.0660,20.4340),(-90.0571,20.4330),(-90.0553,20.4445),
     (-90.0492,20.4542),(-90.0500,20.4560),(-90.0417,20.4665),(-90.0203,20.4771),(-90.0056,20.4774),(-90.0042,20.4870),(-89.8380,20.2872),(-89.8724,20.2876),
     (-89.8757,20.2531),(-89.8407,20.2510),(-89.8462,20.2097),(-89.8025,20.2016),(-89.8029,20.1649),(-89.7940,20.1362),(-89.7878,20.1444),(-89.7735,20.1531),
     (-89.7528,20.1765),(-89.7485,20.1793),(-89.5987,19.9982),(-89.6047,19.9383),(-89.5958,19.9374),(-89.5974,19.9211),(-89.5868,19.9205),(-89.5875,19.8744),
     (-89.5718,19.8530),(-89.5774,19.8535),(-89.5361,19.7975),(-89.5257,19.7756),(-89.4759,19.7712),(-89.4791,19.7406),(-89.4917,19.7422),(-89.4772,19.7111),
     (-89.4683,19.7002),(-89.4481,19.6984),(-89.4125,19.6494),(-89.2966,19.5512),(-89.2196,19.6080),(-89.2229,19.6367),(-89.1902,19.6333),(-89.1892,19.6440),
     (-89.1449,19.6374),(-89.1495,19.5812),(-89.1090,19.5823),(-89.1084,19.6123),(-89.1336,19.6146),(-89.1234,19.7034),(-89.0742,19.6942),(-89.0760,19.6854),
     (-89.0362,19.6780),(-89.0305,19.7088),(-88.9975,19.7049),(-88.9947,19.7274),(-89.0154,19.7230),(-89.0170,19.7264),(-89.0488,19.7215),(-89.0252,19.7767),
     (-89.0041,19.7720),(-88.9995,19.7980),(-88.9844,19.7982),(-88.9844,19.8052),(-88.9761,19.8108),(-88.9745,19.8181),(-88.9564,19.8168),(-88.9581,19.8105),
     (-88.9439,19.8134),(-88.9454,19.7919),(-88.9295,19.7909),(-88.9203,19.8040),(-88.9111,19.8009),(-88.9082,19.8207),(-88.9035,19.8310),(-88.8997,19.8333),
     (-88.8976,19.8369),(-88.9005,19.8611),(-88.8904,19.8585),(-88.8906,19.8610),(-88.8791,19.8624),(-88.8802,19.8781),(-88.8330,19.8782),(-88.8321,19.8816),
     (-88.8259,19.8799),(-88.8204,19.8905),(-88.8298,19.8986),(-88.8274,19.9045),(-88.8294,19.9060),(-88.8273,19.9109),(-88.8232,19.9081),(-88.8244,19.9048),
     (-88.8227,19.9041),(-88.8202,19.9056),(-88.8165,19.9045),(-88.8161,19.9155),(-88.8133,19.9183),(-88.8126,19.9256),(-88.8097,19.9260),(-88.8089,19.9341),
     (-88.8114,19.9352),(-88.8102,19.9449),(-88.8060,19.9446),(-88.8056,19.9538),(-88.7984,19.9525),(-88.7980,19.9749),(-88.7908,19.9720),(-88.7905,19.9921),
     (-88.7892,19.9956),(-88.7844,19.9952),(-88.7835,20.0082),(-88.7712,20.0077),(-88.7715,20.0135),(-88.7577,20.0122),(-88.7578,20.0139),(-88.7425,20.0151),
     (-88.7426,20.0086),(-88.7362,20.0097),(-88.7323,20.0141),(-88.7358,20.0160),(-88.7360,20.0176),(-88.7228,20.0132),(-88.7238,20.0055),(-88.7221,20.0051),
     (-88.7184,20.0103),(-88.7130,20.0092),(-88.7125,20.0123),(-88.7002,20.0104),(-88.6948,20.0300),(-88.6918,20.0292),(-88.6849,20.0774),(-88.6908,20.0770),
     (-88.6906,20.0899),(-88.6399,20.1204),(-88.6192,20.1172),(-88.6186,20.1278),(-88.6208,20.1318),(-88.6164,20.1345),(-88.6128,20.1343),(-88.6127,20.1331),
     (-88.5880,20.1315),(-88.5877,20.1405),(-88.5782,20.1392),(-88.5767,20.1481),(-88.5076,20.1434),(-88.5023,20.1901),(-88.5199,20.1923),(-88.4434,20.2381),
     (-88.4151,20.2330),(-88.4091,20.2397),(-88.4029,20.2395),(-88.4091,20.2521),(-88.4010,20.2518),(-88.3764,20.2570),(-88.3519,20.2590),(-88.3088,20.2535),
     (-88.2730,20.2699),(-88.2668,20.2691),(-88.2646,20.2903),(-88.2327,20.2902),(-88.2327,20.2870),(-88.1672,20.2854),(-88.1365,20.2814),(-88.0473,20.3663),
     (-88.0475,20.3788),(-88.0340,20.3789),(-87.9930,20.4180),(-87.9951,20.4473),(-87.9627,20.4467),(-87.7443,20.6538),(-87.5331,20.9996),(-87.5349,21.4894),
     (-87.4000,22.4000),(-91.2000,22.4000),(-91.2000,20.8500))'::polygon
$$;

-- Distancia aproximada al límite (error de 4% o menos: un grado no mide lo mismo a lo ancho que a lo alto).
create function public.metros_al_limite(p_lat double precision, p_lng double precision) returns double precision
language sql immutable set search_path = '' as $$
  select (path(public.limite_yucatan()) operator(pg_catalog.<->) point(p_lng, p_lat)) * 108000
$$;

-- ============================================================
-- 3. Aprender y avisar
-- ============================================================

-- Marca los cuadros por donde pasó en línea recta entre dos reportes. p_minimo = 2 los deja habituales de una vez.
create function public.aprender_tramo(p_conductor uuid, p_dia date, lat1 double precision, lng1 double precision,
                                      lat2 double precision, lng2 double precision, p_minimo integer default 1) returns void
language sql set search_path = '' as $$
  insert into public.zonas_conductor as z (conductor_id, x, y, dias, ultimo_dia)
  select distinct p_conductor, floor((lng1 + (lng2 - lng1) * i / n) * 100)::int, floor((lat1 + (lat2 - lat1) * i / n) * 100)::int, p_minimo, p_dia
    from (select greatest(1, ceil(public.metros(lat1, lng1, lat2, lng2) / 400))::int as n) t, generate_series(0, n) i
  on conflict (conductor_id, x, y) do update
     set dias = greatest(z.dias + (excluded.ultimo_dia > z.ultimo_dia)::int, excluded.dias),
         ultimo_dia = greatest(z.ultimo_dia, excluded.ultimo_dia)
$$;

-- p_ahora solo cambia en las pruebas.
create function public.vigilar_rutas(p_ahora timestamptz default now()) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  g         record;
  p         public.vigilancia;
  a         public.alertas_ruta;
  v_nuevo   boolean;
  v_mueve   boolean;
  v_dia     date;
  v_desde   record;
  v_normal  boolean;
  v_tipos   text[] := '{estado,ruta,limite}';
  v_cond    boolean[];
  v_metros  double precision;
  n         integer := 0;
begin
  for g in
    select distinct on (v.id) v.id as vehiculo_id, r.id as renta_id, r.conductor_id, x.lat, x.lng, x.velocidad,
           least(public.orion_hora(x.reportado_en), p_ahora) as reporte
      from public.gps_posiciones x
      join public.vehiculos v on v.id = x.vehiculo_id and v.estado <> 'baja'
      left join public.rentas r on r.vehiculo_id = v.id and r.estado = 'activa'
     where x.lat between 14 and 33 and x.lng between -119 and -86 and public.orion_hora(x.reportado_en) is not null
     order by v.id, public.orion_hora(x.reportado_en) desc
  loop
    select * into p from public.vigilancia where vehiculo_id = g.vehiculo_id for update;
    v_nuevo := not found;
    continue when not v_nuevo and g.reporte <= p.reporte;
    n := n + 1;
    -- 150 m: lo que puede brincar el GPS de un coche parado.
    v_mueve := v_nuevo or public.metros(p.lat, p.lng, g.lat, g.lng) > 150;
    -- El tramo desde el punto anterior solo se conoce si no hubo un hueco largo entre reportes.
    if not v_nuevo and p.renta_id is not distinct from g.renta_id and g.reporte - p.reporte <= interval '10 minutes' then
      select p.lat as lat, p.lng as lng into v_desde;
    else
      select g.lat as lat, g.lng as lng into v_desde;
    end if;
    if v_nuevo then
      p.conteo := '{0,0,0}';
    end if;
    p.vehiculo_id := g.vehiculo_id; p.renta_id := g.renta_id; p.reporte := g.reporte;

    p.en_estado := public.limite_yucatan() operator(pg_catalog.@>) point(g.lng, g.lat);
    p.limite_m := public.metros_al_limite(g.lat, g.lng);
    select coalesce(max(z.dias), 0),
           min(public.metros((z.y + 0.5) / 100, (z.x + 0.5) / 100, g.lat, g.lng)) filter (where z.dias >= 2)
      into p.dias, p.zona_m
      from public.zonas_conductor z where z.conductor_id = g.conductor_id;

    v_cond := array[
      not p.en_estado and p.limite_m > 300,
      p.dias >= 7 and p.zona_m > 3000,
      p.en_estado and p.limite_m < 10000 and coalesce(p.zona_m, 'infinity') > 3000];

    for i in 1..3 loop
      v_metros := case when i = 2 then coalesce(p.zona_m, 0) else p.limite_m end;
      select * into a from public.alertas_ruta where vehiculo_id = g.vehiculo_id and tipo = v_tipos[i] and fin is null;
      if v_cond[i] = (a.id is not null) then
        p.conteo[i] := 0;
        if a.id is not null then
          update public.alertas_ruta
             set metros = case when i = 3 then least(metros, v_metros) else greatest(metros, v_metros) end where id = a.id;
        end if;
      else
        p.conteo[i] := p.conteo[i] + 1;
        if p.conteo[i] >= 2 then
          p.conteo[i] := 0;
          if a.id is null then
            insert into public.alertas_ruta (vehiculo_id, renta_id, tipo, inicio, lat, lng, metros)
            values (g.vehiculo_id, g.renta_id, v_tipos[i], g.reporte, g.lat, g.lng, v_metros);
          else
            update public.alertas_ruta set fin = g.reporte where id = a.id;
          end if;
        end if;
      end if;
    end loop;

    if v_mueve then
      insert into public.recorridos (vehiculo_id, hora, renta_id, lat, lng, velocidad)
      values (g.vehiculo_id, g.reporte, g.renta_id, g.lat, g.lng, g.velocidad) on conflict do nothing;
      if g.conductor_id is not null then
        v_dia := (g.reporte at time zone 'America/Merida')::date;
        v_normal := exists (select 1 from public.alertas_ruta
                             where vehiculo_id = g.vehiculo_id and renta_id = g.renta_id and tipo in ('estado', 'ruta') and fin is null and resolucion = 'normal');
        -- Lo raro no se aprende hasta que alguien diga que es normal.
        if v_normal or not (v_cond[1] or v_cond[2]) then
          perform public.aprender_tramo(g.conductor_id, v_dia, v_desde.lat, v_desde.lng, g.lat, g.lng, case when v_normal then 2 else 1 end);
        end if;
      end if;
      p.lat := g.lat; p.lng := g.lng;
    end if;

    insert into public.vigilancia values (p.*)
    on conflict (vehiculo_id) do update
       set renta_id = excluded.renta_id, reporte = excluded.reporte, lat = excluded.lat, lng = excluded.lng, dias = excluded.dias,
           zona_m = excluded.zona_m, limite_m = excluded.limite_m, en_estado = excluded.en_estado, conteo = excluded.conteo;
  end loop;
  return n;
end $$;

-- 'normal': además aprende todo lo que recorrió durante el aviso. 'revisada': solo deja de avisar.
create function public.atender_alerta_ruta(p_id uuid, p_resolucion text, p_nota text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare
  a           public.alertas_ruta;
  v_conductor uuid;
begin
  perform public.exigir_permiso('orion.atender');
  if p_resolucion is null or p_resolucion not in ('normal', 'revisada') then
    raise exception 'Elige si es normal o si solo se revisó';
  end if;
  select * into a from public.alertas_ruta where id = p_id for update;
  if not found then
    raise exception 'Aviso no encontrado';
  end if;
  if a.resolucion is not null then
    raise exception 'Alguien ya atendió este aviso';
  end if;
  perform set_config('app.accion', case p_resolucion when 'normal' then 'Marcó ruta como normal' else 'Revisó aviso de ruta' end, true);
  update public.alertas_ruta
     set resolucion = p_resolucion, nota = btrim(coalesce(p_nota, '')), atendida_por = auth.uid(), atendida_en = now()
   where id = p_id;

  select conductor_id into v_conductor from public.rentas where id = a.renta_id;
  if p_resolucion = 'normal' and v_conductor is not null then
    perform public.aprender_tramo(v_conductor, (t.hora at time zone 'America/Merida')::date, t.lat1, t.lng1, t.lat, t.lng, 2)
      from (select hora, lat, lng,
                   case when hora - lag(hora) over w <= interval '10 minutes' then lag(lat) over w else lat end as lat1,
                   case when hora - lag(hora) over w <= interval '10 minutes' then lag(lng) over w else lng end as lng1
              from public.recorridos
             where vehiculo_id = a.vehiculo_id and renta_id = a.renta_id
               and hora >= a.inicio - interval '15 minutes' and hora <= coalesce(a.fin, 'infinity')
            window w as (order by hora)) t;
  end if;
end $$;
grant execute on function public.atender_alerta_ruta(uuid, text, text) to authenticated;

-- El detalle se guarda 30 días. Un lugar al que no va en 60 días deja de ser habitual.
create function public.limpiar_recorridos() returns void
language sql security definer set search_path = '' as $$
  delete from public.recorridos where hora < now() - interval '30 days';
  delete from public.zonas_conductor where ultimo_dia < public.hoy_merida() - 60;
$$;

revoke execute on function public.vigilar_rutas(timestamptz), public.limpiar_recorridos(),
  public.aprender_tramo(uuid, date, double precision, double precision, double precision, double precision, integer)
  from public, anon, authenticated;

-- ============================================================
-- 4. Bitácora: los avisos atendidos van al módulo de Orión
-- ============================================================

alter table public.auditoria drop column modulo;
alter table public.auditoria
  add column modulo text generated always as (
    case tabla
      when 'vehiculos' then 'flota'
      when 'polizas' then 'flota'
      when 'conductores' then 'conductores'
      when 'referencias_conductor' then 'conductores'
      when 'documentos_conductor' then 'conductores'
      when 'rentas' then 'rentas'
      when 'cargos' then 'cobranza'
      when 'pagos' then 'cobranza'
      when 'registros_km' then
        case when coalesce(despues, antes) ->> 'origen' = 'orion' then 'orion' else 'mantenimiento' end
      when 'servicios' then 'mantenimiento'
      when 'llantas' then 'mantenimiento'
      when 'tipos_servicio' then 'mantenimiento'
      when 'incidentes' then 'incidentes'
      when 'revisiones_multas' then 'incidentes'
      when 'inspecciones' then 'inspecciones'
      -- En un cambio solo vienen los campos que cambiaron; sin incidente_id se asume inspección.
      when 'fotos' then
        case when coalesce(despues, antes) ->> 'incidente_id' is not null then 'incidentes' else 'inspecciones' end
      when 'alertas_ruta' then 'orion'
      when 'gastos' then 'finanzas'
      when 'usuarios' then 'usuarios'
      when 'plantillas_permisos' then 'usuarios'
      else 'otro'
    end
  ) stored;
create index auditoria_modulo_idx on public.auditoria (modulo, en desc);

-- ============================================================
-- 5. Tareas. Igual que las demás, se saltan sin pg_cron (PGlite).
-- ============================================================
do $$
begin
  if not exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    raise notice 'Sin pg_cron: las tareas de rutas no se programan';
    return;
  end if;
  create extension if not exists pg_cron;
  perform cron.schedule('rutas', '* * * * *', 'select public.vigilar_rutas()');
  perform cron.schedule('rutas-limpieza', '30 9 * * *', 'select public.limpiar_recorridos()');
end $$;
