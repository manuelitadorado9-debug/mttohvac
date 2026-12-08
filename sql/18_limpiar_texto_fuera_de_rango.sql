-- Quita el texto largo "[MARCACIÓN FUERA DE RANGO: ...]" de los traslados ya importados.
-- No cambia estados, montos ni ningún otro dato. Ejecutar una sola vez en Supabase SQL Editor.
update hvac_transfers
   set reason = btrim(regexp_replace(reason, ' ?\[MARCACIÓN FUERA DE RANGO:[^]]*\]', '', 'g'))
 where reason like '%MARCACIÓN FUERA DE RANGO%';
