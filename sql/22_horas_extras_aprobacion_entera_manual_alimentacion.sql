-- =====================================================================
-- MIGRACIÓN 22 (COMPLETA) · HORAS EXTRAS:
--   1. Horario Lunes–Viernes (08:00 a 16:30, tolerancia 17:00) y
--      Sábados (08:00 a 12:30, tolerancia 13:00).
--   2. Detección inteligente desde asistencia:
--      - Toma la fecha real en hora Colombia (hora AT TIME ZONE 'America/Bogota')
--        para no perder marcaciones vespertinas/nocturnas donde UTC pasó de día.
--      - Recalcula el rango GPS contra las coordenadas y radio actuales de la sede
--        (igual que Asistencia y Transportes).
--      - Consolida marcaciones repetidas (ej. doble CHECK-IN o doble CHECK-OUT)
--        para que nunca se rompa la pareja Entrada -> Salida.
--      - Opción de previsualización e inclusión de marcaciones "fuera de rango" GPS
--        (p_include_out_of_range), idéntico al módulo de Transportes.
--   3. Ventana de aprobación con horas enteras para Nómina + check de alimentación
--      + conservación de detected_hours + registro manual + eliminación.
--
-- Ejecutar completo una sola vez en Supabase SQL Editor.
-- =====================================================================

-- 1) Columna detected_hours para conservar la referencia exacta calculada
alter table hvac_overtime
  add column if not exists detected_hours numeric(6,2);

update hvac_overtime
   set detected_hours = hours
 where detected_hours is null;

-- 1b) Garantizar índice único de deduplicación y función de resolución salarial por técnico
create unique index if not exists hvac_overtime_dedupe on hvac_overtime(dedupe_key) where dedupe_key is not null;

create or replace function ops_resolve_ot_rate(
  p_employee_id text,
  p_role        text,
  p_type        text,
  p_date        date
)
returns table(rate_value numeric, rate_ref uuid, source text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_emp  record;
  v_mx   record;
  v_mult numeric;
  v_val  numeric;
  v_ref  uuid := null;
  v_id_txt text;
begin
  if to_regclass('public.employee_overtime_rates') is not null
     and coalesce(trim(p_employee_id), '') <> '' then
    select e.* into v_emp
      from employee_overtime_rates e
     where e.employee_id::text = trim(p_employee_id)
       and e.effective_date <= p_date
     order by e.effective_date desc
     limit 1;

    if not found then
      select e.* into v_emp
        from employee_overtime_rates e
       where e.employee_id::text = trim(p_employee_id)
       order by e.effective_date asc
       limit 1;
    end if;

    if found then
      if coalesce(v_emp.is_manual, false) then
        v_val := case p_type
          when 'diurna'    then v_emp.diurna
          when 'nocturna'  then v_emp.nocturna
          when 'dominical' then v_emp.dominical
          when 'festiva'   then v_emp.festiva
          else null
        end;
      else
        v_mult := case p_type
          when 'diurna'    then 1.25
          when 'nocturna'  then 1.75
          when 'dominical' then case when p_date >= date '2027-07-01' then 2.00 else 1.90 end
          when 'festiva'   then case when p_date >= date '2027-07-01' then 2.00 else 1.90 end
          else null
        end;
        if coalesce(v_emp.monthly_salary, 0) > 0 and v_mult is not null then
          v_val := round((v_emp.monthly_salary / 210.0) * v_mult);
        else
          v_val := case p_type
            when 'diurna'    then v_emp.diurna
            when 'nocturna'  then v_emp.nocturna
            when 'dominical' then v_emp.dominical
            when 'festiva'   then v_emp.festiva
            else null
          end;
        end if;
      end if;

      if v_val is not null and v_val > 0 then
        v_id_txt := to_jsonb(v_emp)->>'id';
        if v_id_txt ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          v_ref := v_id_txt::uuid;
        end if;
        return query select v_val::numeric, v_ref, 'employee'::text;
        return;
      end if;
    end if;
  end if;

  select o.rate_value, o.id into v_mx
    from overtime_matrix o
   where lower(trim(o.role_name)) = lower(trim(coalesce(p_role, '')))
     and o.overtime_type = p_type
     and o.effective_date <= p_date
   order by o.effective_date desc
   limit 1;

  if v_mx.rate_value is not null then
    return query select v_mx.rate_value::numeric, v_mx.id::uuid, 'role'::text;
  end if;
end $$;

-- 2) Configuración de horarios L-V (16:30 / 17:00) y Sábados (12:30 / 13:00)
update ops_settings
   set value = jsonb_build_object(
                 'workday_end',       coalesce(value->>'workday_end', '16:30'),
                 'tolerance_end',     coalesce(value->>'tolerance_end', '17:00'),
                 'sat_workday_end',   coalesce(value->>'sat_workday_end', '12:30'),
                 'sat_tolerance_end', coalesce(value->>'sat_tolerance_end', '13:00')
               ),
       updated_at = now()
 where key = 'schedule';

