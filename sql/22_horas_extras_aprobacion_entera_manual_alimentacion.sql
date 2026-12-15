-- =====================================================================
-- MIGRACIÓN 22 · HORAS EXTRAS: APROBACIÓN EN HORAS ENTERAS, CHECK DE
-- ALIMENTACIÓN, REFERENCIA DE HORAS DETECTADAS, REGISTRO MANUAL Y BORRADO
--
-- Incluye también las mejoras de la Migración 21 (horario L-V 08:00–16:30,
-- Sábados 08:00–12:30 y normalización de asistencia.hora TEXT -> TIMESTAMPTZ)
-- para que baste con ejecutar este único script en Supabase SQL Editor.
-- =====================================================================

-- 1) Columna detected_hours para conservar siempre la referencia exacta calculada por GPS/asistencia
alter table hvac_overtime
  add column if not exists detected_hours numeric(6,2);

update hvac_overtime
   set detected_hours = hours
 where detected_hours is null;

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

-- 3) ops_ot_list: devuelve los registros junto con el valor configurado de alimentación nocturna
--    para mostrarlo en tiempo real dentro de la ventana de aprobación.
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

-- 4) ops_ot_decide: aprueba con horas enteras seleccionadas por el administrador
--    y aplica auxilio de alimentación según el check explícito p_include_meal.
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
    -- Horas enteras seleccionadas para nómina
    if p_approved_hours is not null then
      if p_approved_hours < 1 or p_approved_hours > 24 then
        raise exception 'La cantidad de horas aprobadas debe ser un entero entre 1 y 24';
      end if;
      v_final_hours := p_approved_hours;
    else
      v_final_hours := greatest(1, round(v_ot.hours));
    end if;

    v_final_amt := round(v_final_hours * coalesce(v_ot.rate_value, 0));

    -- Auxilio de alimentación: respeta el check del administrador
    select value into v_meal from ops_settings where key = 'meal_night_amount';
    v_meal_cfg := coalesce((v_meal->>'amount')::numeric, 0);

    if p_include_meal is true then
      v_meal_amount := v_meal_cfg;
    elsif p_include_meal is false then
      v_meal_amount := 0;
    else
      -- Respaldo automático si se llamara sin el parámetro p_include_meal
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

-- 5) ops_ot_review_action: al devolver a evaluación ("reopen"), restaura las horas detectadas originales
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

-- 6) ops_ot_delete: permite eliminar cualquier registro de hora extra que no esté en un corte cerrado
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

-- 7) ops_ot_add_manual: registro manual de horas extras (botón "+ Registro manual", igual que en Transportes)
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

-- 8) ops_ot_detect y ops_ot_recalc_day: guardan detected_hours, aplican horario de sábado y convierten asistencia.hora
create or replace function ops_ot_detect(p_admin_id text, p_hash text, p_from date, p_to date)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_sched jsonb;
  v_end time; v_tol time;
  v_sat_end time; v_sat_tol time;
  v_night time := time '19:00';
  v_night_old time := time '21:00';
  v_reform date := date '2025-12-25';
  r record; mx record; ex record; v_key text; v_amt numeric; v_n int;
  n_new int := 0; n_upd int := 0; n_dup int := 0; n_norate int := 0; n_days int := 0;
  roles_missing text[] := '{}';
