-- =====================================================================
-- MIGRACIÓN 23 · HORAS EXTRAS: COLUMNA DE CLIENTE + CORTES Y PDF CON
-- LAS MISMAS REGLAS DE TRANSPORTES (UNA LEGALIZACIÓN POR TÉCNICO,
-- CONSECUTIVOS LH-0001 REUTILIZABLES AL REVERTIR, DETALLE Y PAGO)
--
-- Corrige también el error de ops_ot_cut_detail ("aggregate function
-- calls cannot be nested" / ausencia de employee_id) y rellena
-- retroactivamente el cliente en las horas extras ya existentes a partir
-- de las marcaciones de asistencia (mark_in / mark_out).
--
-- Ejecutar una sola vez en Supabase SQL Editor.
-- =====================================================================

-- 1) Columnas de cliente en hvac_overtime y relleno retroactivo desde asistencia
alter table hvac_overtime add column if not exists client_id text;
alter table hvac_overtime add column if not exists client_name text;

do $$
begin
  perform set_config('ops.unlock', 'on', true);
  update hvac_overtime o
     set client_id   = coalesce(o.client_id, src.cid),
         client_name = coalesce(nullif(btrim(o.client_name), ''), src.cname)
    from (
      select h.id,
             coalesce(nullif(btrim(a_out.cliente_id::text), ''), nullif(btrim(a_in.cliente_id::text), '')) as cid,
             case
               when nullif(btrim(a_in.cliente_nombre), '') is not null
                and nullif(btrim(a_out.cliente_nombre), '') is not null
                and lower(btrim(a_in.cliente_nombre)) <> lower(btrim(a_out.cliente_nombre))
                 then btrim(a_in.cliente_nombre) || ' → ' || btrim(a_out.cliente_nombre)
               else coalesce(nullif(btrim(a_out.cliente_nombre), ''), nullif(btrim(a_in.cliente_nombre), ''))
             end as cname
        from hvac_overtime h
        left join asistencia a_in  on a_in.id::text  = h.mark_in
        left join asistencia a_out on a_out.id::text = h.mark_out
       where coalesce(btrim(h.client_name), '') = ''
    ) src
   where o.id = src.id
     and coalesce(src.cname, '') <> '';
  perform set_config('ops.unlock', 'off', true);
end $$;

-- 2) Tabla de consecutivos de legalización de horas extras (misma regla que hvac_transport_legalizations)
create table if not exists hvac_overtime_legalizations (
  id            uuid primary key default gen_random_uuid(),
  consecutive   bigint not null,
  cut_id        uuid not null references operational_cuts(id) on delete cascade,
  employee_id   text not null,
  employee_name text,
  created_at    timestamptz not null default now(),
  unique (cut_id, employee_id),
  unique (consecutive)
);
alter table hvac_overtime_legalizations enable row level security;
revoke all on table hvac_overtime_legalizations from anon, authenticated;

alter table operational_cuts add column if not exists paid_at   timestamptz;
alter table operational_cuts add column if not exists paid_by   text;
alter table operational_cuts add column if not exists paid_note text;

-- Asignación interna del menor consecutivo libre por técnico en un corte de horas extras
create or replace function ops_ot_cut_assign(p_cut_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare r record;
begin
  perform pg_advisory_xact_lock(hashtext('hvac_overtime_legalization_seq'));
  for r in
    select o.employee_id, min(o.employee_name) as employee_name
      from hvac_overtime o
     where o.cut_id = p_cut_id
       and not exists (select 1 from hvac_overtime_legalizations l
                        where l.cut_id = p_cut_id and l.employee_id = o.employee_id)
     group by o.employee_id
     order by min(o.employee_name), o.employee_id
  loop
    insert into hvac_overtime_legalizations(consecutive, cut_id, employee_id, employee_name)
    values (
      (select g.n from generate_series(1, coalesce((select max(consecutive) from hvac_overtime_legalizations), 0) + 1) g(n)
        where not exists (select 1 from hvac_overtime_legalizations x where x.consecutive = g.n)
        order by g.n limit 1),
      p_cut_id, r.employee_id, r.employee_name);
  end loop;
end $$;
revoke all on function ops_ot_cut_assign(uuid) from public, anon, authenticated;

-- 3) Fuente de candidatos con cliente incluido (soporta una o varias sedes en el mismo tramo extra)
drop function if exists ops_ot_candidates(date, date, text);

create or replace function ops_ot_candidates(
  p_from date,
  p_to date,
  p_tech_id text default null
)
returns table (
  employee_id text,
  employee_name text,
  employee_role text,
  work_date date,
  overtime_type text,
  hours numeric,
  start_local timestamp,
  end_local timestamp,
  mark_in text,
  mark_out text,
  client_id text,
  client_name text,
  has_out_of_range boolean
)
language plpgsql stable security definer set search_path = public as $$
declare
  v_sched jsonb;
  v_end time; v_tol time;
  v_sat_end time; v_sat_tol time;
  v_night time := time '19:00';
  v_night_old time := time '21:00';
  v_reform date := date '2025-12-25';
