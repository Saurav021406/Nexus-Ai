select cron.schedule(
  'nexus-monitoring-edge',
  '*/5 * * * *',
  $cron$
select net.http_post(
  url := rtrim(project.decrypted_secret, '/') || '/functions/v1/nexus-monitoring',
  headers := jsonb_build_object('x-nexus-cron-secret',
    (select decrypted_secret from vault.decrypted_secrets where name = 'nexus_monitoring_cron_secret')),
  timeout_milliseconds := 120000
)
from vault.decrypted_secrets as project
where project.name = 'nexus_monitoring_project_url';
  $cron$
);
