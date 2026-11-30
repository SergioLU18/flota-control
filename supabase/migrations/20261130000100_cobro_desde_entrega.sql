-- Cobro desde la entrega (30 nov 2026):
--   El día de la entrega no se cobra. Del día siguiente al domingo se cobra la parte proporcional de la tarifa
--   (tarifa / 7 por día) y desde ahí cada semana va de lunes a domingo, la que crea la tarea del lunes.
--   Ejemplo: tarifa 3,640, entrega el jueves → viernes a domingo = 3 × 520 = 1,560; el lunes siguiente, 3,640.
--   Antes cada renta se cobraba por semanas contadas desde su fecha de inicio (jueves a miércoles), y como la tarea
--   del lunes crea todo lo que empieza hasta el domingo, a una renta del jueves le caían dos semanas completas.
--
--   Las rentas que ya venían cobrándose con su propio día de la semana no se tocan: al terminar su última semana
--   cobrada se les cobra la parte hasta el domingo y de ahí siguen de lunes a domingo.
--   Las rentas activas que empezaron desde el lunes 23 nov se recalculan desde su entrega (ver el final).

-- Crea lo que falte cobrar hasta p_hasta. Idempotente: sigue donde terminó el último cargo de renta (aunque esté
-- cancelado, para no volver a crear una semana que alguien canceló) y la restricción EXCLUDE descarta traslapes.
create or replace function public.generar_cargos(p_hasta date default public.hoy_merida(), p_renta_id uuid default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  r       record;
  v_desde date;
  v_fin   date;
  v_dias  integer;
  v_sem   integer;
  v_k     integer;
  n       integer := 0;
begin
  if auth.uid() is not null and public.rol_actual() is null then
    raise exception 'Sin permiso para esta acción' using errcode = '42501';
  end if;
  -- Dentro de iniciar/finalizar renta, los cargos quedan en la bitácora con la acción de la renta.
  if coalesce(current_setting('app.accion', true), '') = '' then
    perform set_config('app.accion', 'Generó cargos semanales', true);
  end if;

  for r in
    select id, fecha_inicio, tarifa_semanal from public.rentas
     where estado = 'activa' and (p_renta_id is null or id = p_renta_id)
     for update
  loop
    select coalesce(max(periodo_fin) + 1, r.fecha_inicio + 1),
           count(*) filter (where periodo_fin - periodo_inicio = 6)
      into v_desde, v_sem
      from public.cargos where renta_id = r.id and tipo = 'renta';

    while v_desde <= p_hasta loop
      v_fin  := v_desde + (7 - extract(isodow from v_desde)::int); -- el domingo de esa semana
      v_dias := v_fin - v_desde + 1;
      if v_dias = 7 then v_sem := v_sem + 1; end if;

      insert into public.cargos (renta_id, tipo, fecha, periodo_inicio, periodo_fin, monto, concepto, creado_por)
      values (r.id, 'renta', v_desde, v_desde, v_fin, round(r.tarifa_semanal * v_dias / 7),
              case when v_dias = 7 then 'Renta semana ' || v_sem
                   else 'Renta ' || v_dias || case when v_dias = 1 then ' día' else ' días' end end,
              auth.uid())
      on conflict do nothing;
      get diagnostics v_k = row_count;
      n := n + v_k;
      v_desde := v_fin + 1;
    end loop;
  end loop;
  return n;
end $$;

-- Igual que antes, pero al entregar ya queda cobrado lo de esa semana (del día siguiente al domingo).
create or replace function public.iniciar_renta(p_vehiculo_id uuid, p_conductor_id uuid, p_tarifa_semanal numeric, p_deposito numeric default 0, p_fecha_inicio date default public.hoy_merida(), p_km_entrega integer default null, p_notas text default '')
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_km integer;
  v_id uuid;
begin
  perform public.exigir_permiso('rentas.editar');
  perform set_config('app.accion', 'Inició renta', true);

  select km_actual into v_km from public.vehiculos where id = p_vehiculo_id for update;
  if not found then
    raise exception 'Vehículo no encontrado';
  end if;
  v_km := coalesce(p_km_entrega, v_km);

  insert into public.rentas (vehiculo_id, conductor_id, fecha_inicio, tarifa_semanal, deposito, km_entrega, notas)
  values (p_vehiculo_id, p_conductor_id, p_fecha_inicio, p_tarifa_semanal, p_deposito, v_km, coalesce(p_notas, ''))
  returning id into v_id;

  insert into public.registros_km (vehiculo_id, fecha, km, origen, renta_id)
  values (p_vehiculo_id, p_fecha_inicio, v_km, 'entrega', v_id);

  perform public.generar_cargos(public.hoy_merida() + (7 - extract(isodow from public.hoy_merida())::int), v_id);
  return v_id;
end $$;

-- ============================================================
-- Rentas recientes: se recalculan desde la entrega
-- ============================================================
-- Las rentas activas que empezaron desde el lunes 23 nov se cobraron por semanas desde su día de inicio. Sus cargos
-- de renta se borran y se vuelven a crear con la regla nueva hasta el domingo de esta semana. Los pagos no se tocan.
-- Idempotente: si ya se recalculó, borra y vuelve a crear lo mismo.
do $$
declare
  v_hasta date := public.hoy_merida() + (7 - extract(isodow from public.hoy_merida())::int);
  v_renta uuid;
begin
  perform set_config('app.accion', 'Recalculó cargos: se cobra desde el día siguiente a la entrega, semanas de lunes a domingo', true);
  for v_renta in select id from public.rentas where estado = 'activa' and fecha_inicio >= date '2026-11-23' loop
    delete from public.cargos where renta_id = v_renta and tipo = 'renta';
    perform public.generar_cargos(v_hasta, v_renta);
  end loop;
end $$;