begin
  select value into v_sched from ops_settings where key = 'schedule';
  v_end     := coalesce(nullif(v_sched->>'workday_end','')::time, time '16:30');
  v_tol     := coalesce(nullif(v_sched->>'tolerance_end','')::time, time '17:00');
  v_sat_end := coalesce(nullif(v_sched->>'sat_workday_end','')::time, time '12:30');
  v_sat_tol := coalesce(nullif(v_sched->>'sat_tolerance_end','')::time, time '13:00');

  return query
  with raw_marks as (
    select
      a.id::text as mark_id,
      coalesce(nullif(btrim(a.tecnico_id::text), ''), u_by_name.id::text) as tid,
      coalesce(nullif(btrim(a.tecnico_nombre), ''), u_by_name.payload->>'name', '(sin nombre)') as tname,
      coalesce(c.id::text, nullif(btrim(a.cliente_id::text), '')) as cid,
      coalesce(nullif(btrim(c.payload->>'name'), ''), nullif(btrim(a.cliente_nombre), '')) as cname,
      case
        when btrim(coalesce(a.hora::text, '')) ~
             '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?([Zz]|[+-][0-9]{2}(:?[0-9]{2})?)$'
          then btrim(a.hora::text)::timestamptz
        when btrim(coalesce(a.hora::text, '')) ~
             '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?$'
          then (btrim(a.hora::text)::timestamp without time zone) at time zone 'America/Bogota'
        else null::timestamptz
      end as mark_ts,
      case
        when btrim(coalesce(a.fecha::text, '')) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        then btrim(a.fecha::text)::date
        else null::date
      end as raw_fecha,
      upper(btrim(coalesce(a.tipo::text, ''))) as mark_type,
      a.lat::double precision as gps_lat,
      a.lng::double precision as gps_lng,
      a.dentro_rango as stored_in_range,
      c.id::text as current_client_id,
      case
        when coalesce(c.payload->>'lat', '') ~ '^-?[0-9]+([.][0-9]+)?$' then (c.payload->>'lat')::double precision
        when coalesce(c.payload->>'latitud', '') ~ '^-?[0-9]+([.][0-9]+)?$' then (c.payload->>'latitud')::double precision
        else null
      end as client_lat,
      case
        when coalesce(c.payload->>'lng', '') ~ '^-?[0-9]+([.][0-9]+)?$' then (c.payload->>'lng')::double precision
        when coalesce(c.payload->>'longitud', '') ~ '^-?[0-9]+([.][0-9]+)?$' then (c.payload->>'longitud')::double precision
        else null
      end as client_lng,
      case
        when coalesce(c.payload->>'geoRadius', '') ~ '^[0-9]+'
        then case when substring(c.payload->>'geoRadius' from '^[0-9]+')::int > 0
                  then substring(c.payload->>'geoRadius' from '^[0-9]+')::int else 150 end
        else 150
      end::numeric as client_radius_m
    from asistencia a
    left join lateral (
      select u0.id, u0.payload
      from hvac_users u0
      where nullif(btrim(a.tecnico_id::text), '') is null
        and lower(btrim(coalesce(u0.payload->>'name', ''))) = lower(btrim(coalesce(a.tecnico_nombre, '')))
      limit 1
    ) u_by_name on true
    left join lateral (
      select c0.id, c0.payload
      from hvac_clients c0
      where c0.id::text = a.cliente_id::text
         or regexp_replace(
              translate(replace(replace(lower(trim(coalesce(c0.payload->>'name', ''))), chr(160), ' '), chr(8203), ' '),
                        'áéíóúüñ', 'aeiouun'),
              '[[:space:]]+', ' ', 'g')
            = regexp_replace(
              translate(replace(replace(lower(trim(coalesce(a.cliente_nombre, ''))), chr(160), ' '), chr(8203), ' '),
                        'áéíóúüñ', 'aeiouun'),
              '[[:space:]]+', ' ', 'g')
      order by case when c0.id::text = a.cliente_id::text then 0 else 1 end
      limit 1
    ) c on true
    where upper(btrim(coalesce(a.tipo::text, ''))) in ('CHECK-IN', 'CHECK-OUT')
  ), normalized as (
    select
      rm.*,
      coalesce((rm.mark_ts at time zone 'America/Bogota')::date, rm.raw_fecha) as local_date,
      case
        when rm.gps_lat is not null and rm.gps_lng is not null
             and rm.client_lat is not null and rm.client_lng is not null
        then round((6371000.0 * 2.0 * asin(sqrt(least(1.0, greatest(0.0,
             power(sin(radians((rm.client_lat - rm.gps_lat) / 2.0)), 2)
             + cos(radians(rm.gps_lat)) * cos(radians(rm.client_lat))
             * power(sin(radians((rm.client_lng - rm.gps_lng) / 2.0)), 2)
           )))))::numeric, 0)
        else null
      end as distance_m
    from raw_marks rm
    where rm.mark_ts is not null
      and coalesce(rm.tid, '') <> ''
      and (p_tech_id is null or rm.tid = p_tech_id)
  ), evaluated as (
    select
      n.*,
      case
        when n.gps_lat is null or n.gps_lng is null then n.stored_in_range
        when n.current_client_id is null then n.stored_in_range
        when n.client_lat is null or n.client_lng is null then null::boolean
        else n.distance_m <= n.client_radius_m
      end as in_range
    from normalized n
    where n.local_date between p_from and p_to
  ), tagged_runs as (
    select
      e.*,
      case when lag(e.mark_type) over (partition by e.tid, e.local_date order by e.mark_ts, e.mark_id) = e.mark_type
           then 0 else 1 end as is_new_run
    from evaluated e
  ), grouped_runs as (
    select
      tr.*,
      sum(tr.is_new_run) over (partition by tr.tid, tr.local_date order by tr.mark_ts, tr.mark_id) as run_grp
    from tagged_runs tr
  ), clean_events as (
    select distinct on (gr.tid, gr.local_date, gr.run_grp)
      gr.mark_id,
      gr.tid,
      gr.tname,
      gr.cid,
      gr.cname,
      gr.local_date as fecha,
      gr.mark_ts as hora,
      gr.mark_type as tipo,
      gr.in_range
    from grouped_runs gr
    order by gr.tid, gr.local_date, gr.run_grp,
      case when gr.in_range is not false then 0 else 1 end,
      case when gr.mark_type = 'CHECK-IN' then gr.mark_ts end asc nulls last,
      case when gr.mark_type = 'CHECK-OUT' then gr.mark_ts end desc nulls last,
      gr.mark_id
  ), paired as (
    select
      ce.*,
      lead(ce.mark_id) over w as n_id,
      lead(ce.tipo) over w as n_tipo,
      lead(ce.hora) over w as n_hora,
      lead(ce.in_range) over w as n_in_range,
      lead(ce.cid) over w as n_cid,
      lead(ce.cname) over w as n_cname
    from clean_events ce
    window w as (partition by ce.tid, ce.fecha order by ce.hora, ce.mark_id)
  ), intervals as (
    select
      p.tid,
      p.tname,
      p.fecha,
      p.mark_id as id_in,
      p.n_id as id_out,
      coalesce(nullif(p.n_cid, ''), nullif(p.cid, '')) as pair_cid,
      case
        when nullif(p.cname, '') is not null and nullif(p.n_cname, '') is not null
             and lower(p.cname) <> lower(p.n_cname)
          then p.cname || ' → ' || p.n_cname
        else coalesce(nullif(p.n_cname, ''), nullif(p.cname, ''))
      end as pair_cname,
      (p.hora at time zone 'America/Bogota') as li,
      (p.n_hora at time zone 'America/Bogota') as lo,
      (p.in_range is false or p.n_in_range is false) as pair_oor
    from paired p
    where p.tipo = 'CHECK-IN'
      and p.n_tipo = 'CHECK-OUT'
      and p.n_hora > p.hora
  ), bounds as (
    select
      iv.*,
      max(iv.lo) over (partition by iv.tid, iv.fecha) as last_lo,
      iv.fecha::timestamp + case when extract(dow from iv.fecha) = 6 then v_sat_end else v_end end as ws,
      iv.fecha::timestamp + case when extract(dow from iv.fecha) = 6 then v_sat_tol else v_tol end as wt,
      iv.fecha::timestamp + case when iv.fecha < v_reform then v_night_old else v_night end as nb,
      case
        when exists (select 1 from holidays h where h.holiday_date = iv.fecha) then 'festiva'
        when extract(dow from iv.fecha) = 0 then 'dominical'
      end as sp
    from intervals iv
  ), segments as (
    select b.tid, b.tname, b.fecha, b.id_in, b.id_out, b.pair_cid, b.pair_cname, b.sp as typ, b.li as s_l, b.lo as e_l, b.pair_oor
      from bounds b where b.sp is not null
    union all
    select b.tid, b.tname, b.fecha, b.id_in, b.id_out, b.pair_cid, b.pair_cname, 'diurna'::text, greatest(b.li, b.ws), least(b.lo, b.nb), b.pair_oor
      from bounds b where b.sp is null and b.last_lo > b.wt and least(b.lo, b.nb) > greatest(b.li, b.ws)
    union all
    select b.tid, b.tname, b.fecha, b.id_in, b.id_out, b.pair_cid, b.pair_cname, 'nocturna'::text, greatest(b.li, b.ws, b.nb), b.lo, b.pair_oor
      from bounds b where b.sp is null and b.last_lo > b.wt and b.lo > greatest(b.li, b.ws, b.nb)
  )
  select
    seg.tid as employee_id,
    max(seg.tname) as employee_name,
    max(coalesce(u.payload->>'cargo', u.payload->>'position', u.payload->>'role')) as employee_role,
    seg.fecha as work_date,
    seg.typ as overtime_type,
    round((sum(extract(epoch from (seg.e_l - seg.s_l))) / 3600.0)::numeric, 2) as hours,
    min(seg.s_l) as start_local,
    max(seg.e_l) as end_local,
    min(seg.id_in) as mark_in,
    max(seg.id_out) as mark_out,
    max(seg.pair_cid) as client_id,
    string_agg(distinct nullif(seg.pair_cname, ''), ' / ') as client_name,
    bool_or(seg.pair_oor) as has_out_of_range
  from segments seg
  left join hvac_users u on u.id::text = seg.tid
  group by seg.tid, seg.fecha, seg.typ
  having round((sum(extract(epoch from (seg.e_l - seg.s_l))) / 3600.0)::numeric, 2) >= 0.01
  order by seg.fecha, seg.tid, seg.typ;