begin
  perform ops_assert_admin(p_admin_id, p_hash);
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Rango de fechas no válido'; end if;
  if p_to - p_from > 92 then raise exception 'Máximo 92 días por detección'; end if;

  select value into v_sched from ops_settings where key = 'schedule';
  v_end     := coalesce(nullif(v_sched->>'workday_end','')::time, time '16:30');
  v_tol     := coalesce(nullif(v_sched->>'tolerance_end','')::time, time '17:00');
  v_sat_end := coalesce(nullif(v_sched->>'sat_workday_end','')::time, time '12:30');
  v_sat_tol := coalesce(nullif(v_sched->>'sat_tolerance_end','')::time, time '13:00');

  for r in
    with raw_m as (
      select a.id::text as id, a.tecnico_id::text as tid, a.tecnico_nombre as tname,
             case
               when btrim(coalesce(a.fecha::text, '')) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
               then btrim(a.fecha::text)::date
               else null::date
             end as fecha,
             case
               when btrim(coalesce(a.hora::text, '')) ~
                    '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?([Zz]|[+-][0-9]{2}(:?[0-9]{2})?)$'
                 then btrim(a.hora::text)::timestamptz
               when btrim(coalesce(a.hora::text, '')) ~
                    '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?$'
                 then (btrim(a.hora::text)::timestamp without time zone) at time zone 'America/Bogota'
               else null::timestamptz
             end as hora,
             a.tipo
        from asistencia a
       where coalesce(a.tecnico_id::text,'') <> ''
         and a.tipo in ('CHECK-IN','CHECK-OUT')
         and a.dentro_rango is not false
    ), m as (
      select * from raw_m
       where fecha between p_from and p_to
         and hora is not null
    ), s as (
      select m.*, lead(id) over w as n_id, lead(tipo) over w as n_tipo, lead(hora) over w as n_hora
        from m window w as (partition by tid, fecha order by hora, id)
    ), iv as (
      select s.tid, s.tname, s.fecha, s.id, s.n_id,
             (s.hora at time zone 'America/Bogota')   as li,
             (s.n_hora at time zone 'America/Bogota') as lo
        from s where s.tipo = 'CHECK-IN' and s.n_tipo = 'CHECK-OUT' and s.n_hora > s.hora
    ), b as (
      select iv.*,
             max(iv.lo) over (partition by iv.tid, iv.fecha) as last_lo,
             iv.fecha::timestamp + case when extract(dow from iv.fecha) = 6 then v_sat_end else v_end end as ws,
             iv.fecha::timestamp + case when extract(dow from iv.fecha) = 6 then v_sat_tol else v_tol end as wt,
             iv.fecha::timestamp + case when iv.fecha < v_reform then v_night_old else v_night end as nb,
             case when exists (select 1 from holidays h where h.holiday_date = iv.fecha) then 'festiva'
                  when extract(dow from iv.fecha) = 0 then 'dominical' end as sp
        from iv
    ), seg as (
      select tid, tname, fecha, id, n_id, sp as typ, li as s_l, lo as e_l
        from b where sp is not null
      union all
      select tid, tname, fecha, id, n_id, 'diurna', greatest(li, ws), least(lo, nb)
        from b where sp is null and last_lo > wt and least(lo, nb) > greatest(li, ws)
      union all
      select tid, tname, fecha, id, n_id, 'nocturna', greatest(li, ws, nb), lo
        from b where sp is null and last_lo > wt and lo > greatest(li, ws, nb)
    )
    select seg.tid, max(seg.tname) as tname, seg.fecha, seg.typ,
           round((sum(extract(epoch from (seg.e_l - seg.s_l))) / 3600.0)::numeric, 2) as hrs,
           min(seg.s_l) as s_l, max(seg.e_l) as e_l, min(seg.id) as m_in, max(seg.n_id) as m_out,
           max(coalesce(u.payload->>'cargo', u.payload->>'position', u.payload->>'role')) as role_txt
      from seg left join hvac_users u on u.id::text = seg.tid
     group by seg.tid, seg.fecha, seg.typ
    having round((sum(extract(epoch from (seg.e_l - seg.s_l))) / 3600.0)::numeric, 2) >= 0.01
     order by seg.fecha, seg.tid, seg.typ
  loop
    n_days := n_days + 1;
    v_key := 'ot:' || r.tid || ':' || r.fecha || ':' || r.typ;

    select rt.rate_value, rt.rate_ref into mx
      from ops_resolve_ot_rate(r.tid, r.role_txt, r.typ, r.fecha) rt;

    if mx.rate_value is null then
      n_norate := n_norate + 1;
      if not (coalesce(r.tname, r.role_txt, '(sin tarifa)') = any(roles_missing)) then
        roles_missing := roles_missing || coalesce(r.tname, r.role_txt, '(sin tarifa)');
      end if;
      continue;
    end if;
    v_amt := round(r.hrs * mx.rate_value);

    select id, status, cut_id into ex from hvac_overtime where dedupe_key = v_key;
    if found then
      if ex.status = 'Pendiente' and ex.cut_id is null then
        update hvac_overtime
           set hours = r.hrs, detected_hours = r.hrs, rate_value = mx.rate_value, amount = v_amt, rate_ref = mx.rate_ref,
               start_at = r.s_l at time zone 'America/Bogota', end_at = r.e_l at time zone 'America/Bogota',
               mark_in = r.m_in, mark_out = r.m_out, employee_role = r.role_txt,
               updated_at = now()
         where id = ex.id
           and (hours is distinct from r.hrs
                or detected_hours is distinct from r.hrs
                or rate_value is distinct from mx.rate_value
                or amount is distinct from v_amt
                or rate_ref is distinct from mx.rate_ref
                or start_at is distinct from (r.s_l at time zone 'America/Bogota')
                or end_at   is distinct from (r.e_l at time zone 'America/Bogota'));
        get diagnostics v_n = row_count;
        if v_n > 0 then n_upd := n_upd + 1; else n_dup := n_dup + 1; end if;
      else n_dup := n_dup + 1; end if;
      continue;
    end if;

    insert into hvac_overtime(employee_id, employee_name, employee_role, work_date, overtime_type, start_at, end_at,
                              hours, detected_hours, rate_value, amount, rate_ref, status, dedupe_key, mark_in, mark_out, created_by)
    values (r.tid, coalesce(r.tname,'(sin nombre)'), r.role_txt, r.fecha, r.typ,
            r.s_l at time zone 'America/Bogota', r.e_l at time zone 'America/Bogota',
            r.hrs, r.hrs, mx.rate_value, v_amt, mx.rate_ref, 'Pendiente', v_key, r.m_in, r.m_out, p_admin_id)
    on conflict (dedupe_key) where dedupe_key is not null do nothing;
    get diagnostics v_n = row_count;
    if v_n > 0 then n_new := n_new + 1; else n_dup := n_dup + 1; end if;
  end loop;

  perform ops_audit_log(p_admin_id, 'ot_detect', jsonb_build_object('from', p_from, 'to', p_to,
          'created', n_new, 'updated', n_upd, 'no_rate', n_norate));
  return jsonb_build_object('found', n_days, 'created', n_new, 'updated', n_upd, 'duplicates', n_dup,
                            'no_rate', n_norate, 'no_rate_roles', to_jsonb(roles_missing));
