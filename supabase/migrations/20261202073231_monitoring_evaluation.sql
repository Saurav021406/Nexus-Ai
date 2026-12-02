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
