-- =====================================================================
-- MIGRACIÓN 17 · TRANSPORTES GPS: VER E IMPORTAR TRASLADOS "FUERA DE RANGO"
-- "Fuera de rango" = la marcación GPS se hizo a más metros de la sede del cliente
-- que el radio permitido (150 m por defecto, o el geoRadius del cliente).
-- Cambios (la regla salida → entrada en otra sede NO cambia):
--   * La previsualización ahora LISTA los pares fuera de rango (antes solo los contaba).
--   * Parámetro opcional p_include_out_of_range (por defecto false = comportamiento anterior).
--     Si es true, esos pares se importan como 'Pendiente' con una nota de distancia,
--     para que el administrador los revise antes de aprobar.
-- Ejecutar en Supabase SQL Editor después de la migración 12.
-- =====================================================================
drop function if exists ops_transfers_preview(text, text, date, date, int);
drop function if exists ops_transfers_detect(text, text, date, date, int);

create or replace function ops_transfers_preview(
  p_admin_id text, p_hash text, p_from date, p_to date, p_max_gap_min int default 180,
  p_include_out_of_range boolean default false
)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r record; rt record;
  n_pairs int := 0; n_new int := 0; n_dup int := 0; n_norate int := 0; n_range int := 0;
  v_items jsonb := '[]'::jsonb;
  v_status text; v_oor boolean;
begin
  perform ops_assert_admin(p_admin_id, p_hash);
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Rango de fechas no válido'; end if;
  if p_max_gap_min is not null and (p_max_gap_min < 5 or p_max_gap_min > 1439) then raise exception 'El intervalo entre marcaciones debe estar entre 5 y 1439 minutos'; end if;

  for r in select * from ops_transfer_gps_candidates(p_from, p_to, p_max_gap_min) loop
    n_pairs := n_pairs + 1;
    v_oor := (r.from_in_range is false or r.to_in_range is false);
    if v_oor then n_range := n_range + 1; end if;

    if exists (
      select 1 from hvac_transfers t
      where t.source = 'gps'
        and (t.dedupe_key = 'gps:' || r.mark_from || ':' || r.mark_to
             or (t.mark_from = r.mark_from and t.mark_to = r.mark_to))
    ) then
      if not v_oor then n_dup := n_dup + 1; end if;
      continue;
    end if;

    -- Fuera de rango y sin incluirlos: se muestran para revisión, pero no se importan.
    if v_oor and not p_include_out_of_range then
      if jsonb_array_length(v_items) < 300 then
        v_items := v_items || jsonb_build_array(jsonb_build_object(
          'employee_id', r.employee_id, 'employee_name', r.employee_name, 'employee_role', r.employee_role,
          'date', r.work_date, 'from', r.from_client_name, 'to', r.to_client_name,
          'from_time', to_char(r.departure_time at time zone 'America/Bogota', 'HH24:MI'),
          'to_time', to_char(r.transfer_time at time zone 'America/Bogota', 'HH24:MI'),
          'gap_minutes', r.gap_minutes, 'amount', null, 'rate_source', null,
          'status', 'fuera_rango',
          'from_distance_m', r.from_distance_m, 'from_radius_m', r.from_radius_m,
          'to_distance_m', r.to_distance_m, 'to_radius_m', r.to_radius_m
        ));
      end if;
      continue;
    end if;

    select * into rt from ops_resolve_transport_rate(coalesce(r.to_client_id, ''), r.work_date);
    if rt.amount is null then
      n_norate := n_norate + 1;
      v_status := 'sin_tarifa';
    else
      n_new := n_new + 1;
      v_status := case when v_oor then 'nuevo_fuera_rango' else 'nuevo' end;
    end if;

    if jsonb_array_length(v_items) < 300 then
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'employee_id', r.employee_id,
        'employee_name', r.employee_name,
        'employee_role', r.employee_role,
        'date', r.work_date,
        'from', r.from_client_name,
        'to', r.to_client_name,
        'from_time', to_char(r.departure_time at time zone 'America/Bogota', 'HH24:MI'),
        'to_time', to_char(r.transfer_time at time zone 'America/Bogota', 'HH24:MI'),
        'gap_minutes', r.gap_minutes,
        'amount', rt.amount,
        'rate_source', rt.source,
        'status', v_status,
        'from_distance_m', r.from_distance_m,
        'from_radius_m', r.from_radius_m,
        'to_distance_m', r.to_distance_m,
        'to_radius_m', r.to_radius_m
      ));
    end if;
  end loop;

  return jsonb_build_object(
    'range', jsonb_build_object('from', p_from, 'to', p_to, 'gap_min', p_max_gap_min),
    'pairs', n_pairs, 'new', n_new, 'existing', n_dup,
    'out_of_range', n_range, 'no_rate', n_norate,
    'truncated', (n_new + n_norate) > 300,
    'items', v_items
  );
