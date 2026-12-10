-- =====================================================================
-- MIGRACIÓN 20 · HORAS EXTRAS: CALCULAR CON LA MATRIZ DE CADA TÉCNICO
-- Prioriza la tarifa configurada por técnico en `employee_overtime_rates`
-- (salario mensual + recargos de ley o valores manuales) sobre la tabla
-- genérica por cargo (`overtime_matrix`).
--
-- Incluye:
--   1. Función auxiliar `ops_resolve_ot_rate(employee_id, role, type, date)`
--   2. Actualización de `ops_ot_detect` y `ops_ot_recalc_day`
--   3. Recálculo inmediato de todas las horas extras actualmente en
--      estado 'Pendiente' (sin corte asignado) para reflejar los valores
--      reales de cada técnico sin perder registros ni aprobar/rechazar nada.
--
-- Ejecutar una sola vez en Supabase SQL Editor.
-- =====================================================================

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
  -- 1) Prioridad absoluta: matriz configurada por técnico en employee_overtime_rates
  if to_regclass('public.employee_overtime_rates') is not null
     and coalesce(trim(p_employee_id), '') <> '' then

    -- 1a) Vigencia aplicable a la fecha de la hora extra (effective_date <= p_date)
    select e.* into v_emp
      from employee_overtime_rates e
     where e.employee_id::text = trim(p_employee_id)
       and e.effective_date <= p_date
     order by e.effective_date desc
     limit 1;

    -- 1b) Si el técnico ya tiene matriz configurada pero con fecha posterior (ej. configurada hoy
    --     para horas pendientes de semanas anteriores), usar su configuración más temprana.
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
        -- Fórmula legal vigente Colombia (Ley 2466 de 2025 · divisor 210 h/mes)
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

  -- 2) Respaldo: tabla general por cargo (overtime_matrix) solo si el técnico no tiene matriz propia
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

-- =====================================================================
-- 2) Actualizar ops_ot_detect para usar ops_resolve_ot_rate
-- =====================================================================
create or replace function ops_ot_detect(p_admin_id text, p_hash text, p_from date, p_to date)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_sched jsonb; v_end time; v_tol time;
  v_night time := time '19:00';        -- inicio de jornada nocturna (desde 25-dic-2025)
  v_night_old time := time '21:00';    -- antes de la reforma
  v_reform date := date '2025-12-25';
  r record; mx record; ex record; v_key text; v_amt numeric; v_n int;
  n_new int := 0; n_upd int := 0; n_dup int := 0; n_norate int := 0; n_days int := 0;
  roles_missing text[] := '{}';
