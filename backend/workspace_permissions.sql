-- Nexus AI accesses its application tables through the authenticated FastAPI server.
-- Run after provisioning the app tables. Data-source views are configured separately.
begin;

create table if not exists public.report_versions (
    id uuid primary key default gen_random_uuid(),
    dataset_id uuid not null,
    user_id uuid not null references auth.users(id) on delete cascade,
    version_number integer not null,
    content jsonb not null,
    approval_status text not null default 'pending'
        check (approval_status in ('pending', 'approved', 'rejected')),
    rejection_reason text,
    created_at timestamptz not null default now()
);

create index if not exists nexus_report_versions_owner_idx
    on public.report_versions (user_id, dataset_id, version_number desc);

do $$
declare
    relation_name text;
begin
    foreach relation_name in array array[
        'datasets', 'report_versions', 'document_chunks', 'approvals', 'workflow_runs', 'audit_logs',
        'monitoring_rules', 'monitoring_alerts'
    ]
    loop
        if to_regclass(format('public.%I', relation_name)) is not null then
            execute format('alter table public.%I enable row level security', relation_name);
            execute format('revoke all on public.%I from public, anon, authenticated', relation_name);
            execute format('grant select, insert, update, delete on public.%I to service_role', relation_name);
        end if;
    end loop;
end;
$$;

-- Even old permissive policies cannot grant access to files in this app-owned bucket.
update storage.buckets set public = false where id = 'datasets';
drop policy if exists nexus_datasets_backend_only on storage.objects;
create policy nexus_datasets_backend_only on storage.objects as restrictive
    for all to anon, authenticated
    using (bucket_id <> 'datasets')
    with check (bucket_id <> 'datasets');

commit;
