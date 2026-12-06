-- Wild Adventures Ops · migration du 06/12/2026 (non destructive)
-- Contrôle côté serveur des droits « Direction » (owner) pour les modifications sensibles.
-- À coller une seule fois dans Supabase > SQL Editor > New query > Run. Peut être relancée sans risque.
--
-- Ce que ça bloque pour tout compte qui n'est pas owner (même en contournant l'interface) :
--   1. modifier la commission d'un booking (champ pctOverride) ;
--   2. modifier le catalogue des modèles (doc config → ACT) ;
--   3. renommer, passer en Full time ou archiver un membre du staff.
-- Le serveur (clé service_role : WhatsApp, site web, agenda) n'est pas concerné.
-- Aucune donnée n'est modifiée ni supprimée.

create or replace function public.guard_owner_fields() returns trigger
language plpgsql security definer set search_path = public as
$$
declare r text;
begin
  if auth.uid() is null then return new; end if;               -- appels serveur (service_role)
  select role into r from public.staff_users where user_id = auth.uid();
  if r = 'owner' then return new; end if;

  if new.kind = 'booking'
     and (new.data -> 'pctOverride') is distinct from (old.data -> 'pctOverride') then
    raise exception 'Seule la Direction peut modifier la commission d''un booking' using errcode = '42501';
  end if;

  if new.kind = 'doc' and new.id = 'config'
     and (new.data -> 'ACT') is distinct from (old.data -> 'ACT') then
    raise exception 'Seule la Direction peut modifier le catalogue des modèles' using errcode = '42501';
  end if;

  if new.kind = 'staff' and (
       (new.data ->> 'name') is distinct from (old.data ->> 'name')
    or (new.data -> 'fullTime') is distinct from (old.data -> 'fullTime')
    or (new.data -> 'archived') is distinct from (old.data -> 'archived')) then
    raise exception 'Seule la Direction peut modifier ou archiver une fiche staff' using errcode = '42501';
  end if;

  return new;
end
$$;

drop trigger if exists guard_owner_fields on public.records;
create trigger guard_owner_fields
  before update on public.records
  for each row execute function public.guard_owner_fields();

-- Vérification : doit renvoyer une ligne « guard_owner_fields »
select tgname from pg_trigger where tgname = 'guard_owner_fields';
