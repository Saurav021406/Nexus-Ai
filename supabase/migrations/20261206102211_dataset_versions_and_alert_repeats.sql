begin;

alter table public.datasets
    add column if not exists version_family_id uuid,
    add column if not exists parent_version_id uuid references public.datasets(id) on delete set null;
create index if not exists datasets_version_family_idx
    on public.datasets (user_id, version_family_id, created_at)
    where version_family_id is not null;

alter table public.monitoring_rules
    add column if not exists repeat_minutes integer not null default 0
        check (repeat_minutes = 0 or repeat_minutes between 15 and 10080),
    add column if not exists last_alert_at timestamptz,
    add column if not exists analysis_dataset_id uuid references public.datasets(id) on delete set null;
alter table public.monitoring_alerts
    add column if not exists is_repeat boolean not null default false;

update public.monitoring_rules as rules
set last_alert_at = latest.sent_at
from (select rule_id, max(created_at) as sent_at from public.monitoring_alerts group by rule_id) as latest
where rules.id = latest.rule_id and rules.last_alert_at is null;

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
    repeat_due boolean;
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
    repeat_due := rule.repeat_minutes > 0 and (
        rule.last_alert_at is null or
        p_checked_at >= rule.last_alert_at + make_interval(mins => rule.repeat_minutes)
    );

    if triggered and (not rule.is_triggered or repeat_due) then
        insert into public.monitoring_alerts (
            rule_id, user_id, rule_name, metric_value, threshold, comparison, message,
            email_status, created_at, is_repeat
        ) values (
            rule.id, rule.user_id, rule.name, p_value, rule.threshold, rule.comparison,
            format('%s: value %s is %s the threshold %s.', rule.name, p_value,
                case rule.comparison when 'above' then 'at or above' else 'at or below' end,
                rule.threshold),
            case when rule.email_enabled then 'pending' else 'not_requested' end,
            p_checked_at, rule.is_triggered
        ) returning * into alert;
    end if;

    update public.monitoring_rules set last_value = p_value,
        last_checked_at = p_checked_at, is_triggered = triggered,
        last_alert_at = case when alert.id is null then rule.last_alert_at else p_checked_at end
        where id = rule.id returning * into rule;
    return jsonb_build_object('rule', to_jsonb(rule), 'alert',
        case when alert.id is not null then to_jsonb(alert) else null end);
end;
$$;

revoke execute on function public.record_monitoring_evaluation(uuid, uuid, double precision, timestamptz)
    from public, anon, authenticated;
grant execute on function public.record_monitoring_evaluation(uuid, uuid, double precision, timestamptz)
    to service_role;

commit;
