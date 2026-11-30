-- Revisión intermedia: inspección a mitad de la renta (p. ej. la semanal). Puede haber varias por renta;
-- la entrega y la recepción siguen siendo una por renta.
alter table public.inspecciones drop constraint inspecciones_tipo_check;
alter table public.inspecciones add constraint inspecciones_tipo_check check (tipo in ('entrega', 'intermedia', 'recepcion'));

alter table public.inspecciones drop constraint inspecciones_renta_id_tipo_key;
create unique index inspecciones_renta_id_tipo_key on public.inspecciones (renta_id, tipo) where tipo <> 'intermedia';

-- El km de una revisión intermedia es una lectura normal (origen manual): no es parte del cierre de la renta.
CREATE OR REPLACE FUNCTION public.registrar_inspeccion(p_id uuid, p_datos jsonb, p_fotos jsonb DEFAULT '[]'::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_vehiculo uuid := (p_datos ->> 'vehiculo_id')::uuid;
  v_renta    uuid := (p_datos ->> 'renta_id')::uuid;
  v_fecha    date := (p_datos ->> 'fecha')::date;
  v_km       integer := (p_datos ->> 'km')::integer;
  v_tipo     text := p_datos ->> 'tipo';
begin
  perform public.exigir_permiso('inspecciones.editar');
  if exists (select 1 from public.inspecciones where id = p_id) then
    return p_id;
  end if;
  perform set_config('app.accion', 'Registró inspección', true);
  insert into public.inspecciones (id, vehiculo_id, renta_id, tipo, fecha, km, combustible, notas)
  values (p_id, v_vehiculo, v_renta, v_tipo, v_fecha, v_km, (p_datos ->> 'combustible')::smallint, coalesce(p_datos ->> 'notas', ''));
  perform public.registrar_km_si_sube(v_vehiculo, v_fecha, v_km, case when v_tipo = 'intermedia' then 'manual' else v_tipo end, v_renta);
  perform public.insertar_fotos(p_fotos, p_id, null);
  return p_id;
end $function$;
