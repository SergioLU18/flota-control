-- Pausar rentas: el conductor se da de baja (o deja de pagar por un tiempo) y no se le debe seguir cobrando.
--   · La renta sigue "activa" (el coche sigue asignado) con pausada_desde: ese es el primer día que ya no se cobra.
--     Si el coche ya se devolvió, la renta se finaliza, no se pausa.
--   · Al pausar se cancelan las semanas ya cobradas que empiezan ese día o después. La semana en curso se queda completa,
--     igual que al finalizar; si hay que cobrar menos, se corrige el cargo.
--   · Al reanudar se elige desde qué día se cobra: hasta el domingo la parte proporcional y luego de lunes a domingo.
--     Los días en pausa no se cobran nunca.
--   · Mismo permiso que iniciar y finalizar: rentas.editar.

alter table public.rentas
  add column pausada_desde date,
  add column motivo_pausa  text,
  add column cobrar_desde  date, -- se pone al reanudar: antes de ese día ya no se genera nada
  add constraint rentas_pausa_completa check (
       (pausada_desde is null and motivo_pausa is null)
    or (pausada_desde is not null and pausada_desde >= fecha_inicio and coalesce(btrim(motivo_pausa), '') <> ''));

-- Una semana cancelada por una pausa deja libre su lugar, para poder cobrar parte de ella si la renta se reanuda.
-- Las que cancela una persona lo siguen ocupando, como antes.
do $$
declare
  v_nombre text;
begin
  select conname into strict v_nombre from pg_constraint where conrelid = 'public.cargos'::regclass and contype = 'x';
  execute format('alter table public.cargos drop constraint %I', v_nombre);
end $$;
alter table public.cargos add constraint cargos_renta_id_periodo_excl
  exclude using gist (renta_id with =, daterange(periodo_inicio, periodo_fin, '[]') with &&)
  where (tipo = 'renta' and motivo_cancelacion is distinct from 'Renta en pausa (cancelación automática)');

-- Igual que antes, más: las rentas en pausa no generan cargos y, al reanudarse, se cobran desde cobrar_desde.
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
    select id, fecha_inicio, tarifa_semanal, cobrar_desde from public.rentas
     where estado = 'activa' and pausada_desde is null and (p_renta_id is null or id = p_renta_id)
     for update
  loop
    select greatest(coalesce(max(periodo_fin) + 1, r.fecha_inicio + 1), r.cobrar_desde),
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

-- p_desde: el primer día que ya no se cobra.
create function public.pausar_renta(p_renta_id uuid, p_motivo text, p_desde date default public.hoy_merida()) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v public.rentas;
begin
  perform public.exigir_permiso('rentas.editar');
  if btrim(coalesce(p_motivo, '')) = '' then
    raise exception 'Escribe el motivo';
  end if;
  select * into v from public.rentas where id = p_renta_id and estado = 'activa' for update;
  if not found then
    raise exception 'La renta no existe o ya está finalizada';
  end if;
  if v.pausada_desde is not null then
    raise exception 'La renta ya está en pausa';
  end if;
  if p_desde is null or p_desde < v.fecha_inicio or p_desde > public.hoy_merida() then
    raise exception 'La fecha de la pausa va del inicio de la renta a hoy';
  end if;
  perform set_config('app.accion', 'Pausó renta: ' || btrim(p_motivo), true);

  perform public.generar_cargos(p_desde - 1, p_renta_id); -- lo que faltara cobrar hasta la pausa
  update public.cargos
     set cancelado_en = now(), cancelado_por = auth.uid(), motivo_cancelacion = 'Renta en pausa (cancelación automática)'
   where renta_id = p_renta_id and tipo = 'renta' and periodo_inicio >= p_desde and cancelado_en is null;
  update public.rentas set pausada_desde = p_desde, motivo_pausa = btrim(p_motivo) where id = p_renta_id;
end $$;

-- p_desde: el primer día que se vuelve a cobrar.
create function public.reanudar_renta(p_renta_id uuid, p_desde date default public.hoy_merida()) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v public.rentas;
begin
  perform public.exigir_permiso('rentas.editar');
  select * into v from public.rentas where id = p_renta_id and estado = 'activa' and pausada_desde is not null for update;
  if not found then
    raise exception 'La renta no existe o no está en pausa';
  end if;
  if p_desde is null or p_desde < v.pausada_desde or p_desde > public.hoy_merida() then
    raise exception 'La fecha para volver a cobrar va del inicio de la pausa a hoy';
  end if;
  perform set_config('app.accion', 'Reanudó renta', true);

  update public.rentas set pausada_desde = null, motivo_pausa = null, cobrar_desde = p_desde where id = p_renta_id;

  -- Semanas que canceló la pausa y que ya tocan: se vuelven a cobrar, completas o desde p_desde.
  insert into public.cargos (renta_id, tipo, fecha, periodo_inicio, periodo_fin, monto, concepto)
  select p_renta_id, 'renta', p_desde, p_desde, c.periodo_fin, round(v.tarifa_semanal * (c.periodo_fin - p_desde + 1) / 7),
         'Renta ' || (c.periodo_fin - p_desde + 1) || case when c.periodo_fin = p_desde then ' día' else ' días' end
    from public.cargos c
   where c.renta_id = p_renta_id and c.tipo = 'renta' and c.motivo_cancelacion = 'Renta en pausa (cancelación automática)'
     and c.periodo_inicio < p_desde and c.periodo_fin >= p_desde
  on conflict do nothing;
  insert into public.cargos (renta_id, tipo, fecha, periodo_inicio, periodo_fin, monto, concepto)
  select p_renta_id, 'renta', c.periodo_inicio, c.periodo_inicio, c.periodo_fin, c.monto, c.concepto
    from public.cargos c
   where c.renta_id = p_renta_id and c.tipo = 'renta' and c.motivo_cancelacion = 'Renta en pausa (cancelación automática)'
     and c.periodo_inicio >= p_desde
   order by c.periodo_inicio, c.creado_en desc
  on conflict do nothing;

  perform public.generar_cargos(public.hoy_merida() + (7 - extract(isodow from public.hoy_merida())::int), p_renta_id);
end $$;

grant execute on function public.pausar_renta(uuid, text, date), public.reanudar_renta(uuid, date) to authenticated;

update public.catalogo_permisos
   set descripcion = 'Iniciar, pausar y finalizar rentas y resolver el depósito'
 where clave = 'rentas.editar';