insert into ops_settings(key, value)
values ('schedule', '{"workday_end":"16:30","tolerance_end":"17:00","sat_workday_end":"12:30","sat_tolerance_end":"13:00"}'::jsonb)
on conflict (key) do nothing;

create or replace function ops_setting_set(p_admin_id text, p_hash text, p_key text, p_value jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare ok_time text := '^([01][0-9]|2[0-3]):[0-5][0-9]$';
begin
  perform ops_assert_admin(p_admin_id, p_hash);
  if p_key not in ('meal_night_amount','schedule','company','cut_days') then raise exception 'Parámetro no permitido'; end if;
  if jsonb_typeof(p_value) <> 'object' then raise exception 'Formato de valor no válido'; end if;
  if p_key = 'meal_night_amount' and coalesce((p_value->>'amount')::numeric, -1) < 0 then
    raise exception 'El valor de alimentación no es válido'; end if;
  if p_key = 'schedule' then
    if coalesce(p_value->>'workday_end','') !~ ok_time or coalesce(p_value->>'tolerance_end','') !~ ok_time then
      raise exception 'Las horas de lunes a viernes deben tener formato HH:MM'; end if;
    if (p_value->>'tolerance_end') < (p_value->>'workday_end') then
      raise exception 'La tolerancia (L-V) no puede ser anterior al fin de jornada'; end if;
    if p_value ? 'sat_workday_end' or p_value ? 'sat_tolerance_end' then
      if coalesce(p_value->>'sat_workday_end','') !~ ok_time or coalesce(p_value->>'sat_tolerance_end','') !~ ok_time then
        raise exception 'Las horas de sábado deben tener formato HH:MM'; end if;
      if (p_value->>'sat_tolerance_end') < (p_value->>'sat_workday_end') then
        raise exception 'La tolerancia de sábado no puede ser anterior al fin de jornada del sábado'; end if;
    end if;
  end if;
  if p_key = 'cut_days' and (coalesce((p_value->>'start_day')::int,0) not between 1 and 31
                          or coalesce((p_value->>'end_day')::int,0)   not between 1 and 31) then
    raise exception 'Los días del corte deben estar entre 1 y 31'; end if;
  insert into ops_settings(key, value, updated_by) values (p_key, p_value, p_admin_id)
  on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by;
  perform ops_audit_log(p_admin_id, 'setting_set', jsonb_build_object('key', p_key));
end $$;

-- 3) Fuente común de candidatos de Horas Extras (consolida marcaciones repetidas,
--    recalcula GPS actual, corrige fecha Bogotá y evalúa horario L-V / Sábado / Dom / Festivo)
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
      -- Prioriza la fecha real en hora local de Colombia para evitar desfase UTC después de las 7 p.m.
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
    -- Consolida marcaciones consecutivas del mismo tipo (ej. doble CHECK-IN o doble CHECK-OUT)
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
    -- Para CHECK-IN repetidos conserva el primero (prefiriendo en rango); para CHECK-OUT repetidos conserva el último
    select distinct on (gr.tid, gr.local_date, gr.run_grp)
      gr.mark_id,
      gr.tid,
      gr.tname,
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
      lead(ce.in_range) over w as n_in_range
    from clean_events ce
    window w as (partition by ce.tid, ce.fecha order by ce.hora, ce.mark_id)
  ), intervals as (
    select
      p.tid,
      p.tname,
      p.fecha,
      p.mark_id as id_in,
      p.n_id as id_out,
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
    select b.tid, b.tname, b.fecha, b.id_in, b.id_out, b.sp as typ, b.li as s_l, b.lo as e_l, b.pair_oor
      from bounds b where b.sp is not null
    union all
    select b.tid, b.tname, b.fecha, b.id_in, b.id_out, 'diurna'::text, greatest(b.li, b.ws), least(b.lo, b.nb), b.pair_oor
      from bounds b where b.sp is null and b.last_lo > b.wt and least(b.lo, b.nb) > greatest(b.li, b.ws)
    union all
    select b.tid, b.tname, b.fecha, b.id_in, b.id_out, 'nocturna'::text, greatest(b.li, b.ws, b.nb), b.lo, b.pair_oor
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
    bool_or(seg.pair_oor) as has_out_of_range
  from segments seg
  left join hvac_users u on u.id::text = seg.tid
  group by seg.tid, seg.fecha, seg.typ
  having round((sum(extract(epoch from (seg.e_l - seg.s_l))) / 3600.0)::numeric, 2) >= 0.01
  order by seg.fecha, seg.tid, seg.typ;
end $$;

revoke all on function ops_ot_candidates(date, date, text) from public, anon, authenticated;

-- 4) Previsualización de horas extras (muestra nuevos, ya registrados, sin tarifa y fuera de rango GPS)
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
    select id, status, cut_id, hours, rate_value, amount into ex
      from hvac_overtime where dedupe_key = v_key;
    v_has_ex := found;

    if v_has_ex then
      -- Si ya existe y está aprobado/rechazado o en corte, cuenta como ya registrado
      if ex.status <> 'Pendiente' or ex.cut_id is not null then
        n_dup := n_dup + 1;
        continue;
      end if;
      mx := null;
      select rt.rate_value, rt.rate_ref into mx
        from ops_resolve_ot_rate(r.employee_id, r.employee_role, r.overtime_type, r.work_date) rt;
      if mx.rate_value is not null and ex.hours = r.hours and ex.rate_value = mx.rate_value then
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