end $$;

revoke all on function ops_ot_candidates(date, date, text) from public, anon, authenticated;

-- 4) Actualizar ops_ot_preview, ops_ot_detect, ops_ot_recalc_day, ops_ot_list y ops_ot_add_manual con cliente
create or replace function ops_ot_preview(
  p_admin_id text,
  p_hash text,
  p_from date,
  p_to date,
  p_include_out_of_range boolean default false
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r record; mx record; ex record;
  v_has_ex boolean;
  v_key text; v_status text; v_amt numeric;
  n_total int := 0; n_new int := 0; n_upd int := 0; n_dup int := 0; n_norate int := 0; n_oor int := 0;
  v_items jsonb := '[]'::jsonb;
begin
  perform ops_assert_admin(p_admin_id, p_hash);
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Rango de fechas no válido'; end if;
  if p_to - p_from > 92 then raise exception 'Máximo 92 días por detección'; end if;

  for r in select * from ops_ot_candidates(p_from, p_to, null) loop
    n_total := n_total + 1;
    v_key := 'ot:' || r.employee_id || ':' || r.work_date || ':' || r.overtime_type;

    ex := null;
    select id, status, cut_id, hours, rate_value, amount, client_name into ex
      from hvac_overtime where dedupe_key = v_key;
    v_has_ex := found;

    if v_has_ex then
      if ex.status <> 'Pendiente' or ex.cut_id is not null then
        n_dup := n_dup + 1;
        continue;
      end if;
      mx := null;
      select rt.rate_value, rt.rate_ref into mx
        from ops_resolve_ot_rate(r.employee_id, r.employee_role, r.overtime_type, r.work_date) rt;
      if mx.rate_value is not null and ex.hours = r.hours and ex.rate_value = mx.rate_value
         and coalesce(ex.client_name, '') = coalesce(r.client_name, '') then
        n_dup := n_dup + 1;
        continue;
      end if;
    end if;

    if r.has_out_of_range and not v_has_ex then
      n_oor := n_oor + 1;
      if not coalesce(p_include_out_of_range, false) then
        if jsonb_array_length(v_items) < 300 then
          v_items := v_items || jsonb_build_array(jsonb_build_object(
            'employee_id', r.employee_id,
            'employee_name', r.employee_name,
            'client_name', r.client_name,
            'date', r.work_date,
            'type', r.overtime_type,
            'start_time', to_char(r.start_local, 'HH24:MI'),
            'end_time', to_char(r.end_local, 'HH24:MI'),
            'hours', r.hours,
            'amount', null,
            'status', 'fuera_rango'
          ));
        end if;
        continue;
      end if;
    end if;

    mx := null;
    select rt.rate_value, rt.rate_ref into mx
      from ops_resolve_ot_rate(r.employee_id, r.employee_role, r.overtime_type, r.work_date) rt;

    if mx.rate_value is null then
      n_norate := n_norate + 1;
      v_status := 'sin_tarifa';
      v_amt := null;
    else
      v_amt := round(r.hours * mx.rate_value);
      if v_has_ex then
        n_upd := n_upd + 1;
        v_status := 'actualizar';
      else
        n_new := n_new + 1;
        v_status := case when r.has_out_of_range then 'nuevo_fuera_rango' else 'nuevo' end;
      end if;
    end if;

    if jsonb_array_length(v_items) < 300 then
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'employee_id', r.employee_id,
        'employee_name', r.employee_name,
        'client_name', r.client_name,
        'date', r.work_date,
        'type', r.overtime_type,
        'start_time', to_char(r.start_local, 'HH24:MI'),
        'end_time', to_char(r.end_local, 'HH24:MI'),
        'hours', r.hours,
        'amount', v_amt,
        'status', v_status
      ));
    end if;
  end loop;

  return jsonb_build_object(
    'range', jsonb_build_object('from', p_from, 'to', p_to),
    'found', n_total,
    'new', n_new,
    'updated', n_upd,
    'existing', n_dup,
    'out_of_range', n_oor,
    'no_rate', n_norate,
    'items', v_items
  );