end $$;

-- 3) Importación definitiva. Repite la comprobación dentro de la transacción:
--    si dos administradores abren la misma previsualización, solo uno inserta.
create or replace function ops_transfers_detect(
  p_admin_id text, p_hash text, p_from date, p_to date, p_max_gap_min int default 180,
  p_include_out_of_range boolean default false
)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r record; rt record; v_key text; v_ins int;
  n_pairs int := 0; n_new int := 0; n_dup int := 0; n_norate int := 0; n_range int := 0; v_oor boolean; v_note text;
begin
  perform ops_assert_admin(p_admin_id, p_hash);
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Rango de fechas no válido'; end if;
  if p_max_gap_min is not null and (p_max_gap_min < 5 or p_max_gap_min > 1439) then raise exception 'El intervalo entre marcaciones debe estar entre 5 y 1439 minutos'; end if;

  perform pg_advisory_xact_lock(hashtext('ops_transfers_detect_gps'));
  for r in select * from ops_transfer_gps_candidates(p_from, p_to, p_max_gap_min) loop
    n_pairs := n_pairs + 1;
    v_oor := (r.from_in_range is false or r.to_in_range is false);
    if v_oor then
      n_range := n_range + 1;
      if not p_include_out_of_range then continue; end if;
    end if;
    v_note := case when v_oor then ' [MARCACIÓN FUERA DE RANGO: salida a ' || coalesce(r.from_distance_m::text, '?') || ' m de ' ||
      coalesce(r.from_radius_m::text, '?') || ' m permitidos; entrada a ' || coalesce(r.to_distance_m::text, '?') || ' m de ' ||
      coalesce(r.to_radius_m::text, '?') || ' m permitidos. Revisar antes de aprobar]' else '' end;

    v_key := 'gps:' || r.mark_from || ':' || r.mark_to;
    if exists (
      select 1 from hvac_transfers t
      where t.source = 'gps'
        and (t.dedupe_key = v_key or (t.mark_from = r.mark_from and t.mark_to = r.mark_to))
    ) then
      n_dup := n_dup + 1;
      continue;
    end if;

    select * into rt from ops_resolve_transport_rate(coalesce(r.to_client_id, ''), r.work_date);
    if rt.amount is null then
      n_norate := n_norate + 1;
      continue;
    end if;

    insert into hvac_transfers(
      source, employee_id, employee_name, employee_role, work_date, transfer_time, reason,
      from_client_id, from_client_name, to_client_id, to_client_name,
      amount, rate_source, rate_ref, status, dedupe_key, mark_from, mark_to, created_by
    ) values (
      'gps', r.employee_id, coalesce(r.employee_name, '(sin nombre)'), r.employee_role,
      r.work_date, r.transfer_time,
      'Traslado automático por GPS (salida ' || to_char(r.departure_time at time zone 'America/Bogota', 'HH24:MI') ||
      ' → entrada ' || to_char(r.transfer_time at time zone 'America/Bogota', 'HH24:MI') || ')' || v_note,
      r.from_client_id, r.from_client_name, r.to_client_id, r.to_client_name,
      rt.amount, rt.source, rt.rate_id, 'Pendiente', v_key, r.mark_from, r.mark_to, p_admin_id
    ) on conflict (dedupe_key) where dedupe_key is not null do nothing;

    get diagnostics v_ins = row_count;
    if v_ins > 0 then n_new := n_new + 1; else n_dup := n_dup + 1; end if;
  end loop;

  perform ops_audit_log(p_admin_id, 'transfers_detect', jsonb_build_object(
    'from', p_from, 'to', p_to, 'gap_min', p_max_gap_min,
    'pairs', n_pairs, 'created', n_new, 'duplicates', n_dup,
    'no_rate', n_norate, 'out_of_range', n_range, 'included_out_of_range', coalesce(p_include_out_of_range, false)
  ));
  return jsonb_build_object('pairs', n_pairs, 'created', n_new, 'duplicates', n_dup,
                            'no_rate', n_norate, 'out_of_range', n_range);
end $$;


grant execute on function ops_transfers_preview(text, text, date, date, int, boolean),
  ops_transfers_detect(text, text, date, date, int, boolean) to anon, authenticated;