-- 5) Detección e importación definitiva en hvac_overtime
--    IMPORTANTE: guarda v_has_ex := found inmediatamente después de consultar hvac_overtime
--    (antes de llamar a ops_resolve_ot_rate, que sobrescribía la variable global FOUND de PL/pgSQL).
drop function if exists ops_ot_detect(text, text, date, date);
drop function if exists ops_ot_detect(text, text, date, date, boolean);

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
    select id, status, cut_id into ex from hvac_overtime where dedupe_key = v_key;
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
               updated_at = now()
         where id = ex.id
           and (hours is distinct from r.hours
                or detected_hours is distinct from r.hours
                or rate_value is distinct from mx.rate_value
                or amount is distinct from v_amt
                or rate_ref is distinct from mx.rate_ref
                or start_at is distinct from (r.start_local at time zone 'America/Bogota')
                or end_at   is distinct from (r.end_local at time zone 'America/Bogota'));
        get diagnostics v_n = row_count;
        if v_n > 0 then n_upd := n_upd + 1; else n_dup := n_dup + 1; end if;
      else
        n_dup := n_dup + 1;
      end if;
      continue;
    end if;

    insert into hvac_overtime(employee_id, employee_name, employee_role, work_date, overtime_type, start_at, end_at,
                              hours, detected_hours, rate_value, amount, rate_ref, status, dedupe_key, mark_in, mark_out, created_by)
    values (r.employee_id, coalesce(r.employee_name,'(sin nombre)'), r.employee_role, r.work_date, r.overtime_type,
            r.start_local at time zone 'America/Bogota', r.end_local at time zone 'America/Bogota',
            r.hours, r.hours, mx.rate_value, v_amt, mx.rate_ref, 'Pendiente', v_key, r.mark_in, r.mark_out, p_admin_id)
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