end $$;

create or replace function ops_ot_recalc_day(
  p_admin_id text, p_hash text, p_tech_id text, p_date date
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_sched jsonb;
  v_end time; v_tol time;
  v_sat_end time; v_sat_tol time;
  v_day_end time; v_day_tol time;
  v_night time := time '19:00'; v_night_old time := time '21:00';
  v_reform date := date '2025-12-25';
  r record; mx record; ex record;
  v_key text; v_amt numeric; v_n int;
  n_del int := 0; n_upd int := 0; n_new int := 0;
  v_role text; v_tname text;
begin
  perform ops_assert_admin(p_admin_id, p_hash);
  if p_tech_id is null or p_date is null then raise exception 'Técnico y fecha son obligatorios'; end if;

  select value into v_sched from ops_settings where key = 'schedule';
  v_end     := coalesce(nullif(v_sched->>'workday_end','')::time, time '16:30');
  v_tol     := coalesce(nullif(v_sched->>'tolerance_end','')::time, time '17:00');
  v_sat_end := coalesce(nullif(v_sched->>'sat_workday_end','')::time, time '12:30');
  v_sat_tol := coalesce(nullif(v_sched->>'sat_tolerance_end','')::time, time '13:00');

  if extract(dow from p_date) = 6 then
    v_day_end := v_sat_end; v_day_tol := v_sat_tol;
  else
    v_day_end := v_end;     v_day_tol := v_tol;
  end if;

  select coalesce(u.payload->>'cargo', u.payload->>'position', u.payload->>'role') into v_role
    from hvac_users u where u.id::text = p_tech_id;

  for r in
    with raw_m as (
      select a.id::text as id,
             case
               when btrim(coalesce(a.fecha::text, '')) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
               then btrim(a.fecha::text)::date
               else null::date
             end as fecha,
             case
               when btrim(coalesce(a.hora::text, '')) ~
                    '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?([Zz]|[+-][0-9]{2}(:?[0-9]{2})?)$'
                 then btrim(a.hora::text)::timestamptz
               when btrim(coalesce(a.hora::text, '')) ~
                    '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?$'
                 then (btrim(a.hora::text)::timestamp without time zone) at time zone 'America/Bogota'
               else null::timestamptz
             end as hora,
             a.tipo
        from asistencia a
       where a.tecnico_id::text = p_tech_id
         and a.tipo in ('CHECK-IN','CHECK-OUT')
         and a.dentro_rango is not false
    ), m as (
      select id, hora, tipo from raw_m
       where fecha = p_date and hora is not null
    ), s as (
      select m.*, lead(id) over w as n_id, lead(tipo) over w as n_tipo, lead(hora) over w as n_hora
        from m window w as (order by hora, id)
    ), iv as (
      select s.id, s.n_id,
             (s.hora   at time zone 'America/Bogota') as li,
             (s.n_hora at time zone 'America/Bogota') as lo
        from s where s.tipo = 'CHECK-IN' and s.n_tipo = 'CHECK-OUT' and s.n_hora > s.hora
    ), b as (
      select iv.*,
             max(iv.lo) over () as last_lo,
             p_date::timestamp + v_day_end as ws,
             p_date::timestamp + v_day_tol as wt,
             p_date::timestamp + case when p_date < v_reform then v_night_old else v_night end as nb,
             case when exists (select 1 from holidays h where h.holiday_date = p_date) then 'festiva'
                  when extract(dow from p_date) = 0 then 'dominical' end as sp
        from iv
    ), seg as (
      select sp as typ, li as s_l, lo as e_l, id, n_id from b where sp is not null
      union all
      select 'diurna', greatest(li, ws), least(lo, nb), id, n_id
        from b where sp is null and last_lo > wt and least(lo, nb) > greatest(li, ws)
      union all
      select 'nocturna', greatest(li, ws, nb), lo, id, n_id
        from b where sp is null and last_lo > wt and lo > greatest(li, ws, nb)
    )
    select seg.typ,
           round((sum(extract(epoch from (seg.e_l - seg.s_l))) / 3600.0)::numeric, 2) as hrs,
           min(seg.s_l) as s_l, max(seg.e_l) as e_l,
           min(seg.id) as m_in, max(seg.n_id) as m_out
      from seg
     group by seg.typ
    having round((sum(extract(epoch from (seg.e_l - seg.s_l))) / 3600.0)::numeric, 2) >= 0.01
  loop
    v_key := 'ot:' || p_tech_id || ':' || p_date || ':' || r.typ;

    select rt.rate_value, rt.rate_ref into mx
      from ops_resolve_ot_rate(p_tech_id, v_role, r.typ, p_date) rt;
    if mx.rate_value is null then continue; end if;
    v_amt := round(r.hrs * mx.rate_value);

    select id, status, cut_id into ex from hvac_overtime where dedupe_key = v_key;
    if found then
      if ex.status = 'Pendiente' and ex.cut_id is null then
        update hvac_overtime
           set hours = r.hrs, detected_hours = r.hrs, rate_value = mx.rate_value, amount = v_amt, rate_ref = mx.rate_ref,
               start_at = r.s_l at time zone 'America/Bogota',
               end_at   = r.e_l at time zone 'America/Bogota',
               mark_in  = r.m_in, mark_out = r.m_out, employee_role = v_role,
               updated_at = now()
         where id = ex.id
           and (hours is distinct from r.hrs
                or detected_hours is distinct from r.hrs
                or rate_value is distinct from mx.rate_value
                or amount is distinct from v_amt
                or rate_ref is distinct from mx.rate_ref
                or start_at is distinct from (r.s_l at time zone 'America/Bogota')
                or end_at is distinct from (r.e_l at time zone 'America/Bogota')
                or mark_in is distinct from r.m_in
                or mark_out is distinct from r.m_out
                or employee_role is distinct from v_role);
        get diagnostics v_n = row_count;
        if v_n > 0 then n_upd := n_upd + 1; end if;
      end if;
    else
      select coalesce(u.payload->>'name', u.email) into v_tname
        from hvac_users u where u.id::text = p_tech_id;
      insert into hvac_overtime(employee_id, employee_name, employee_role, work_date, overtime_type,
                                start_at, end_at, hours, detected_hours, rate_value, amount, rate_ref,
                                status, dedupe_key, mark_in, mark_out, created_by)
      values (p_tech_id, coalesce(v_tname,'(sin nombre)'), v_role, p_date, r.typ,
              r.s_l at time zone 'America/Bogota', r.e_l at time zone 'America/Bogota',
              r.hrs, r.hrs, mx.rate_value, v_amt, mx.rate_ref,
              'Pendiente', v_key, r.m_in, r.m_out, p_admin_id)
      on conflict (dedupe_key) where dedupe_key is not null do nothing;
      get diagnostics v_n = row_count;
      if v_n > 0 then n_new := n_new + 1; end if;
    end if;
  end loop;

  delete from hvac_overtime
   where employee_id = p_tech_id and work_date = p_date
     and status = 'Pendiente' and cut_id is null
     and dedupe_key is not null
     and dedupe_key not in (
       select 'ot:' || p_tech_id || ':' || p_date || ':' || typ
         from (
           with raw_m as (
             select a.id::text as id,
                    case
                      when btrim(coalesce(a.fecha::text, '')) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                      then btrim(a.fecha::text)::date
                      else null::date
                    end as fecha,
                    case
                      when btrim(coalesce(a.hora::text, '')) ~
                           '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?([Zz]|[+-][0-9]{2}(:?[0-9]{2})?)$'
                        then btrim(a.hora::text)::timestamptz
                      when btrim(coalesce(a.hora::text, '')) ~
                           '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?$'
                        then (btrim(a.hora::text)::timestamp without time zone) at time zone 'America/Bogota'
                      else null::timestamptz
                    end as hora,
                    a.tipo
               from asistencia a
              where a.tecnico_id::text = p_tech_id
                and a.tipo in ('CHECK-IN','CHECK-OUT')
                and a.dentro_rango is not false
           ), m as (
             select id, hora, tipo from raw_m
              where fecha = p_date and hora is not null
           ), s as (
             select m.*, lead(hora) over (order by hora, id) as n_hora,
                    lead(tipo) over (order by hora, id) as n_tipo
               from m
           ), iv as (
             select s.hora at time zone 'America/Bogota' as li, s.n_hora at time zone 'America/Bogota' as lo
               from s where tipo = 'CHECK-IN' and n_tipo = 'CHECK-OUT' and n_hora > hora
           ), b as (
             select iv.*, max(lo) over() as last_lo,
                    p_date::timestamp + v_day_end as ws, p_date::timestamp + v_day_tol as wt,
                    p_date::timestamp + case when p_date < v_reform then v_night_old else v_night end as nb,
                    case when exists (select 1 from holidays h where h.holiday_date = p_date) then 'festiva'
                         when extract(dow from p_date) = 0 then 'dominical' end as sp from iv
           )
           select sp as typ from b where sp is not null
           union all select 'diurna' from b where sp is null and last_lo > wt and least(lo,nb) > greatest(li,ws)
           union all select 'nocturna' from b where sp is null and last_lo > wt and lo > greatest(li,ws,nb)
         ) valid_types
     );
  get diagnostics n_del = row_count;

  perform ops_audit_log(p_admin_id, 'ot_recalc_day',
    jsonb_build_object('tech', p_tech_id, 'date', p_date,
                       'updated', n_upd, 'created', n_new, 'deleted', n_del));
  return jsonb_build_object('updated', n_upd, 'created', n_new, 'deleted', n_del);
end $$;

grant execute on function ops_setting_set(text, text, text, jsonb),
  ops_ot_list(text, text, date, date, text),
  ops_ot_decide(text, text, uuid, text, text, integer, boolean),
  ops_ot_review_action(text, text, uuid, text),
  ops_ot_delete(text, text, uuid),
  ops_ot_add_manual(text, text, text, text, text, date, text, integer, boolean),
  ops_ot_detect(text, text, date, date),
  ops_ot_recalc_day(text, text, text, date) to anon, authenticated;

notify pgrst, 'reload schema';
