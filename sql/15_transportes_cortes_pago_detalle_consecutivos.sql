-- =====================================================================
-- TRANSPORTES · Consecutivos de legalización + pago de cortes + detalle
-- EJECUTAR SOLO ESTE ARCHIVO (reemplaza 07, 13 y 14). Idempotente.
--  · Cada técnico de cada corte tiene un consecutivo global (menor número libre;
--    al revertir un corte sus números se reutilizan, nunca se omiten).
--  · Un corte puede marcarse como PAGADO (ya no se puede revertir).
--  · ops_cut_list y ops_tr_cut_detail devuelven lo necesario para la ventana de detalle.
-- =====================================================================

-- ---------- 1) Tabla de consecutivos ----------
create table if not exists hvac_transport_legalizations (
  id            uuid primary key default gen_random_uuid(),
  consecutive   bigint not null,
  cut_id        uuid not null references operational_cuts(id) on delete cascade,
  employee_id   text not null,
  employee_name text,
  created_at    timestamptz not null default now(),
  unique (cut_id, employee_id),
  unique (consecutive)
);
alter table hvac_transport_legalizations enable row level security;
revoke all on table hvac_transport_legalizations from anon, authenticated;
alter table hvac_transport_legalizations alter column consecutive drop default;   -- por si se ejecutó la versión con secuencia

-- ---------- 2) Datos de pago en el corte ----------
alter table operational_cuts add column if not exists paid_at   timestamptz;
alter table operational_cuts add column if not exists paid_by   text;
alter table operational_cuts add column if not exists paid_note text;

-- ---------- 3) Asignación de consecutivos (interna) ----------
create or replace function ops_tr_cut_assign(p_cut_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare r record;
begin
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
end $$;
revoke all on function ops_tr_cut_assign(uuid) from public, anon, authenticated;

-- ---------- 4) Detalle completo de un corte (PDF y ventana de detalle) ----------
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
      'from_client_name', t.from_client_name,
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

-- ---------- 5) Marcar un corte como pagado ----------
create or replace function ops_cut_pay(p_admin_id text, p_hash text, p_id uuid, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c operational_cuts%rowtype;
begin
  perform ops_assert_admin(p_admin_id, p_hash);
  perform pg_advisory_xact_lock(hashtext('ops_cut_transport'));
  select * into c from operational_cuts where id = p_id and kind = 'transport' for update;
  if not found then raise exception 'El corte no existe o fue revertido'; end if;
  if c.status = 'pagado' then raise exception 'Este corte ya está marcado como pagado'; end if;
  perform ops_tr_cut_assign(p_id);   -- los consecutivos quedan fijos antes de pagar
  update operational_cuts
     set status = 'pagado', paid_at = now(), paid_by = p_admin_id,
         paid_note = nullif(trim(coalesce(p_note, '')), '')
   where id = p_id;
  perform ops_audit_log(p_admin_id, 'cut_pay', jsonb_build_object('id', p_id, 'from', c.period_start, 'to', c.period_end));
  return jsonb_build_object('id', p_id, 'status', 'pagado');
end $$;

-- ---------- 6) Listado de cortes (con técnicos, consecutivos y pago) ----------
create or replace function ops_cut_list(p_admin_id text, p_hash text)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  perform ops_assert_admin(p_admin_id, p_hash);
  return jsonb_build_object(
    'cut_days', coalesce((select value from ops_settings where key = 'cut_days'), '{"start_day":26,"end_day":25}'::jsonb),
    'cuts', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'period_start', c.period_start, 'period_end', c.period_end,
               'status', c.status, 'note', c.note, 'closed_by', c.closed_by, 'closed_at', c.closed_at,
               'paid_at', c.paid_at, 'paid_by', c.paid_by,
               'n', coalesce(x.n,0), 'total', coalesce(x.t,0), 'techs', coalesce(x.techs,0),
               'cons_from', l.cf, 'cons_to', l.ct) order by c.period_start desc, c.closed_at desc)
      from (select * from operational_cuts where kind = 'transport' order by period_start desc limit 60) c
      left join lateral (select count(*) n, sum(amount) t, count(distinct employee_id) techs from hvac_transfers h where h.cut_id = c.id) x on true
      left join lateral (select min(consecutive) cf, max(consecutive) ct from hvac_transport_legalizations z where z.cut_id = c.id) l on true
    ), '[]'::jsonb));
end $$;

-- Prueba: select ops_cut_list('ID_ADMIN','HASH_ADMIN');