-- 6) Recálculo de un día tras editar una marcación en Asistencia
create or replace function ops_ot_recalc_day(
  p_admin_id text, p_hash text, p_tech_id text, p_date date
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r record; mx record; ex record;
  v_key text; v_amt numeric; v_n int;
  n_del int := 0; n_upd int := 0; n_new int := 0;
  valid_keys text[] := '{}';
begin
  perform ops_assert_admin(p_admin_id, p_hash);
  if p_tech_id is null or p_date is null then raise exception 'Técnico y fecha son obligatorios'; end if;

  for r in select * from ops_ot_candidates(p_date, p_date, p_tech_id) where not has_out_of_range loop
    v_key := 'ot:' || p_tech_id || ':' || p_date || ':' || r.overtime_type;
    valid_keys := valid_keys || v_key;

    select rt.rate_value, rt.rate_ref into mx
      from ops_resolve_ot_rate(p_tech_id, r.employee_role, r.overtime_type, p_date) rt;
    if mx.rate_value is null then continue; end if;
    v_amt := round(r.hours * mx.rate_value);

    ex := null;
    select id, status, cut_id into ex from hvac_overtime where dedupe_key = v_key;
    if ex.id is not null then
      if ex.status = 'Pendiente' and ex.cut_id is null then
        update hvac_overtime
           set hours = r.hours, detected_hours = r.hours, rate_value = mx.rate_value, amount = v_amt, rate_ref = mx.rate_ref,
               start_at = r.start_local at time zone 'America/Bogota',
               end_at   = r.end_local at time zone 'America/Bogota',
               mark_in  = r.mark_in, mark_out = r.mark_out, employee_role = r.employee_role,
               updated_at = now()
         where id = ex.id
           and (hours is distinct from r.hours
                or detected_hours is distinct from r.hours
                or rate_value is distinct from mx.rate_value
                or amount is distinct from v_amt
                or rate_ref is distinct from mx.rate_ref
                or start_at is distinct from (r.start_local at time zone 'America/Bogota')
                or end_at is distinct from (r.end_local at time zone 'America/Bogota'));
        get diagnostics v_n = row_count;
        if v_n > 0 then n_upd := n_upd + 1; end if;
      end if;
    else
      insert into hvac_overtime(employee_id, employee_name, employee_role, work_date, overtime_type,
                                start_at, end_at, hours, detected_hours, rate_value, amount, rate_ref,
                                status, dedupe_key, mark_in, mark_out, created_by)
      values (p_tech_id, coalesce(r.employee_name,'(sin nombre)'), r.employee_role, p_date, r.overtime_type,
              r.start_local at time zone 'America/Bogota', r.end_local at time zone 'America/Bogota',
              r.hours, r.hours, mx.rate_value, v_amt, mx.rate_ref,
              'Pendiente', v_key, r.mark_in, r.mark_out, p_admin_id)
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

-- 7) ops_ot_list, ops_ot_decide, ops_ot_review_action, ops_ot_delete y ops_ot_add_manual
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
    select jsonb_agg((to_jsonb(t) || jsonb_build_object('configured_meal_amount', coalesce(v_meal_cfg, 0)))
                     order by t.work_date desc, t.employee_name, t.overtime_type)
    from (select * from hvac_overtime
           where work_date between coalesce(p_from, date '2000-01-01')
                               and coalesce(p_to,   date '2999-12-31')
             and (p_status is null or p_status = '' or status = p_status)
           order by work_date desc, employee_name, overtime_type limit 1000) t
  ), '[]'::jsonb);