end $$;

create or replace function ops_ot_detect(
  p_admin_id text,
  p_hash text,
  p_from date,
  p_to date,
  p_include_out_of_range boolean default false
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r record; mx record; ex record;
  v_has_ex boolean;
  v_key text; v_amt numeric; v_n int;
  n_new int := 0; n_upd int := 0; n_dup int := 0; n_norate int := 0; n_days int := 0; n_oor int := 0;
  roles_missing text[] := '{}';
begin
  perform ops_assert_admin(p_admin_id, p_hash);
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Rango de fechas no válido'; end if;
  if p_to - p_from > 92 then raise exception 'Máximo 92 días por detección'; end if;

  perform pg_advisory_xact_lock(hashtext('ops_ot_detect_lock'));

  for r in select * from ops_ot_candidates(p_from, p_to, null) loop
    n_days := n_days + 1;
    v_key := 'ot:' || r.employee_id || ':' || r.work_date || ':' || r.overtime_type;

    ex := null;
    select id, status, cut_id, client_name into ex from hvac_overtime where dedupe_key = v_key;
    v_has_ex := found;

    if r.has_out_of_range and not v_has_ex then
      n_oor := n_oor + 1;
      if not coalesce(p_include_out_of_range, false) then
        continue;
      end if;
    end if;

    mx := null;
    select rt.rate_value, rt.rate_ref into mx
      from ops_resolve_ot_rate(r.employee_id, r.employee_role, r.overtime_type, r.work_date) rt;

    if mx.rate_value is null then
      n_norate := n_norate + 1;
      if not (coalesce(r.employee_name, r.employee_role, '(sin tarifa)') = any(roles_missing)) then
        roles_missing := roles_missing || coalesce(r.employee_name, r.employee_role, '(sin tarifa)');
      end if;
      continue;
    end if;
    v_amt := round(r.hours * mx.rate_value);

    if v_has_ex then
      if ex.status = 'Pendiente' and ex.cut_id is null then
        if r.has_out_of_range and not coalesce(p_include_out_of_range, false) then
          n_dup := n_dup + 1;
          continue;
        end if;
        update hvac_overtime
           set hours = r.hours, detected_hours = r.hours, rate_value = mx.rate_value, amount = v_amt, rate_ref = mx.rate_ref,
               start_at = r.start_local at time zone 'America/Bogota', end_at = r.end_local at time zone 'America/Bogota',
               mark_in = r.mark_in, mark_out = r.mark_out, employee_role = r.employee_role,
               client_id = coalesce(r.client_id, client_id), client_name = coalesce(r.client_name, client_name),
               updated_at = now()
         where id = ex.id
           and (hours is distinct from r.hours
                or detected_hours is distinct from r.hours
                or rate_value is distinct from mx.rate_value
                or amount is distinct from v_amt
                or rate_ref is distinct from mx.rate_ref
                or client_name is distinct from coalesce(r.client_name, client_name)
                or start_at is distinct from (r.start_local at time zone 'America/Bogota')
                or end_at   is distinct from (r.end_local at time zone 'America/Bogota'));
        get diagnostics v_n = row_count;
        if v_n > 0 then n_upd := n_upd + 1; else n_dup := n_dup + 1; end if;
      else
        -- Si ya estaba aprobado pero no tenía cliente guardado, completar solo el cliente sin alterar montos ni corte
        if coalesce(btrim(ex.client_name), '') = '' and coalesce(btrim(r.client_name), '') <> '' and ex.cut_id is null then
          update hvac_overtime set client_id = r.client_id, client_name = r.client_name where id = ex.id;
        end if;
        n_dup := n_dup + 1;
      end if;
      continue;
    end if;

    insert into hvac_overtime(employee_id, employee_name, employee_role, work_date, overtime_type, start_at, end_at,
                              hours, detected_hours, rate_value, amount, rate_ref, status, dedupe_key, mark_in, mark_out,
                              client_id, client_name, created_by)
    values (r.employee_id, coalesce(r.employee_name,'(sin nombre)'), r.employee_role, r.work_date, r.overtime_type,
            r.start_local at time zone 'America/Bogota', r.end_local at time zone 'America/Bogota',
            r.hours, r.hours, mx.rate_value, v_amt, mx.rate_ref, 'Pendiente', v_key, r.mark_in, r.mark_out,
            r.client_id, r.client_name, p_admin_id)
    on conflict (dedupe_key) where dedupe_key is not null do nothing;
    get diagnostics v_n = row_count;
    if v_n > 0 then n_new := n_new + 1; else n_dup := n_dup + 1; end if;
  end loop;

  perform ops_audit_log(p_admin_id, 'ot_detect', jsonb_build_object(
    'from', p_from, 'to', p_to, 'created', n_new, 'updated', n_upd,
    'no_rate', n_norate, 'out_of_range', n_oor, 'included_out_of_range', coalesce(p_include_out_of_range, false)
  ));
  return jsonb_build_object('found', n_days, 'created', n_new, 'updated', n_upd, 'duplicates', n_dup,
                            'out_of_range', n_oor, 'no_rate', n_norate, 'no_rate_roles', to_jsonb(roles_missing));
end $$;

create or replace function ops_ot_recalc_day(
  p_admin_id text, p_hash text, p_tech_id text, p_date date
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r record; mx record; ex record;
  v_has_ex boolean;
  v_key text; v_amt numeric; v_n int;
  n_del int := 0; n_upd int := 0; n_new int := 0;
  valid_keys text[] := '{}';
begin
  perform ops_assert_admin(p_admin_id, p_hash);
  if p_tech_id is null or p_date is null then raise exception 'Técnico y fecha son obligatorios'; end if;

  for r in select * from ops_ot_candidates(p_date, p_date, p_tech_id) where not has_out_of_range loop
    v_key := 'ot:' || p_tech_id || ':' || p_date || ':' || r.overtime_type;
    valid_keys := valid_keys || v_key;

    ex := null;
    select id, status, cut_id into ex from hvac_overtime where dedupe_key = v_key;
    v_has_ex := found;

    mx := null;
    select rt.rate_value, rt.rate_ref into mx
      from ops_resolve_ot_rate(p_tech_id, r.employee_role, r.overtime_type, p_date) rt;
    if mx.rate_value is null then continue; end if;
    v_amt := round(r.hours * mx.rate_value);

    if v_has_ex then
      if ex.status = 'Pendiente' and ex.cut_id is null then
        update hvac_overtime
           set hours = r.hours, detected_hours = r.hours, rate_value = mx.rate_value, amount = v_amt, rate_ref = mx.rate_ref,
               start_at = r.start_local at time zone 'America/Bogota',
               end_at   = r.end_local at time zone 'America/Bogota',
               mark_in  = r.mark_in, mark_out = r.mark_out, employee_role = r.employee_role,
               client_id = coalesce(r.client_id, client_id), client_name = coalesce(r.client_name, client_name),
               updated_at = now()
         where id = ex.id
           and (hours is distinct from r.hours
                or detected_hours is distinct from r.hours
                or rate_value is distinct from mx.rate_value
                or amount is distinct from v_amt
                or rate_ref is distinct from mx.rate_ref
                or client_name is distinct from coalesce(r.client_name, client_name)
                or start_at is distinct from (r.start_local at time zone 'America/Bogota')
                or end_at is distinct from (r.end_local at time zone 'America/Bogota'));
        get diagnostics v_n = row_count;
        if v_n > 0 then n_upd := n_upd + 1; end if;
      end if;
    else
      insert into hvac_overtime(employee_id, employee_name, employee_role, work_date, overtime_type,
                                start_at, end_at, hours, detected_hours, rate_value, amount, rate_ref,
                                status, dedupe_key, mark_in, mark_out, client_id, client_name, created_by)
      values (p_tech_id, coalesce(r.employee_name,'(sin nombre)'), r.employee_role, p_date, r.overtime_type,
              r.start_local at time zone 'America/Bogota', r.end_local at time zone 'America/Bogota',
              r.hours, r.hours, mx.rate_value, v_amt, mx.rate_ref,
              'Pendiente', v_key, r.mark_in, r.mark_out, r.client_id, r.client_name, p_admin_id)
      on conflict (dedupe_key) where dedupe_key is not null do nothing;
      get diagnostics v_n = row_count;
      if v_n > 0 then n_new := n_new + 1; end if;
    end if;
  end loop;

  delete from hvac_overtime
   where employee_id = p_tech_id and work_date = p_date
     and status = 'Pendiente' and cut_id is null
     and dedupe_key is not null
     and not (dedupe_key = any(valid_keys));
  get diagnostics n_del = row_count;

  perform ops_audit_log(p_admin_id, 'ot_recalc_day',
    jsonb_build_object('tech', p_tech_id, 'date', p_date,
                       'updated', n_upd, 'created', n_new, 'deleted', n_del));
  return jsonb_build_object('updated', n_upd, 'created', n_new, 'deleted', n_del);
end $$;

-- ops_ot_list: resuelve client_name incluso si algún registro histórico aún no lo tenía persistido
create or replace function ops_ot_list(
  p_admin_id text, p_hash text, p_from date, p_to date, p_status text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_meal_cfg numeric := 0;
begin
  perform ops_assert_admin(p_admin_id, p_hash);
  select coalesce((value->>'amount')::numeric, 0) into v_meal_cfg
    from ops_settings where key = 'meal_night_amount';

  return coalesce((
    select jsonb_agg(
      (to_jsonb(t) || jsonb_build_object(
        'configured_meal_amount', coalesce(v_meal_cfg, 0),
        'client_name', coalesce(nullif(btrim(t.client_name), ''), t.resolved_client)
      )) - 'resolved_client'
      order by t.work_date desc, t.employee_name, t.overtime_type
    )
    from (
      select o.*,
             case
               when nullif(btrim(ai.cliente_nombre), '') is not null
                and nullif(btrim(ao.cliente_nombre), '') is not null
                and lower(btrim(ai.cliente_nombre)) <> lower(btrim(ao.cliente_nombre))
                 then btrim(ai.cliente_nombre) || ' → ' || btrim(ao.cliente_nombre)
               else coalesce(nullif(btrim(ao.cliente_nombre), ''), nullif(btrim(ai.cliente_nombre), ''))
             end as resolved_client
        from hvac_overtime o
        left join asistencia ai on ai.id::text = o.mark_in
        left join asistencia ao on ao.id::text = o.mark_out
       where o.work_date between coalesce(p_from, date '2000-01-01')
                             and coalesce(p_to,   date '2999-12-31')
         and (p_status is null or p_status = '' or o.status = p_status)
       order by o.work_date desc, o.employee_name, o.overtime_type
       limit 1000
    ) t
  ), '[]'::jsonb);
end $$;

-- ops_ot_add_manual: acepta cliente (p_client_id, p_client_name)
drop function if exists ops_ot_add_manual(text, text, text, text, text, date, text, integer, boolean);
drop function if exists ops_ot_add_manual(text, text, text, text, text, date, text, integer, boolean, text, text);

create or replace function ops_ot_add_manual(
  p_admin_id      text,
  p_hash          text,
  p_employee_id   text,
  p_employee_name text,
  p_employee_role text,
  p_work_date     date,
  p_overtime_type text,
  p_hours         integer,
  p_include_meal  boolean default false,
  p_client_id     text default null,
  p_client_name   text default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  mx record;
  v_rate numeric;
  v_amt numeric;
  v_meal_cfg numeric := 0;
  v_meal_amt numeric := 0;
begin
  perform ops_assert_admin(p_admin_id, p_hash);
  if coalesce(trim(p_employee_id),'') = '' or coalesce(trim(p_employee_name),'') = '' then
    raise exception 'Selecciona un empleado activo';
  end if;
  if p_work_date is null then raise exception 'Indica la fecha de la hora extra'; end if;
  if p_work_date > current_date + 1 then raise exception 'La fecha no puede ser futura'; end if;
  if p_overtime_type not in ('diurna','nocturna','dominical','festiva') then
    raise exception 'Selecciona un tipo de hora extra válido';
  end if;
  if p_hours is null or p_hours < 1 or p_hours > 24 then
    raise exception 'La cantidad de horas debe ser un número entero entre 1 y 24';
  end if;

  select rt.rate_value, rt.rate_ref into mx
    from ops_resolve_ot_rate(trim(p_employee_id), p_employee_role, p_overtime_type, p_work_date) rt;

  if mx.rate_value is null or mx.rate_value <= 0 then
    raise exception 'Este empleado no tiene tarifa de hora extra configurada. Configúrala en Configuración → Horas extra.';
  end if;

  v_rate := mx.rate_value;
  v_amt  := round(p_hours * v_rate);

  if p_include_meal is true then
    select coalesce((value->>'amount')::numeric, 0) into v_meal_cfg
      from ops_settings where key = 'meal_night_amount';
    v_meal_amt := coalesce(v_meal_cfg, 0);
  end if;

  insert into hvac_overtime(
    employee_id, employee_name, employee_role, work_date, overtime_type,
    hours, detected_hours, rate_value, amount, meal_amount, rate_ref,
    client_id, client_name, status, created_by
  ) values (
    trim(p_employee_id), trim(p_employee_name), nullif(trim(coalesce(p_employee_role,'')),''),
    p_work_date, p_overtime_type,
    p_hours, p_hours, v_rate, v_amt, v_meal_amt, mx.rate_ref,
    nullif(trim(coalesce(p_client_id,'')),''), nullif(trim(coalesce(p_client_name,'')),''),
    'Pendiente', p_admin_id
  ) returning id into v_id;

  perform ops_audit_log(p_admin_id, 'ot_add_manual',
    jsonb_build_object('id', v_id, 'employee', p_employee_name, 'client', p_client_name,
                       'date', p_work_date, 'type', p_overtime_type, 'hours', p_hours, 'amount', v_amt));
  return v_id;
end $$;

-- =====================================================================
-- 5) CORTES DE HORAS EXTRAS CON CONSECUTIVOS LH-0001, PAGO Y DETALLE
--    (Mismas reglas que Transportes + corrección del bug SQL de agregación)
-- =====================================================================

create or replace function ops_ot_cut_detail(
  p_admin_id text,
  p_hash     text,
  p_cut_id   uuid
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_cut   operational_cuts%rowtype;
  v_lh    jsonb;
  v_rows  jsonb;
  v_by    jsonb;
  v_legs  jsonb;
  v_grand numeric;
begin
  perform ops_assert_admin(p_admin_id, p_hash);

  select * into v_cut from operational_cuts where id = p_cut_id and kind = 'overtime';
  if not found then
    raise exception 'Corte no encontrado o no es de tipo horas extras';
  end if;

  select coalesce(value, '{}'::jsonb) into v_lh from ops_settings where key = 'letterhead';
  if v_lh is null then v_lh := '{}'::jsonb; end if;

  -- Asigna consecutivos LH-0001... a cada técnico del corte si aún no los tiene
  perform ops_ot_cut_assign(p_cut_id);

  select coalesce(jsonb_agg(jsonb_build_object(
           'employee_id', l.employee_id,
           'consecutive', l.consecutive
         ) order by l.consecutive), '[]'::jsonb) into v_legs
    from hvac_overtime_legalizations l where l.cut_id = p_cut_id;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id',             o.id,
      'employee_id',    o.employee_id,
      'employee_name',  o.employee_name,
      'employee_role',  o.employee_role,
      'client_id',      o.client_id,
      'client_name',    coalesce(nullif(btrim(o.client_name), ''),
                          case
                            when nullif(btrim(ai.cliente_nombre), '') is not null
                             and nullif(btrim(ao.cliente_nombre), '') is not null
                             and lower(btrim(ai.cliente_nombre)) <> lower(btrim(ao.cliente_nombre))
                              then btrim(ai.cliente_nombre) || ' → ' || btrim(ao.cliente_nombre)
                            else coalesce(nullif(btrim(ao.cliente_nombre), ''), nullif(btrim(ai.cliente_nombre), ''))
                          end),
      'work_date',      o.work_date,
      'overtime_type',  o.overtime_type,
      'start_at',       o.start_at,
      'end_at',         o.end_at,
      'hours',          o.hours,
      'detected_hours', o.detected_hours,
      'rate_value',     o.rate_value,
      'amount',         o.amount,
      'meal_amount',    o.meal_amount,
      'row_total',      o.amount + o.meal_amount,
      'status',         o.status,
      'dedupe_key',     o.dedupe_key
    ) order by o.employee_name, o.work_date, o.start_at, o.overtime_type
  ), '[]'::jsonb)
  into v_rows
  from hvac_overtime o
  left join asistencia ai on ai.id::text = o.mark_in
  left join asistencia ao on ao.id::text = o.mark_out
  where o.cut_id = p_cut_id;

  -- Subconsulta pre-agrupada (evita el error "aggregate function calls cannot be nested")
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'employee_id',   g.employee_id,
      'employee_name', g.employee_name,
      'n',             g.n,
      'hours',         g.hours,
      'ot_total',      g.ot_total,
      'meal_total',    g.meal_total,
      'grand_total',   g.grand_total
    ) order by g.employee_name
  ), '[]'::jsonb)
  into v_by
  from (
    select employee_id,
           max(employee_name) as employee_name,
           count(*) as n,
           coalesce(sum(hours), 0) as hours,
           coalesce(sum(amount), 0) as ot_total,
           coalesce(sum(meal_amount), 0) as meal_total,
           coalesce(sum(amount + meal_amount), 0) as grand_total
      from hvac_overtime
     where cut_id = p_cut_id
     group by employee_id
  ) g;

  select coalesce(sum(amount + meal_amount), 0) into v_grand
    from hvac_overtime where cut_id = p_cut_id;

  return jsonb_build_object(
    'cut', jsonb_build_object(
      'id',           v_cut.id,
      'period_start', v_cut.period_start,
      'period_end',   v_cut.period_end,
      'status',       v_cut.status,
      'note',         v_cut.note,
      'closed_by',    v_cut.closed_by,
      'closed_at',    v_cut.closed_at,
      'paid_at',      v_cut.paid_at,
      'paid_by',      v_cut.paid_by,
      'paid_note',    v_cut.paid_note
    ),
    'letterhead',    v_lh,
    'legalizations', v_legs,
    'rows',          v_rows,
    'by_tech',       v_by,
    'grand_total',   v_grand
  );
