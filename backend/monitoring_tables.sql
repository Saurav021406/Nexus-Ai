-- Live KPI monitoring persistence. Run this once in the Supabase SQL Editor.

create table if not exists monitoring_rules (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id) on delete cascade,
    name text not null,
    source_table text not null,
    metric_column text not null,
    comparison text not null check (comparison in ('above', 'below')),
    threshold double precision not null,
    last_value double precision,
    last_checked_at timestamptz,
    email_enabled boolean not null default false,
    is_triggered boolean not null default false,
    is_active boolean not null default true,
    created_at timestamptz not null default now()
);

create index if not exists monitoring_rules_active_idx
    on monitoring_rules (is_active, last_checked_at);
create index if not exists monitoring_rules_user_idx
    on monitoring_rules (user_id, created_at desc);

create table if not exists monitoring_alerts (
    id uuid primary key default gen_random_uuid(),
    rule_id uuid not null references monitoring_rules(id) on delete cascade,
    user_id uuid not null references auth.users(id) on delete cascade,
    rule_name text not null,
    metric_value double precision not null,
    threshold double precision not null,
    comparison text not null check (comparison in ('above', 'below')),
    message text not null,
    email_status text not null default 'not_requested'
        check (email_status in ('not_requested', 'pending', 'sent', 'failed')),
    created_at timestamptz not null default now(),
    acknowledged_at timestamptz
);

alter table monitoring_rules
    add column if not exists email_enabled boolean not null default false;
alter table monitoring_alerts
    add column if not exists email_status text not null default 'not_requested';

create index if not exists monitoring_alerts_user_idx
    on monitoring_alerts (user_id, created_at desc);

alter table monitoring_rules enable row level security;
alter table monitoring_alerts enable row level security;

drop policy if exists "Users manage their own monitoring rules" on monitoring_rules;
drop policy if exists "Users manage their own monitoring alerts" on monitoring_alerts;
revoke insert, update, delete, truncate on public.monitoring_rules, public.monitoring_alerts from anon, authenticated;

-- Save the evaluation and a new threshold-crossing alert in one transaction.
-- Serialization at the rule row makes concurrent workers safe.
create or replace function public.record_monitoring_evaluation(
    p_rule_id uuid, p_user_id uuid, p_value double precision, p_checked_at timestamptz
) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
    rule public.monitoring_rules%rowtype;
    alert public.monitoring_alerts%rowtype;
    triggered boolean;
begin
    select * into rule from public.monitoring_rules
        where id = p_rule_id and user_id = p_user_id and is_active
        for update;
    if not found then
        return null;
    end if;
    if rule.last_checked_at >= p_checked_at then
        return jsonb_build_object('rule', to_jsonb(rule), 'alert', null);
    end if;

    triggered := case rule.comparison when 'above' then p_value >= rule.threshold
        else p_value <= rule.threshold end;
    if triggered and not rule.is_triggered then
        insert into public.monitoring_alerts (
            rule_id, user_id, rule_name, metric_value, threshold, comparison, message, email_status
        ) values (
            rule.id, rule.user_id, rule.name, p_value, rule.threshold, rule.comparison,
            format('%s: value %s is %s the threshold %s.', rule.name, p_value,
                case rule.comparison when 'above' then 'at or above' else 'at or below' end,
                rule.threshold),
            case when rule.email_enabled then 'pending' else 'not_requested' end
        ) returning * into alert;
    end if;

    update public.monitoring_rules set last_value = p_value,
        last_checked_at = p_checked_at, is_triggered = triggered
        where id = rule.id returning * into rule;
    return jsonb_build_object('rule', to_jsonb(rule), 'alert',
        case when alert.id is not null then to_jsonb(alert) else null end);
end;
$$;

revoke execute on function public.record_monitoring_evaluation(uuid, uuid, double precision, timestamptz)
    from public, anon, authenticated;
grant execute on function public.record_monitoring_evaluation(uuid, uuid, double precision, timestamptz)
    to service_role;