end $$;

drop function if exists ops_ot_decide(text, text, uuid, text, text);
drop function if exists ops_ot_decide(text, text, uuid, text, text, integer, boolean);

create or replace function ops_ot_decide(
  p_admin_id       text,
  p_hash           text,
  p_id             uuid,
  p_decision       text,
  p_reason         text default null,
  p_approved_hours integer default null,
  p_include_meal   boolean default null
) returns void language plpgsql security definer set search_path = public as $$
declare
  v_night_cutoff time := time '19:00';
  v_meal_cutoff  time;
  v_reform       date := date '2025-12-25';
  v_meal_cfg     numeric := 0;
  v_meal_amount  numeric := 0;
  v_meal         jsonb;
  v_ot           hvac_overtime%rowtype;
  v_final_hours  numeric(6,2);
  v_final_amt    numeric(14,0);
begin
  perform ops_assert_admin(p_admin_id, p_hash);
  if p_decision not in ('Aprobado','Rechazado') then raise exception 'Decisión no válida'; end if;
  if p_decision = 'Rechazado' and coalesce(trim(p_reason),'') = '' then raise exception 'Indica el motivo del rechazo'; end if;

  select * into v_ot from hvac_overtime where id = p_id for update;
  if not found then raise exception 'El registro no existe'; end if;
  if v_ot.status <> 'Pendiente' then raise exception 'Este registro ya fue %', lower(v_ot.status); end if;

  v_final_hours := v_ot.hours;
  v_final_amt   := v_ot.amount;

  if p_decision = 'Aprobado' then
    if p_approved_hours is not null then
      if p_approved_hours < 1 or p_approved_hours > 24 then
        raise exception 'La cantidad de horas aprobadas debe ser un entero entre 1 y 24';
      end if;
      v_final_hours := p_approved_hours;
    else
      v_final_hours := greatest(1, round(v_ot.hours));
    end if;

    v_final_amt := round(v_final_hours * coalesce(v_ot.rate_value, 0));

    select value into v_meal from ops_settings where key = 'meal_night_amount';
    v_meal_cfg := coalesce((v_meal->>'amount')::numeric, 0);

    if p_include_meal is true then
      v_meal_amount := v_meal_cfg;
    elsif p_include_meal is false then
      v_meal_amount := 0;
    else
      v_meal_amount := v_meal_cfg;
      if v_meal_amount > 0 and v_ot.overtime_type not in ('festiva','dominical','nocturna') then
        if v_ot.work_date < v_reform then v_meal_cutoff := time '21:00';
        else v_meal_cutoff := v_night_cutoff; end if;
        if v_ot.end_at is null or (v_ot.end_at at time zone 'America/Bogota')::time <= v_meal_cutoff then
          v_meal_amount := 0;
        end if;
      end if;
    end if;
  end if;

  update hvac_overtime
     set status         = p_decision,
         detected_hours = coalesce(detected_hours, v_ot.hours),
         hours          = case when p_decision = 'Aprobado' then v_final_hours else hours end,
         amount         = case when p_decision = 'Aprobado' then v_final_amt   else amount end,
         meal_amount    = case when p_decision = 'Aprobado' then v_meal_amount else 0 end,
         reject_reason  = case when p_decision = 'Rechazado' then trim(p_reason) else null end,
         approved_by    = p_admin_id,
         approved_at    = now(),
         updated_at     = now()
   where id = p_id;

  perform ops_audit_log(p_admin_id, 'ot_' || lower(p_decision),
    jsonb_build_object('id', p_id, 'reason', p_reason, 'detected_hours', coalesce(v_ot.detected_hours, v_ot.hours),
                       'approved_hours', v_final_hours, 'amount', v_final_amt, 'meal', v_meal_amount));