begin
  perform ops_assert_admin(p_admin_id, p_hash);
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Rango de fechas no válido'; end if;
  if p_to - p_from > 92 then raise exception 'Máximo 92 días por detección'; end if;
  select value into v_sched from ops_settings where key = 'schedule';
  v_end := coalesce(nullif(v_sched->>'workday_end','')::time, time '16:30');
  v_tol := coalesce(nullif(v_sched->>'tolerance_end','')::time, time '17:00');

  for r in
    with m as (
      select a.id::text as id, a.tecnico_id::text as tid, a.tecnico_nombre as tname,
             case
               when btrim(coalesce(a.fecha::text, '')) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
               then btrim(a.fecha::text)::date
               else null::date
             end as fecha,
             a.hora, a.tipo
        from asistencia a
       where (case
                when btrim(coalesce(a.fecha::text, '')) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                then btrim(a.fecha::text)::date
                else null::date
              end) between p_from and p_to
         and coalesce(a.tecnico_id::text,'') <> ''
         and a.tipo in ('CHECK-IN','CHECK-OUT')
         and a.dentro_rango is not false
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
             iv.fecha::timestamp + v_end as ws,
             iv.fecha::timestamp + v_tol as wt,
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
           set hours = r.hrs, rate_value = mx.rate_value, amount = v_amt, rate_ref = mx.rate_ref,
               start_at = r.s_l at time zone 'America/Bogota', end_at = r.e_l at time zone 'America/Bogota',
               mark_in = r.m_in, mark_out = r.m_out, employee_role = r.role_txt,
               updated_at = now()
         where id = ex.id
           and (hours is distinct from r.hrs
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
                              hours, rate_value, amount, rate_ref, status, dedupe_key, mark_in, mark_out, created_by)
    values (r.tid, coalesce(r.tname,'(sin nombre)'), r.role_txt, r.fecha, r.typ,
            r.s_l at time zone 'America/Bogota', r.e_l at time zone 'America/Bogota',
            r.hrs, mx.rate_value, v_amt, mx.rate_ref, 'Pendiente', v_key, r.m_in, r.m_out, p_admin_id)
    on conflict (dedupe_key) where dedupe_key is not null do nothing;
    get diagnostics v_n = row_count;
    if v_n > 0 then n_new := n_new + 1; else n_dup := n_dup + 1; end if;
  end loop;

  perform ops_audit_log(p_admin_id, 'ot_detect', jsonb_build_object('from', p_from, 'to', p_to,
          'created', n_new, 'updated', n_upd, 'no_rate', n_norate));
  return jsonb_build_object('found', n_days, 'created', n_new, 'updated', n_upd, 'duplicates', n_dup,
                            'no_rate', n_norate, 'no_rate_roles', to_jsonb(roles_missing));
end $$;

-- =====================================================================
-- 3) Actualizar ops_ot_recalc_day para usar ops_resolve_ot_rate
-- =====================================================================
create or replace function ops_ot_recalc_day(
  p_admin_id text, p_hash text, p_tech_id text, p_date date
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_sched jsonb; v_end time; v_tol time;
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
  v_end := coalesce(nullif(v_sched->>'workday_end','')::time, time '16:30');
  v_tol := coalesce(nullif(v_sched->>'tolerance_end','')::time, time '17:00');

  select coalesce(u.payload->>'cargo', u.payload->>'position', u.payload->>'role') into v_role
    from hvac_users u where u.id::text = p_tech_id;

  for r in
    with m as (
      select a.id::text as id, a.hora, a.tipo
        from asistencia a
       where (case
                when btrim(coalesce(a.fecha::text, '')) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                then btrim(a.fecha::text)::date
                else null::date
              end) = p_date
         and a.tecnico_id::text = p_tech_id
         and a.tipo in ('CHECK-IN','CHECK-OUT')
         and a.dentro_rango is not false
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
             p_date::timestamp + v_end as ws,
             p_date::timestamp + v_tol as wt,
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
           set hours = r.hrs, rate_value = mx.rate_value, amount = v_amt, rate_ref = mx.rate_ref,
               start_at = r.s_l at time zone 'America/Bogota',
               end_at   = r.e_l at time zone 'America/Bogota',
               mark_in  = r.m_in, mark_out = r.m_out, employee_role = v_role,
               updated_at = now()
         where id = ex.id
           and (hours is distinct from r.hrs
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
                                start_at, end_at, hours, rate_value, amount, rate_ref,
                                status, dedupe_key, mark_in, mark_out, created_by)
      values (p_tech_id, coalesce(v_tname,'(sin nombre)'), v_role, p_date, r.typ,
              r.s_l at time zone 'America/Bogota', r.e_l at time zone 'America/Bogota',
              r.hrs, mx.rate_value, v_amt, mx.rate_ref,
              'Pendiente', v_key, r.m_in, r.m_out, p_admin_id)
      on conflict (dedupe_key) where dedupe_key is not null do nothing;
      get diagnostics v_n = row_count;
      if v_n > 0 then n_new := n_new + 1; end if;
    end if;
  end loop;

  delete from hvac_overtime
   where employee_id = p_tech_id and work_date = p_date
     and status = 'Pendiente' and cut_id is null
     and dedupe_key not in (
       select 'ot:' || p_tech_id || ':' || p_date || ':' || typ
         from (
           with m as (
             select a.id::text as id, a.hora, a.tipo
               from asistencia a
              where (case
                when btrim(coalesce(a.fecha::text, '')) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                then btrim(a.fecha::text)::date
                else null::date
              end) = p_date and a.tecnico_id::text = p_tech_id
                and a.tipo in ('CHECK-IN','CHECK-OUT') and a.dentro_rango is not false
           ), s as (
             select m.*, lead(hora) over (order by hora, id) as n_hora,
                    lead(tipo) over (order by hora, id) as n_tipo
               from m
           ), iv as (
             select s.hora at time zone 'America/Bogota' as li, s.n_hora at time zone 'America/Bogota' as lo
               from s where tipo = 'CHECK-IN' and n_tipo = 'CHECK-OUT' and n_hora > hora
           ), b as (
             select iv.*, max(lo) over() as last_lo,
                    p_date::timestamp + v_end as ws, p_date::timestamp + v_tol as wt,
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

-- =====================================================================
-- 4) Recálculo inmediato de todas las horas extras actualmente 'Pendiente'
--    (sin corte asignado) usando la matriz configurada de cada técnico.
-- =====================================================================
update hvac_overtime o
   set rate_value = src.rate_value,
       amount     = round(o.hours * src.rate_value),
       rate_ref   = src.rate_ref,
       updated_at = now()
  from (
    select h.id, rt.rate_value, rt.rate_ref
      from hvac_overtime h
      cross join lateral ops_resolve_ot_rate(h.employee_id, h.employee_role, h.overtime_type, h.work_date) rt
     where h.status = 'Pendiente'
       and h.cut_id is null
       and rt.rate_value is not null
  ) src
 where o.id = src.id
   and (o.rate_value is distinct from src.rate_value
        or o.amount is distinct from round(o.hours * src.rate_value));

grant execute on function ops_resolve_ot_rate(text, text, text, date),
  ops_ot_detect(text, text, date, date),
  ops_ot_recalc_day(text, text, text, date) to anon, authenticated;
