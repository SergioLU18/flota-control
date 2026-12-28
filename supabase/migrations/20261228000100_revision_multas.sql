-- Revisión de multas: cada semana hay que revisar todos los coches, y además cada vez que uno se entrega o se devuelve.
--   · Cada fila dice que alguien revisó un coche ese día. Si tenía multa, la multa se registra como incidente (tipo "Multa").
--   · renta_id y renta_estado: la última renta del coche al revisarlo. Así la app sabe si se revisó después de la
--     entrega o de la devolución, aunque todo pase el mismo día.
--   · Los avisos los calcula la app (fineReviews en src/lib/calc.ts). Sin permisos nuevos: los de incidentes.

create table public.revisiones_multas (
  id            uuid primary key default gen_random_uuid(),
  vehiculo_id   uuid not null references public.vehiculos,
  fecha         date not null default public.hoy_merida(),
  renta_id      uuid references public.rentas,
  renta_estado  text check (renta_estado in ('activa', 'finalizada')),
  registrado_por uuid default auth.uid() references public.usuarios,
  creado_en     timestamptz not null default now(),
  check ((renta_id is null) = (renta_estado is null))
);
create index revisiones_multas_vehiculo_idx on public.revisiones_multas (vehiculo_id, fecha desc);
create index revisiones_multas_renta_idx on public.revisiones_multas (renta_id) where renta_id is not null;

create trigger revisiones_multas_auditar after insert or update or delete on public.revisiones_multas
for each row execute function public.auditar();

-- Se escribe solo con la RPC.
select public.definir_acceso('revisiones_multas', '{incidentes.ver}');

-- Marca como revisados hoy esos coches (los dados de baja se ignoran).
create function public.marcar_multas_revisadas(p_vehiculos uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.exigir_permiso('incidentes.editar');
  perform set_config('app.accion', 'Revisó multas', true);
  insert into public.revisiones_multas (vehiculo_id, renta_id, renta_estado)
  select v.id, r.id, r.estado
    from public.vehiculos v
    left join lateral (
      select x.id, x.estado from public.rentas x where x.vehiculo_id = v.id
       order by (x.estado = 'activa') desc, x.fecha_inicio desc, x.fecha_fin desc limit 1) r on true
   where v.id = any (p_vehiculos) and v.estado <> 'baja';
end $$;
grant execute on function public.marcar_multas_revisadas(uuid[]) to authenticated;

-- Bitácora: las revisiones van al módulo de incidentes.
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
      when 'gastos' then 'finanzas'
      when 'usuarios' then 'usuarios'
      when 'plantillas_permisos' then 'usuarios'
      else 'otro'
    end
  ) stored;
create index auditoria_modulo_idx on public.auditoria (modulo, en desc);