end $$;

create or replace function ops_ot_review_action(
  p_admin_id text, p_hash text, p_id uuid, p_action text
)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_row hvac_overtime%rowtype;
  v_orig_hrs numeric(6,2);
begin
  perform ops_assert_admin(p_admin_id, p_hash);
  if p_action is null or p_action not in ('reopen', 'delete') then raise exception 'Acción no válida'; end if;
  select * into v_row from hvac_overtime where id = p_id for update;
  if not found then raise exception 'La hora extra ya no existe'; end if;
  if v_row.status <> 'Aprobado' then raise exception 'Solo se pueden modificar registros aprobados'; end if;
  if v_row.cut_id is not null then raise exception 'Esta hora extra está incluida en un corte. Revierte primero el corte del periodo.'; end if;

  if p_action = 'reopen' then
    v_orig_hrs := coalesce(v_row.detected_hours, v_row.hours);
    update hvac_overtime
       set status        = 'Pendiente',
           hours         = v_orig_hrs,
           amount        = round(v_orig_hrs * coalesce(v_row.rate_value, 0)),
           reject_reason = null,
           approved_by   = null,
           approved_at   = null,
           meal_amount   = 0,
           updated_at    = now()
     where id = p_id;
  else
    delete from hvac_overtime where id = p_id;
  end if;

  perform ops_audit_log(p_admin_id, 'overtime_' || p_action, jsonb_build_object('id', p_id));
  return jsonb_build_object('id', p_id, 'action', p_action);
end $$;

create or replace function ops_ot_delete(
  p_admin_id text, p_hash text, p_id uuid
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_row hvac_overtime%rowtype;
begin
  perform ops_assert_admin(p_admin_id, p_hash);
  select * into v_row from hvac_overtime where id = p_id for update;
  if not found then raise exception 'El registro ya no existe'; end if;
  if v_row.cut_id is not null then
    raise exception 'Este registro pertenece a un corte cerrado. Revierte el corte primero.';
  end if;
  delete from hvac_overtime where id = p_id;
  perform ops_audit_log(p_admin_id, 'overtime_delete', jsonb_build_object('id', p_id, 'employee', v_row.employee_name, 'date', v_row.work_date));
  return jsonb_build_object('id', p_id, 'deleted', true);
end $$;

create or replace function ops_ot_add_manual(
  p_admin_id      text,
  p_hash          text,
  p_employee_id   text,
  p_employee_name text,
  p_employee_role text,
  p_work_date     date,
  p_overtime_type text,
  p_hours         integer,
  p_include_meal  boolean default false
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
    status, created_by
  ) values (
    trim(p_employee_id), trim(p_employee_name), nullif(trim(coalesce(p_employee_role,'')),''),
    p_work_date, p_overtime_type,
    p_hours, p_hours, v_rate, v_amt, v_meal_amt, mx.rate_ref,
    'Pendiente', p_admin_id
  ) returning id into v_id;

  perform ops_audit_log(p_admin_id, 'ot_add_manual',
    jsonb_build_object('id', v_id, 'employee', p_employee_name, 'date', p_work_date,
                       'type', p_overtime_type, 'hours', p_hours, 'amount', v_amt));
  return v_id;
end $$;

grant execute on function ops_resolve_ot_rate(text, text, text, date),
  ops_setting_set(text, text, text, jsonb),
  ops_ot_preview(text, text, date, date, boolean),
  ops_ot_detect(text, text, date, date, boolean),
  ops_ot_recalc_day(text, text, text, date),
  ops_ot_list(text, text, date, date, text),
  ops_ot_decide(text, text, uuid, text, text, integer, boolean),
  ops_ot_review_action(text, text, uuid, text),
  ops_ot_delete(text, text, uuid),
  ops_ot_add_manual(text, text, text, text, text, date, text, integer, boolean) to anon, authenticated;

notify pgrst, 'reload schema';
