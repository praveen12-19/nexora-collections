import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.47.10";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function jsonResponse(payload: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function getYesterdayIstDateString(nowUtcMs = Date.now()): string {
  const istNow = new Date(nowUtcMs + IST_OFFSET_MS);
  istNow.setUTCDate(istNow.getUTCDate() - 1);
  return istNow.toISOString().slice(0, 10);
}

function getTodayIstDateString(nowUtcMs = Date.now()): string {
  const istNow = new Date(nowUtcMs + IST_OFFSET_MS);
  return istNow.toISOString().slice(0, 10);
}

function formatReportDateDisplay(yyyyMmDd: string): string {
  const [year, month, day] = yyyyMmDd.split("-").map(Number);
  const utcMidday = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(utcMidday);
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { status: 200, headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

  if (!supabaseUrl || !supabaseServiceKey) {
    return jsonResponse({ error: "Server configuration missing." }, 500);
  }

  const serviceClient = createClient(supabaseUrl, supabaseServiceKey);

  try {
    // 1. Authenticate caller: either valid Cron Secret OR authenticated admin JWT
    const cronSecret = Deno.env.get("DAILY_REPORT_CRON_SECRET") ?? "";
    const providedCronSecret = req.headers.get("x-cron-secret")?.trim() ?? "";

    let isAuthorized = false;
    let triggerSource: "cron" | "admin" = "admin";

    if (cronSecret && providedCronSecret && constantTimeEqual(providedCronSecret, cronSecret)) {
      isAuthorized = true;
      triggerSource = "cron";
    } else {
      const authHeader = req.headers.get("Authorization");
      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return jsonResponse(
          { error: "Unauthorized: Administrator authentication or cron secret required." },
          401
        );
      }

      const token = authHeader.replace("Bearer ", "").trim();
      const authClient = createClient(supabaseUrl, supabaseAnonKey, {
        global: { headers: { Authorization: `Bearer ${token}` } },
      });

      const {
        data: { user },
        error: userError,
      } = await authClient.auth.getUser(token);

      if (userError || !user) {
        return jsonResponse({ error: "Unauthorized: Invalid or expired session." }, 401);
      }

      const { data: adminRecord, error: adminError } = await serviceClient
        .from("admin_users")
        .select("id")
        .eq("id", user.id)
        .maybeSingle();

      if (adminError || !adminRecord) {
        return jsonResponse(
          { error: "Forbidden: Account does not have administrator privileges." },
          403
        );
      }

      isAuthorized = true;
      triggerSource = "admin";
    }

    if (!isAuthorized) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }

    // 2. Parse optional request body (defaults to previous IST day for cron, or live today when requested by admin)
    let requestedDate: string | undefined;
    let mode: "daily" | "live" = "daily";
    try {
      const rawText = await req.text();
      if (rawText.trim()) {
        const body = JSON.parse(rawText);
        if (typeof body?.reportDate === "string" && body.reportDate.trim()) {
          requestedDate = body.reportDate.trim();
        }
        if (body?.mode === "live" && triggerSource === "admin") {
          mode = "live";
        }
      }
    } catch {
      return jsonResponse({ error: "Invalid JSON request body." }, 400);
    }

    if (requestedDate && !DATE_REGEX.test(requestedDate)) {
      return jsonResponse({ error: "Invalid reportDate format. Expected YYYY-MM-DD." }, 400);
    }

    const reportDate =
      requestedDate || (mode === "live" ? getTodayIstDateString() : getYesterdayIstDateString());

    // 3. Verify Telegram secrets are configured before claiming
    const telegramBotToken = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
    const telegramChatId = Deno.env.get("TELEGRAM_CHAT_ID") ?? "";

    if (!telegramBotToken || !telegramChatId) {
      return jsonResponse(
        {
          error:
            "Telegram credentials are not configured. Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in Supabase Edge Function secrets.",
        },
        500
      );
    }

    // 4. For automated/scheduled daily reports, atomically claim this report_date to prevent duplicates.
    //    For manual admin live sends (mode === "live"), send immediately without locking today's end-of-day cron report.
    if (mode === "daily") {
      const { data: claimRows, error: claimError } = await serviceClient.rpc("claim_daily_report", {
        p_report_date: reportDate,
      });

      if (claimError) {
        console.error("Failed to claim daily report:", claimError.message);
        return jsonResponse({ error: "Failed to acquire daily report lock." }, 500);
      }

      const claim = Array.isArray(claimRows) ? claimRows[0] : claimRows;
      if (!claim?.claimed) {
        return jsonResponse({
          success: true,
          alreadySent: claim?.current_status === "sent",
          inProgress: claim?.current_status === "pending",
          reportDate,
          sentAt: claim?.sent_at ?? null,
          message:
            claim?.current_status === "sent"
              ? `Daily report for ${formatReportDateDisplay(reportDate)} was already sent to Telegram.`
              : `Daily report for ${formatReportDateDisplay(reportDate)} is currently being processed.`,
        });
      }
    }

    // 5. Aggregate analytics for the IST calendar date [00:00:00, 24:00:00)
    const { data: statsRows, error: statsError } = await serviceClient.rpc(
      "get_daily_analytics_for_ist_date",
      { p_report_date: reportDate }
    );

    if (statsError) {
      const errMsg = `Analytics query failed: ${statsError.message}`;
      if (mode === "daily") {
        await serviceClient
          .from("daily_analytics_reports")
          .update({
            status: "failed",
            error_message: errMsg,
            updated_at: new Date().toISOString(),
          })
          .eq("report_date", reportDate);
      }

      return jsonResponse({ error: errMsg, reportDate }, 500);
    }

    const stats = Array.isArray(statsRows) ? statsRows[0] : statsRows;
    const totalVisits = Number(stats?.total_visits ?? 0);
    const uniqueVisitors = Number(stats?.unique_visitors ?? 0);
    const productViews = Number(stats?.product_views ?? 0);
    const affiliateClicks = Number(stats?.affiliate_clicks ?? 0);

    // 6. Format and send Telegram message
    const displayDate = formatReportDateDisplay(reportDate);
    const dateLabel = mode === "live" ? `${displayDate} (Live)` : displayDate;
    const telegramText = [
      "📊 Nexora Collection – Daily Report",
      `📅 Report Date: ${dateLabel}`,
      "",
      `👥 Total Visits: ${totalVisits}`,
      `🧑 Unique Visitors: ${uniqueVisitors}`,
      `👗 Product Views: ${productViews}`,
      `🔗 Affiliate Link Clicks: ${affiliateClicks}`,
    ].join("\n");

    const tgResponse = await fetch(
      `https://api.telegram.org/bot${telegramBotToken}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: telegramChatId,
          text: telegramText,
        }),
      }
    );

    const tgJson = await tgResponse.json().catch(() => null);

    if (!tgResponse.ok || !tgJson?.ok) {
      const tgError =
        tgJson?.description || `Telegram API returned HTTP ${tgResponse.status}`;
      console.error("Telegram API sendMessage failed:", tgError);

      if (mode === "daily") {
        await serviceClient
          .from("daily_analytics_reports")
          .update({
            total_visits: totalVisits,
            unique_visitors: uniqueVisitors,
            product_views: productViews,
            affiliate_clicks: affiliateClicks,
            status: "failed",
            error_message: tgError,
            updated_at: new Date().toISOString(),
          })
          .eq("report_date", reportDate);
      }

      return jsonResponse(
        {
          error: `Failed to send Telegram report: ${tgError}`,
          reportDate,
        },
        502
      );
    }

    // 7. Record successful delivery for scheduled daily reports
    const sentAt = new Date().toISOString();
    const telegramMessageId = tgJson?.result?.message_id ?? null;

    if (mode === "daily") {
      await serviceClient
        .from("daily_analytics_reports")
        .update({
          total_visits: totalVisits,
          unique_visitors: uniqueVisitors,
          product_views: productViews,
          affiliate_clicks: affiliateClicks,
          status: "sent",
          telegram_message_id: telegramMessageId,
          error_message: null,
          sent_at: sentAt,
          updated_at: sentAt,
        })
        .eq("report_date", reportDate);
    }

    return jsonResponse({
      success: true,
      alreadySent: false,
      triggerSource,
      mode,
      reportDate,
      displayDate,
      sentAt,
      metrics: {
        totalVisits,
        uniqueVisitors,
        productViews,
        affiliateClicks,
      },
      message:
        mode === "live"
          ? `Live report for ${displayDate} sent to Telegram successfully.`
          : `Daily report for ${displayDate} sent to Telegram successfully.`,
    });
  } catch (err: any) {
    console.error("send-daily-analytics-report error:", err?.message || err);
    return jsonResponse(
      { error: err?.message || "Unexpected error while sending daily report." },
      500
    );
  }
});