end $$;

create or replace function ops_ot_cut_pay(p_admin_id text, p_hash text, p_id uuid, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c operational_cuts%rowtype;
begin
  perform ops_assert_admin(p_admin_id, p_hash);
  perform pg_advisory_xact_lock(hashtext('ops_cut_overtime'));
  select * into c from operational_cuts where id = p_id and kind = 'overtime' for update;
  if not found then raise exception 'El corte no existe o fue revertido'; end if;
  if c.status = 'pagado' then raise exception 'Este corte ya está marcado como pagado'; end if;
  perform ops_ot_cut_assign(p_id);
  update operational_cuts
     set status = 'pagado', paid_at = now(), paid_by = p_admin_id,
         paid_note = nullif(trim(coalesce(p_note, '')), '')
   where id = p_id;
  perform ops_audit_log(p_admin_id, 'ot_cut_pay', jsonb_build_object('id', p_id, 'from', c.period_start, 'to', c.period_end));
  return jsonb_build_object('id', p_id, 'status', 'pagado');
end $$;

create or replace function ops_ot_cut_list(p_admin_id text, p_hash text)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  perform ops_assert_admin(p_admin_id, p_hash);
  return jsonb_build_object(
    'cut_days', coalesce((select value from ops_settings where key = 'cut_days'),
                '{"start_day":26,"end_day":25}'::jsonb),
    'cuts', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id',           c.id,
          'period_start', c.period_start,
          'period_end',   c.period_end,
          'status',       c.status,
          'note',         c.note,
          'closed_by',    c.closed_by,
          'closed_at',    c.closed_at,
          'paid_at',      c.paid_at,
          'paid_by',      c.paid_by,
          'n',            coalesce(x.n,0),
          'techs',        coalesce(x.techs,0),
          'hours',        coalesce(x.h,0),
          'total',        coalesce(x.t,0),
          'meal_total',   coalesce(x.m,0),
          'grand_total',  coalesce(x.t,0) + coalesce(x.m,0),
          'cons_from',    l.cf,
          'cons_to',      l.ct
        ) order by c.period_start desc, c.closed_at desc)
      from (select * from operational_cuts where kind = 'overtime'
            order by period_start desc limit 60) c
      left join lateral (
        select count(*) n, count(distinct employee_id) techs, sum(hours) h, sum(amount) t, sum(meal_amount) m
          from hvac_overtime o where o.cut_id = c.id
      ) x on true
      left join lateral (
        select min(consecutive) cf, max(consecutive) ct
          from hvac_overtime_legalizations z where z.cut_id = c.id
      ) l on true
    ), '[]'::jsonb));
