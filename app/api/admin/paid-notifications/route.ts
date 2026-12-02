import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { processPaidOrderNotifications } from "../../../../lib/payment/paidNotifications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function reply(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(request: Request) {
  try {
    const authorization = request.headers.get("authorization") || "";
    const match = /^Bearer\s+([^\s]+)$/i.exec(authorization);
    if (!match || match[1].length > 4096) {
      return reply({ error: "Unauthorized" }, 401);
    }

    const token = match[1];
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

    if (!url || !anonKey || !serviceKey) {
      return reply({ error: "Server configuration unavailable" }, 503);
    }

    // Evaluate the existing administrator check as the caller,
    // never as the elevated service-role client.
    const caller = createClient(url, anonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: userData, error: userError } = await caller.auth.getUser(token);
    if (userError || !userData.user) {
      return reply({ error: "Unauthorized" }, 401);
    }

    const { data: isAdmin, error: adminError } = await caller.rpc("is_pugpep_admin");
    if (adminError || isAdmin !== true) {
      return reply({ error: "Forbidden" }, 403);
    }

    const body = await request.json().catch(() => null);
    const orderId = typeof body?.orderId === "string" ? body.orderId.trim() : "";
    if (!UUID_RE.test(orderId)) {
      return reply({ error: "Invalid order ID" }, 400);
    }

    const db = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: order, error: orderError } = await db
      .from("orders")
      .select("id,status,deleted_at,closed_at,is_internal_order")
      .eq("id", orderId)
      .maybeSingle();

    if (orderError) {
      return reply({ error: "Unable to retrieve order" }, 500);
    }
    if (!order) return reply({ error: "Order not found" }, 404);

    if (String(order.status || "").trim().toLowerCase() !== "paid" ||
        order.deleted_at || order.closed_at || order.is_internal_order === true) {
      return reply({ error: "Order is not eligible for notification" }, 409);
    }

    // The processor requires an existing queue entry and rechecks paid
    // status before delivery. This route never updates payment status.
    const result = await processPaidOrderNotifications(db, orderId);
    return reply(result);
  } catch {
    console.error("Admin paid notification request failed.");
    return reply({ error: "Unable to process notification" }, 500);
  }
}
