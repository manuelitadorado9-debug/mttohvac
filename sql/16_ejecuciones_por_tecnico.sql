-- Equipos finalizados por técnico (para las tarjetas "Avance por técnico" de Planificación)
create or replace function public.hvac_orders_exec_by_user(p_ids text[])
returns table(order_id text, tecnico text, equipos int)
language sql stable as $$
  select o.payload->>'id',
         nullif(o.payload->'executions'->e.eid->>'executedBy', ''),
         count(*)::int
  from public.hvac_orders o
  cross join lateral (select distinct x as eid from jsonb_array_elements_text(coalesce(o.payload->'equipmentIds', '[]'::jsonb)) x) e
  where o.payload->>'id' = any(p_ids)
    and o.payload->'executions'->e.eid->>'timestamp' is not null
    and coalesce(o.payload->'executions'->e.eid->>'partial', 'false') <> 'true'
  group by 1, 2
$$;
grant execute on function public.hvac_orders_exec_by_user(text[]) to anon, authenticated;