end $$;

grant execute on function ops_ot_preview(text, text, date, date, boolean),
  ops_ot_detect(text, text, date, date, boolean),
  ops_ot_recalc_day(text, text, text, date),
  ops_ot_list(text, text, date, date, text),
  ops_ot_add_manual(text, text, text, text, text, date, text, integer, boolean, text, text),
  ops_ot_cut_detail(text, text, uuid),
  ops_ot_cut_pay(text, text, uuid, text),
  ops_ot_cut_list(text, text) to anon, authenticated;


-- =====================================================================
-- 6) TRANSPORTES: incluir from_client_id y to_client_id en ops_tr_cut_detail
--    para cruce directo de Centro de Costo por ID de cliente en el PDF
-- =====================================================================
create or replace function ops_tr_cut_detail(p_admin_id text, p_hash text, p_cut_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_cut  operational_cuts%rowtype;
  v_hd   jsonb;
  v_rows jsonb;
  v_tech jsonb;
  v_legs jsonb;
  v_tot  numeric;
begin
  perform ops_assert_admin(p_admin_id, p_hash);

  select * into v_cut from operational_cuts where id = p_cut_id and kind = 'transport';
  if not found then
    raise exception 'Corte no encontrado o no es de tipo transporte';
  end if;

  select coalesce(value, '{}'::jsonb) into v_hd from ops_settings where key = 'letterhead';
  if v_hd is null then v_hd := '{}'::jsonb; end if;

  perform ops_tr_cut_assign(p_cut_id);

  select coalesce(jsonb_agg(jsonb_build_object(
           'employee_id', l.employee_id,
           'consecutive', l.consecutive
         ) order by l.consecutive), '[]'::jsonb) into v_legs
    from hvac_transport_legalizations l where l.cut_id = p_cut_id;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id',               t.id,
      'work_date',        t.work_date,
      'employee_id',      t.employee_id,
      'employee_name',    t.employee_name,
      'employee_role',    t.employee_role,
      'from_client_id',   t.from_client_id,
      'from_client_name', t.from_client_name,
      'to_client_id',     t.to_client_id,
      'to_client_name',   t.to_client_name,
      'amount',           t.amount,
      'status',           t.status,
      'source',           t.source,
      'reason',           t.reason
    ) order by t.employee_name, t.work_date, t.transfer_time
  ), '[]'::jsonb) into v_rows
  from hvac_transfers t where t.cut_id = p_cut_id;

  select coalesce(jsonb_agg(
    jsonb_build_object('employee_name', g.employee_name, 'n', g.n, 'total', g.total)
    order by g.employee_name
  ), '[]'::jsonb) into v_tech
  from (
    select employee_name, count(*) as n, coalesce(sum(amount), 0) as total
      from hvac_transfers where cut_id = p_cut_id group by employee_name
  ) g;

  select coalesce(sum(amount), 0) into v_tot from hvac_transfers where cut_id = p_cut_id;

  return jsonb_build_object(
    'cut', jsonb_build_object(
             'id', v_cut.id, 'period_start', v_cut.period_start, 'period_end', v_cut.period_end,
             'status', v_cut.status, 'note', v_cut.note,
             'closed_at', v_cut.closed_at, 'closed_by', v_cut.closed_by,
             'paid_at', v_cut.paid_at, 'paid_by', v_cut.paid_by, 'paid_note', v_cut.paid_note),
    'letterhead',    v_hd,
    'legalizations', v_legs,
    'rows',          v_rows,
    'by_tech',       v_tech,
    'grand_total',   v_tot
  );
end $$;

grant execute on function ops_tr_cut_detail(text, text, uuid) to anon, authenticated;

notify pgrst, 'reload schema';
