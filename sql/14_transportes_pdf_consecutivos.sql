-- =====================================================================
-- TRANSPORTES · PDF de legalización con consecutivo real por técnico
-- Reemplaza ops_tr_cut_detail (ya no necesita ejecutar 07 ni 13).
-- Cada técnico de cada corte recibe UN consecutivo global:
-- reimprimir el mismo corte devuelve los mismos números.
-- Si un corte se revierte, sus números quedan libres y se REUTILIZAN
-- (siempre se asigna el menor número disponible; nunca se omiten).
-- Idempotente.
-- =====================================================================

create table if not exists hvac_transport_legalizations (
  id           uuid primary key default gen_random_uuid(),
  consecutive  bigint not null,
  cut_id       uuid not null references operational_cuts(id) on delete cascade,
  employee_id  text not null,
  employee_name text,
  created_at   timestamptz not null default now(),
  unique (cut_id, employee_id),
  unique (consecutive)
);
alter table hvac_transport_legalizations enable row level security;
revoke all on table hvac_transport_legalizations from anon, authenticated;
-- Si ya habías ejecutado la versión anterior: quita el consecutivo automático por secuencia
alter table hvac_transport_legalizations alter column consecutive drop default;

create or replace function ops_tr_cut_detail(p_admin_id text, p_hash text, p_cut_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_cut  operational_cuts%rowtype;
  v_hd   jsonb;
  v_rows jsonb;
  v_tech jsonb;
  v_legs jsonb;
  v_tot  numeric;
  r      record;
begin
  perform ops_assert_admin(p_admin_id, p_hash);

  select * into v_cut from operational_cuts where id = p_cut_id and kind = 'transport';
  if not found then
    raise exception 'Corte no encontrado o no es de tipo transporte';
  end if;

  select coalesce(value, '{}'::jsonb) into v_hd from ops_settings where key = 'letterhead';
  if v_hd is null then v_hd := '{}'::jsonb; end if;

  -- Asigna a cada técnico del corte que aún no lo tenga el menor consecutivo libre
  perform pg_advisory_xact_lock(hashtext('hvac_transport_legalization_seq'));
  for r in
    select t.employee_id, min(t.employee_name) as employee_name
      from hvac_transfers t
     where t.cut_id = p_cut_id
       and not exists (select 1 from hvac_transport_legalizations l
                        where l.cut_id = p_cut_id and l.employee_id = t.employee_id)
     group by t.employee_id
     order by min(t.employee_name), t.employee_id
  loop
    insert into hvac_transport_legalizations(consecutive, cut_id, employee_id, employee_name)
    values (
      (select g.n from generate_series(1, coalesce((select max(consecutive) from hvac_transport_legalizations), 0) + 1) g(n)
        where not exists (select 1 from hvac_transport_legalizations x where x.consecutive = g.n)
        order by g.n limit 1),
      p_cut_id, r.employee_id, r.employee_name);
  end loop;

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
      'from_client_name', t.from_client_name,
      'to_client_name',   t.to_client_name,
      'amount',           t.amount,
      'status',           t.status,
      'source',           t.source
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
             'closed_at', v_cut.closed_at, 'closed_by', v_cut.closed_by),
    'letterhead',    v_hd,
    'legalizations', v_legs,
    'rows',          v_rows,
    'by_tech',       v_tech,
    'grand_total',   v_tot
  );
end $$;

-- Prueba: select ops_tr_cut_detail('ID_ADMIN','HASH','UUID_CORTE');
