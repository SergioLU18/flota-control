-- Borrar usuarios: solo un superadmin, y solo cuentas sin historial (una creada por error, un correo mal escrito).
--
--   · Quien ya capturó algo (rentas, pagos, km, fotos, bitácora…) no se borra: se desactiva. Lo impiden las llaves
--     foráneas hacia usuarios, que no tienen cascada; aquí solo se traduce el error a algo legible.
--   · No se borra a uno mismo ni a otro superadmin (primero se le cambia el rol).
--   · Se borra el perfil y la cuenta de Auth en la misma transacción: o se van los dos o ninguno.
--     La baja queda en la bitácora (módulo usuarios) con quién la hizo y los datos que tenía el perfil.

create function public.borrar_usuario(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_otro public.usuarios;
begin
  if public.rol_actual() is distinct from 'superadmin' then
    raise exception 'Solo un superadmin borra usuarios' using errcode = '42501';
  end if;
  if p_id = auth.uid() then
    raise exception 'No puedes borrar tu propia cuenta';
  end if;
  select * into v_otro from public.usuarios where id = p_id for update;
  if not found then
    raise exception 'Usuario no encontrado';
  end if;
  if v_otro.rol = 'superadmin' then
    raise exception 'No se borra a un superadmin: cámbiale primero el rol';
  end if;

  perform set_config('app.accion', 'Borró usuario', true);
  begin
    delete from public.usuarios where id = p_id;
    delete from auth.users where id = p_id;
  exception when foreign_key_violation then
    raise exception '% ya tiene movimientos registrados y no se puede borrar: desactiva su cuenta', v_otro.nombre;
  end;
end $$;

grant execute on function public.borrar_usuario(uuid) to authenticated;
