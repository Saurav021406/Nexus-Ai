create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'nexus_monitoring_cron_secret') then
    perform vault.create_secret(
      replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
      'nexus_monitoring_cron_secret', 'Authenticates the Nexus AI scheduled monitoring worker'
    );
  end if;
end $$;

create or replace function public.nexus_monitoring_cron_authorized(candidate text)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from vault.decrypted_secrets where name = 'nexus_monitoring_cron_secret'
      and decrypted_secret = candidate
  );
$$;

revoke execute on function public.nexus_monitoring_cron_authorized(text) from public, anon, authenticated;
grant execute on function public.nexus_monitoring_cron_authorized(text) to service_role;
