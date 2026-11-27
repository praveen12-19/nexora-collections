import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.47.10";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const ALLOWED_EVENTS = new Set(["page_view", "product_view", "product_click", "affiliate_click"]);
const ID_REGEX = /^[a-zA-Z0-9_\-.:]{8,100}$/;
const PRODUCT_ID_REGEX = /^[a-zA-Z0-9_\-]{1,60}$/;

// In-memory sliding window rate limiter: max 40 requests per 10-second window per client
const rateLimitMap = new Map<string, number[]>();
const RATE_LIMIT_WINDOW_MS = 10_000;
const MAX_REQUESTS_PER_WINDOW = 40;

function isRateLimited(clientKey: string): boolean {
  const now = Date.now();
  const timestamps = rateLimitMap.get(clientKey) || [];
  const validTimestamps = timestamps.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);

  if (validTimestamps.length >= MAX_REQUESTS_PER_WINDOW) {
    return true;
  }

  validTimestamps.push(now);
  rateLimitMap.set(clientKey, validTimestamps);

  // Periodic cleanup if map grows too large
  if (rateLimitMap.size > 2000) {
    for (const [key, times] of rateLimitMap.entries()) {
      if (times.every((t) => now - t >= RATE_LIMIT_WINDOW_MS)) {
        rateLimitMap.delete(key);
      }
    }
  }

  return false;
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", {
      status: 200,
      headers: corsHeaders,
    });
  }

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    // 1. Strict payload size check (< 2 KB)
    const contentLength = req.headers.get("content-length");
    if (contentLength && parseInt(contentLength, 10) > 2048) {
      return new Response(JSON.stringify({ error: "Payload too large" }), {
        status: 413,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const clientIp = req.headers.get("x-forwarded-for") || req.headers.get("cf-connecting-ip") || "unknown";

    const body = await req.json();
    const { visitor_id, session_id, product_id, event_type } = body;

    // 2. Validate event_type
    if (!event_type || typeof event_type !== "string" || !ALLOWED_EVENTS.has(event_type)) {
      return new Response(JSON.stringify({ error: "Invalid event_type" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 3. Validate visitor_id & session_id
    if (!visitor_id || typeof visitor_id !== "string" || !ID_REGEX.test(visitor_id)) {
      return new Response(JSON.stringify({ error: "Invalid visitor_id format" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (!session_id || typeof session_id !== "string" || !ID_REGEX.test(session_id)) {
      return new Response(JSON.stringify({ error: "Invalid session_id format" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 4. Rate limiting check per visitor / IP
    const rateLimitKey = `${clientIp}_${visitor_id}`;
    if (isRateLimited(rateLimitKey)) {
      return new Response(JSON.stringify({ error: "Too many requests. Please slow down." }), {
        status: 429,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 5. Validate optional product_id
    let sanitizedProductId: string | null = null;
    if (product_id !== undefined && product_id !== null && product_id !== "") {
      const pStr = String(product_id).trim();
      if (!PRODUCT_ID_REGEX.test(pStr)) {
        return new Response(JSON.stringify({ error: "Invalid product_id format" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      sanitizedProductId = pStr;
    }

    // 6. Connect Supabase using server-side service role key
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

    if (!supabaseUrl || !supabaseServiceKey) {
      return new Response(JSON.stringify({ error: "Server configuration missing" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // Record session if not exists
    await supabase.from("visitor_sessions").upsert(
      { id: session_id, visitor_id, last_activity_at: new Date().toISOString() },
      { onConflict: "id", ignoreDuplicates: true }
    );

    // Record analytics event
    const { error: insertError } = await supabase.from("analytics_events").insert({
      visitor_id,
      session_id,
      product_id: sanitizedProductId,
      event_type,
    });

    if (insertError) {
      console.error("Database insert error:", insertError.message);
      return new Response(JSON.stringify({ error: "Failed to record event" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("Edge Function error:", error.message);
    return new Response(JSON.stringify({ error: "Invalid request" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
