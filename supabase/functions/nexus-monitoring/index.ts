import nodemailer from "npm:nodemailer@11.4.1";

const project = Deno.env.get("SUPABASE_URL")!;
const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const sender = "welcometonexusai@gmail.com";
const identifier = /^[a-zA-Z_][a-zA-Z_0-9]{0,62}$/;

async function api(path: string, options: RequestInit = {}) {
  const response = await fetch(project + path, {
    ...options,
    signal: AbortSignal.timeout(10000),
    headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json", ...options.headers },
  });
  if (!response.ok) throw new Error("Supabase request failed (" + response.status + ")");
  return response.status === 204 ? null : await response.json();
}

function rpc(name: string, parameters: object) {
  return api("/rest/v1/rpc/" + name, { method: "POST", body: JSON.stringify(parameters) });
}

type Rule = { id: string; user_id: string; source_table: string; metric_column: string };
type Alert = { id: string; user_id: string; rule_name: string; message: string; email_status: string };

async function evaluate(rule: Rule, mail: ReturnType<typeof nodemailer.createTransport>) {
  const { source_table, metric_column, user_id } = rule;
  if (!identifier.test(source_table) || !identifier.test(metric_column)) throw new Error("Invalid source");
  const query = new URLSearchParams({ select: metric_column, user_id: "eq." + user_id, limit: "2" });
  const rows = await api("/rest/v1/" + source_table + "?" + query);
  const value = rows[0]?.[metric_column];
  if (rows.length !== 1 || !["number", "string"].includes(typeof value) ||
      String(value).trim() === "" || !Number.isFinite(Number(value))) throw new Error("Expected one finite numeric KPI");
  const result = await rpc("record_monitoring_evaluation", {
    p_rule_id: rule.id, p_user_id: user_id, p_value: Number(value), p_checked_at: new Date().toISOString(),
  });
  const alert: Alert | undefined = result?.alert;
  if (alert?.email_status !== "pending") return false;
  let emailStatus = "failed";
  try {
    const user = await api("/auth/v1/admin/users/" + user_id);
    if (!user.email) throw new Error("No recipient");
    const message = await mail.sendMail({
      from: { name: "Nexus AI", address: sender }, to: { name: "", address: user.email },
      subject: "Nexus AI alert: " + alert.rule_name, text: alert.message,
      messageId: "<nexus-monitor-" + alert.id + "@gmail.com>",
    });
    if (message.accepted.length !== 1) throw new Error("Recipient not accepted");
    emailStatus = "sent";
  } finally {
    await api("/rest/v1/monitoring_alerts?id=eq." + alert.id + "&user_id=eq." + user_id, {
      method: "PATCH", body: JSON.stringify({ email_status: emailStatus }),
    });
  }
  return true;
}

Deno.serve(async (request) => {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const token = request.headers.get("x-nexus-cron-secret") ?? "";
  if (!/^[a-f0-9]{64}$/.test(token)) return new Response(null, { status: 401 });
  try {
    if (!await rpc("nexus_monitoring_cron_authorized", { candidate: token })) {
      return new Response(null, { status: 401 });
    }
    const password = Deno.env.get("NEXUS_SMTP_PASSWORD");
    if (!password) return Response.json({ error: "Mail is not configured" }, { status: 503 });
    const mail = nodemailer.createTransport({
      host: "smtp.gmail.com", port: 465, secure: true, auth: { user: sender, pass: password },
      connectionTimeout: 9000, greetingTimeout: 9000, socketTimeout: 12000,
    });
    if (new URL(request.url).searchParams.get("check") === "smtp") {
      await mail.verify();
      return Response.json({ smtp: "ready" });
    }
    const rules: Rule[] = await api("/rest/v1/monitoring_rules?is_active=eq.true&select=id,user_id,source_table,metric_column&order=last_checked_at.asc.nullsfirst,id&limit=50");
    let sent = 0;
    let failed = 0;
    for (let offset = 0; offset < rules.length; offset += 10) {
      const batch = await Promise.allSettled(rules.slice(offset, offset + 10).map((rule) => evaluate(rule, mail)));
      for (const result of batch) {
        if (result.status === "rejected") failed++;
        else if (result.value) sent++;
      }
    }
    return Response.json({ checked: rules.length, sent, failed }, { status: failed ? 503 : 200 });
  } catch {
    return Response.json({ error: "Monitoring cycle failed" }, { status: 503 });
  }
});
