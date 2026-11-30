-- Application data is served through the authenticated backend.
do $$
declare
    relation_name text;
    dataset_owner_fk text;
    backend_function record;
begin
    foreach relation_name in array array[
        'datasets', 'report_versions', 'document_chunks', 'approvals', 'workflow_runs',
        'audit_logs', 'monitoring_rules', 'monitoring_alerts'
    ] loop
        if to_regclass(format('public.%I', relation_name)) is not null then
            execute format('alter table public.%I enable row level security', relation_name);
            execute format('revoke all on public.%I from public, anon, authenticated', relation_name);
            execute format('grant select, insert, update, delete on public.%I to service_role', relation_name);
        end if;
    end loop;

    for backend_function in
        select p.proname, pg_get_function_identity_arguments(p.oid) as arguments
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname in (
            'match_document_chunks_vector', 'match_document_chunks_keyword', 'record_monitoring_evaluation'
        )
    loop
        execute format('revoke execute on function public.%I(%s) from public, anon, authenticated', backend_function.proname, backend_function.arguments);
        execute format('grant execute on function public.%I(%s) to service_role', backend_function.proname, backend_function.arguments);
    end loop;

    -- Ensure Auth deletion also removes owned rows that had no cascading foreign key.
    if to_regclass('public.datasets') is not null then
        select conname into dataset_owner_fk from pg_constraint
        where conrelid = 'public.datasets'::regclass and confrelid = 'auth.users'::regclass
          and contype = 'f' and confdeltype <> 'c'
          and conkey = array[(select attnum from pg_attribute where attrelid = 'public.datasets'::regclass and attname = 'user_id')];
        if dataset_owner_fk is not null then
            execute format('alter table public.datasets drop constraint %I', dataset_owner_fk);
        end if;
    end if;

    foreach relation_name in array array['datasets', 'approvals', 'document_chunks', 'workflow_runs'] loop
        if to_regclass(format('public.%I', relation_name)) is not null and not exists (
            select 1 from pg_constraint c
            where c.conrelid = to_regclass(format('public.%I', relation_name))
              and c.confrelid = 'auth.users'::regclass and c.contype = 'f' and c.confdeltype = 'c'
              and c.conkey = array[(select attnum from pg_attribute where attrelid = c.conrelid and attname = 'user_id')]
        ) then
            execute format('alter table public.%I add constraint %I foreign key (user_id) references auth.users(id) on delete cascade not valid', relation_name, 'nexus_' || relation_name || '_owner_fk');
            execute format('create index if not exists %I on public.%I (user_id)', 'nexus_' || relation_name || '_owner_idx', relation_name);
        end if;
    end loop;
end $$;

update storage.buckets set public = false where id = 'datasets' and public;
drop policy if exists nexus_datasets_backend_only on storage.objects;
create policy nexus_datasets_backend_only on storage.objects as restrictive
    for all to anon, authenticated
    using (bucket_id <> 'datasets') with check (bucket_id <> 'datasets');

-- First-party event counts. Store a label and timestamp, with no account identifiers or raw errors.
create table if not exists public.app_events (
    id bigint generated always as identity primary key,
    kind text not null check (kind in ('view', 'client_error', 'server_error')),
    area text not null check (area ~ '^[a-z][a-z0-9_-]{0,47}$'),
    created_at timestamptz not null default now()
);
create index if not exists app_events_created_at_idx on public.app_events (created_at desc);
alter table public.app_events enable row level security;
revoke all on public.app_events from public, anon, authenticated;
grant select, insert, delete on public.app_events to service_role;

create or replace function public.nexus_telemetry_summary()
returns table (kind text, area text, events bigint, last_seen timestamptz)
language sql stable security invoker set search_path = '' as $$
    select e.kind, e.area, count(*), max(e.created_at)
    from public.app_events e
    where e.created_at > now() - interval '7 days'
    group by e.kind, e.area
    order by count(*) desc, e.kind, e.area;
$$;
revoke execute on function public.nexus_telemetry_summary() from public, anon, authenticated;
grant execute on function public.nexus_telemetry_summary() to service_role;

-- The backend refuses to touch uploads until the account-deletion schema is installed.
create or replace function public.nexus_account_deletion_ready()
returns boolean language sql stable security invoker set search_path = '' as $$
    select to_regclass('public.datasets') is not null and not exists (
        select 1 from (values ('datasets'), ('approvals'), ('document_chunks'), ('workflow_runs'),
                              ('report_versions'), ('audit_logs'), ('monitoring_rules'), ('monitoring_alerts')) as tables(name)
        where to_regclass(format('public.%I', tables.name)) is not null and not exists (
            select 1 from pg_constraint c
            where c.conrelid = to_regclass(format('public.%I', tables.name))
              and c.confrelid = 'auth.users'::regclass and c.contype = 'f' and c.confdeltype = 'c'
              and c.conkey = array[(select attnum from pg_attribute where attrelid = c.conrelid and attname = 'user_id')]
        )
    );
$$;
revoke execute on function public.nexus_account_deletion_ready() from public, anon, authenticated;
grant execute on function public.nexus_account_deletion_ready() to service_role;
