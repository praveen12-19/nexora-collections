import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.47.10";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const JITTER_TOLERANCE_MS = 2 * 60 * 1000;

interface IstInterval {
  reportDate: string;
  intervalKey: string;
  intervalLabel: string;
  startUtcIso: string;
  endUtcIso: string;
}

function jsonResponse(payload: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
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

/**
 * Resolves the completed 6-hour IST interval immediately preceding nowUtcMs:
 *   - 06:00 AM IST -> 12:00 AM – 6:00 AM IST (same date)
 *   - 12:00 PM IST -> 6:00 AM – 12:00 PM IST (same date)
 *   - 06:00 PM IST -> 12:00 PM – 6:00 PM IST (same date)
 *   - 12:00 AM IST -> 6:00 PM – 12:00 AM IST (previous date)
 */
function getPreviousSixHourIstInterval(nowUtcMs = Date.now()): IstInterval {
  const shiftedIst = new Date(nowUtcMs + IST_OFFSET_MS + JITTER_TOLERANCE_MS);
  const year = shiftedIst.getUTCFullYear();
  const month = shiftedIst.getUTCMonth();
  const day = shiftedIst.getUTCDate();
  const slotEndHour = Math.floor(shiftedIst.getUTCHours() / 6) * 6;

  const endUtcMs = Date.UTC(year, month, day, slotEndHour, 0, 0) - IST_OFFSET_MS;
  const startUtcMs = endUtcMs - SIX_HOURS_MS;
  const startIst = new Date(startUtcMs + IST_OFFSET_MS);

  const reportDate = startIst.toISOString().slice(0, 10);
  const startHour = startIst.getUTCHours();

  let slotSuffix = "00-06";
  let intervalLabel = "12:00 AM – 6:00 AM IST";

  if (startHour === 6) {
    slotSuffix = "06-12";
    intervalLabel = "6:00 AM – 12:00 PM IST";
  } else if (startHour === 12) {
    slotSuffix = "12-18";
    intervalLabel = "12:00 PM – 6:00 PM IST";
  } else if (startHour === 18) {
    slotSuffix = "18-24";
    intervalLabel = "6:00 PM – 12:00 AM IST";
  }

  return {
    reportDate,
    intervalKey: `${reportDate}|${slotSuffix}`,
    intervalLabel,
    startUtcIso: new Date(startUtcMs).toISOString(),
    endUtcIso: new Date(endUtcMs).toISOString(),
  };
}

/**
 * Resolves the current IST calendar day bounds [00:00:00 IST, 24:00:00 IST) for manual live sends.
 */
function getTodayLiveIstInterval(nowUtcMs = Date.now()): IstInterval {
  const istNow = new Date(nowUtcMs + IST_OFFSET_MS);
  const year = istNow.getUTCFullYear();
  const month = istNow.getUTCMonth();
  const day = istNow.getUTCDate();

  const startUtcMs = Date.UTC(year, month, day, 0, 0, 0) - IST_OFFSET_MS;
  const endUtcMs = startUtcMs + 24 * 60 * 60 * 1000;
  const reportDate = istNow.toISOString().slice(0, 10);

  return {
    reportDate,
    intervalKey: `${reportDate}|live`,
    intervalLabel: "Today (Live)",
    startUtcIso: new Date(startUtcMs).toISOString(),
    endUtcIso: new Date(endUtcMs).toISOString(),
  };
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

    // 2. Determine reporting mode ('interval' for 6-hour scheduled reports, 'live' for manual admin test button)
    let mode: "interval" | "live" = "interval";
    try {
      const rawText = await req.text();
      if (rawText.trim()) {
        const body = JSON.parse(rawText);
        if (body?.mode === "live" && triggerSource === "admin") {
          mode = "live";
        }
      }
    } catch {
      return jsonResponse({ error: "Invalid JSON request body." }, 400);
    }

    const interval =
      mode === "live" ? getTodayLiveIstInterval() : getPreviousSixHourIstInterval();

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

    // 4. For scheduled 6-hour interval reports, atomically claim interval_key to prevent duplicates
    if (mode === "interval") {
      const { data: claimRows, error: claimError } = await serviceClient.rpc(
        "claim_analytics_report_interval",
        {
          p_report_date: interval.reportDate,
          p_interval_key: interval.intervalKey,
          p_interval_start: interval.startUtcIso,
          p_interval_end: interval.endUtcIso,
        }
      );

      if (claimError) {
        console.error("Failed to claim interval report:", claimError.message);
        return jsonResponse({ error: "Failed to acquire interval report lock." }, 500);
      }

      const claim = Array.isArray(claimRows) ? claimRows[0] : claimRows;
      if (!claim?.claimed) {
        return jsonResponse({
          success: true,
          alreadySent: claim?.current_status === "sent",
          inProgress: claim?.current_status === "pending",
          reportDate: interval.reportDate,
          intervalKey: interval.intervalKey,
          intervalLabel: interval.intervalLabel,
          sentAt: claim?.sent_at ?? null,
          message:
            claim?.current_status === "sent"
              ? `Report for ${formatReportDateDisplay(interval.reportDate)} (${interval.intervalLabel}) was already sent to Telegram.`
              : `Report for ${formatReportDateDisplay(interval.reportDate)} (${interval.intervalLabel}) is currently being processed.`,
        });
      }
    }

    // 5. Aggregate analytics strictly for the [startUtcIso, endUtcIso) interval
    const { data: statsRows, error: statsError } = await serviceClient.rpc(
      "get_analytics_for_ist_interval",
      {
        p_start_utc: interval.startUtcIso,
        p_end_utc: interval.endUtcIso,
      }
    );

    if (statsError) {
      const errMsg = `Analytics query failed: ${statsError.message}`;
      if (mode === "interval") {
        await serviceClient
          .from("daily_analytics_reports")
          .update({
            status: "failed",
            error_message: errMsg,
            updated_at: new Date().toISOString(),
          })
          .eq("interval_key", interval.intervalKey);
      }

      return jsonResponse({ error: errMsg, intervalKey: interval.intervalKey }, 500);
    }

    const stats = Array.isArray(statsRows) ? statsRows[0] : statsRows;
    const totalVisits = Number(stats?.total_visits ?? 0);
    const uniqueVisitors = Number(stats?.unique_visitors ?? 0);
    const productViews = Number(stats?.product_views ?? 0);
    const affiliateClicks = Number(stats?.affiliate_clicks ?? 0);

    // 6. Format and send Telegram message preserving existing styling
    const displayDate = formatReportDateDisplay(interval.reportDate);
    const reportTitle =
      mode === "live"
        ? "📊 Nexora Collection – Live Report"
        : "📊 Nexora Collection – 6-Hour Report";

    const telegramText = [
      reportTitle,
      `📅 Report Date: ${displayDate}`,
      `🕒 Interval: ${interval.intervalLabel}`,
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

      if (mode === "interval") {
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
          .eq("interval_key", interval.intervalKey);
      }

      return jsonResponse(
        {
          error: `Failed to send Telegram report: ${tgError}`,
          intervalKey: interval.intervalKey,
        },
        502
      );
    }

    // 7. Record successful delivery for scheduled interval reports
    const sentAt = new Date().toISOString();
    const telegramMessageId = tgJson?.result?.message_id ?? null;

    if (mode === "interval") {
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
        .eq("interval_key", interval.intervalKey);
    }

    return jsonResponse({
      success: true,
      alreadySent: false,
      triggerSource,
      mode,
      reportDate: interval.reportDate,
      displayDate,
      intervalKey: interval.intervalKey,
      intervalLabel: interval.intervalLabel,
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
          : `6-hour report for ${displayDate} (${interval.intervalLabel}) sent to Telegram successfully.`,
    });
  } catch (err: any) {
    console.error("send-daily-analytics-report error:", err?.message || err);
    return jsonResponse(
      { error: err?.message || "Unexpected error while sending report." },
      500
    );
  }
});
