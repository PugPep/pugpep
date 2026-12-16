import type { SupabaseClient } from "@supabase/supabase-js";
import { sendSms } from "../sendSms";

const QUEUE_TABLE = "pugpep_paid_notifications";

const EMAILJS_URL =
  "https://api.emailjs.com/api/v1.0/email/send";

const CONFIRMATION_TEMPLATE_ID =
  "template_xz4gtk9";

const LEASE_MS = 10 * 60 * 1000;
const MIN_RETRY_MS = 15 * 60 * 1000;
const MAX_RETRY_MS = 24 * 60 * 60 * 1000;

type Channel = "email" | "sms";

type NotificationStatus =
  | "sent"
  | "already_sent"
  | "skipped"
  | "deferred"
  | "failed"
  | "disabled";

type QueueRow = {
  order_id: string;

  email_sent_at: string | null;
  email_attempts: number;
  email_last_error: string | null;
  email_lease_until: string | null;
  email_next_attempt_at: string;

  sms_sent_at: string | null;
  sms_attempts: number;
  sms_last_error: string | null;
  sms_lease_until: string | null;
  sms_next_attempt_at: string;
};

type PaidOrder = {
  id: string;
  order_number: string;
  status: string | null;

  customer_name: string | null;
  customer_email: string | null;
  customer_phone: string | null;

  organization: string | null;

  shipping_collected: number | string | null;
  sales_tax_amount: number | string | null;

  promo_code: string | null;
  promo_discount: number | string | null;
  reward_discount: number | string | null;

  total: number | string | null;

  sms_consent: boolean | null;
  is_internal_order: boolean | null;

  deleted_at: string | null;
  closed_at: string | null;
};

type OrderItem = {
  product_name: string | null;
  dosage: string | null;
  quantity: number | null;
  line_revenue: number | string | null;
  price: number | string | null;
};

type NotificationDependencies = {
  sendEmailFn?: (
    payload: Record<string, unknown>
  ) => Promise<void>;

  sendSmsFn?: (
    phone: string,
    message: string
  ) => Promise<unknown>;
};

type Claim = {
  orderId: string;
  channel: Channel;
  leaseUntil: string;
  attempts: number;
};

function notificationsEnabled(): boolean {
  return (
    process.env.PAID_NOTIFICATIONS_ENABLED === "true"
  );
}

function smsNotificationsEnabled(): boolean {
  return process.env.SMS_NOTIFICATIONS_ENABLED === "true";
}

// Only explicitly constructed, non-sensitive diagnostic messages are persisted.
class NotificationDiagnostic extends Error {}

function safeDatabaseCode(code: unknown): string {
  return typeof code === "string" && /^(?:[A-Z0-9]{5}|PGRST[0-9]{3})$/.test(code)
    ? code : "unknown";
}

function money(value: unknown): string {
  const amount = Number(value ?? 0);

  return Number.isFinite(amount)
    ? amount.toFixed(2)
    : "0.00";
}

function isEligible(order: PaidOrder): boolean {
  return (
    String(order.status || "")
      .trim()
      .toLowerCase() === "paid" &&
    !order.deleted_at &&
    !order.closed_at &&
    order.is_internal_order !== true
  );
}

function retryDelay(attempts: number): number {
  return Math.min(
    MIN_RETRY_MS *
      Math.pow(2, Math.min(Math.max(attempts - 1, 0), 10)),
    MAX_RETRY_MS
  );
}

/*
 * Retrieve the authoritative saved order.
 */
async function loadOrder(
  db: SupabaseClient,
  orderId: string
): Promise<PaidOrder | null> {
  const { data, error } = await db
    .from("orders")
    .select(
      `
        id,
        order_number,
        status,
        customer_name,
        customer_email,
        customer_phone,
        organization,
        shipping_collected,
        sales_tax_amount,
        promo_code,
        promo_discount,
        reward_discount,
        total,
        sms_consent,
        is_internal_order,
        deleted_at,
        closed_at
      `
    )
    .eq("id", orderId)
    .maybeSingle();

  if (error) {
    throw new NotificationDiagnostic(`Unable to retrieve paid order (database code ${safeDatabaseCode(error.code)}).`);
  }

  return data as PaidOrder | null;
}

/*
 * Claim a notification before attempting delivery.
 *
 * Conditional database updates prevent two concurrent
 * requests from claiming the same notification.
 */
async function claimNotification(
  db: SupabaseClient,
  orderId: string,
  channel: Channel
): Promise<Claim | NotificationStatus> {
  const sentColumn = `${channel}_sent_at` as const;
  const attemptsColumn = `${channel}_attempts` as const;
  const leaseColumn = `${channel}_lease_until` as const;
  const nextAttemptColumn =
    `${channel}_next_attempt_at` as const;

  const { data, error } = await db
    .from(QUEUE_TABLE)
    .select("*")
    .eq("order_id", orderId)
    .maybeSingle();

  if (error) {
    throw new Error("Unable to retrieve notification queue.");
  }

  if (!data) {
    return "deferred";
  }

  const row = data as QueueRow;

  if (row[sentColumn]) {
    return "already_sent";
  }

  if (row[nextAttemptColumn] === "infinity") {
    return "skipped";
  }

  const now = new Date();
  const nowIso = now.toISOString();

  const leaseUntil = new Date(
    now.getTime() + LEASE_MS
  ).toISOString();

  const attempts = row[attemptsColumn] + 1;

  const { data: claimed, error: claimError } =
    await db
      .from(QUEUE_TABLE)
      .update({
        [attemptsColumn]: attempts,
        [leaseColumn]: leaseUntil,
        updated_at: nowIso,
      })
      .eq("order_id", orderId)
      .eq(attemptsColumn, row[attemptsColumn])
      .is(sentColumn, null)
      .lte(nextAttemptColumn, nowIso)
      .or(
        `${leaseColumn}.is.null,${leaseColumn}.lt.${nowIso}`
      )
      .select("order_id")
      .maybeSingle();

  if (claimError) {
    throw new Error("Unable to claim notification.");
  }

  if (!claimed) {
    return "deferred";
  }

  return {
    orderId,
    channel,
    leaseUntil,
    attempts,
  };
}

/*
 * Record the outcome of a notification attempt.
 *
 * The lease comparison prevents an expired worker
 * from overwriting a newer worker's result.
 */
async function finishNotification(
  db: SupabaseClient,
  claim: Claim,
  outcome: "sent" | "failed" | "skipped" | "deferred",
  reason: string | null = null
): Promise<void> {
  const channel = claim.channel;

  const sentColumn = `${channel}_sent_at` as const;
  const leaseColumn = `${channel}_lease_until` as const;
  const errorColumn = `${channel}_last_error` as const;
  const nextAttemptColumn =
    `${channel}_next_attempt_at` as const;

  const now = new Date();

  const update: Record<string, unknown> = {
    [leaseColumn]: null,
    [errorColumn]: reason,
    updated_at: now.toISOString(),
  };

  if (outcome === "sent") {
    update[sentColumn] = now.toISOString();
    update[errorColumn] = null;
  } else if (outcome === "skipped") {
    update[nextAttemptColumn] = "infinity";
  } else {
    const delay =
      outcome === "deferred"
        ? MIN_RETRY_MS
        : retryDelay(claim.attempts);

    update[nextAttemptColumn] = new Date(
      now.getTime() + delay
    ).toISOString();
  }

  const { data, error } = await db
    .from(QUEUE_TABLE)
    .update(update)
    .eq("order_id", claim.orderId)
    .eq(leaseColumn, claim.leaseUntil)
    .is(sentColumn, null)
    .select("order_id")
    .maybeSingle();

  if (error || !data) {
    throw new Error(
      "Unable to record notification outcome."
    );
  }
}

/*
 * Send EmailJS confirmation from the server.
 *
 * Private credentials must never be exposed
 * to the customer's browser.
 */
async function defaultSendEmail(
  payload: Record<string, unknown>
): Promise<void> {
  const response = await fetch(EMAILJS_URL, {
    method: "POST",

    headers: {
      "Content-Type": "application/json",
    },

    body: JSON.stringify(payload),

    cache: "no-store",

    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    throw new NotificationDiagnostic(`EmailJS returned HTTP ${response.status}.`);
  }
}

/*
 * Construct the existing PugPep confirmation email
 * using the historical order-item snapshots.
 */
async function sendPaidOrderEmail(
  db: SupabaseClient,
  order: PaidOrder,
  deps: NotificationDependencies
): Promise<void> {
  const privateKey =
    process.env.EMAILJS_PRIVATE_KEY?.trim();

  const serviceId = (
    process.env.EMAILJS_SERVICE_ID ||
    process.env.NEXT_PUBLIC_EMAILJS_SERVICE_ID ||
    ""
  ).trim();

  const publicKey = (
    process.env.EMAILJS_PUBLIC_KEY ||
    process.env.NEXT_PUBLIC_EMAILJS_PUBLIC_KEY ||
    ""
  ).trim();

  const missing = [
    !privateKey && "EMAILJS_PRIVATE_KEY",
    !serviceId && "EMAILJS_SERVICE_ID (or NEXT_PUBLIC_EMAILJS_SERVICE_ID)",
    !publicKey && "EMAILJS_PUBLIC_KEY (or NEXT_PUBLIC_EMAILJS_PUBLIC_KEY)",
  ].filter(Boolean);
  if (missing.length) {
    throw new NotificationDiagnostic(`Missing EmailJS configuration: ${missing.join(", ")}.`);
  }

  if (!order.customer_email?.trim()) {
    throw new NotificationDiagnostic("Order has no customer email address.");
  }

  const { data: items, error } = await db
    .from("order_items")
    .select(
      "product_name,dosage,quantity,line_revenue,price"
    )
    .eq("order_id", order.id)
    .order("id", { ascending: true });

  if (error) {
    throw new NotificationDiagnostic(`Unable to retrieve order items (database code ${safeDatabaseCode(error.code)}).`);
  }

  if (!items?.length) {
    throw new NotificationDiagnostic("Order has no saved product items.");
  }

  const emailItems = (items as OrderItem[]).map(
    (item) => {
      const productName =
        item.product_name || "Product";

      const dosage =
        item.dosage || "";

      const displayName = dosage
        ? `${productName} (${dosage})`
        : productName;

      return {
        name: displayName,

        dosage,

        quantity: Math.max(
          1,
          Number(item.quantity || 1)
        ),

        price: `$${money(
          item.line_revenue ??
            item.price ??
            0
        )}`,
      };
    }
  );

  const sendEmail =
    deps.sendEmailFn || defaultSendEmail;

  await sendEmail({
    service_id: serviceId,

    template_id:
      CONFIRMATION_TEMPLATE_ID,

    user_id: publicKey,

    accessToken: privateKey,

    template_params: {
      organization:
        order.organization || "",

      name:
        order.customer_name || "Customer",

      email:
        order.customer_email,

      admin_email:
        "Support@PugPep.com",

      order_number:
        order.order_number,

      items:
        emailItems,

      shipping:
        money(order.shipping_collected),

      tax:
        money(order.sales_tax_amount),

      promo_code:
        order.promo_code || "",

      promo_discount:
        money(order.promo_discount),

      reward_discount:
        money(order.reward_discount),

      total:
        money(order.total),
    },
  });
}

/*
 * Send SMS only when explicit customer consent exists.
 */
async function sendPaidOrderSms(
  order: PaidOrder,
  deps: NotificationDependencies
): Promise<void> {
  const phone =
    order.customer_phone?.trim();

  if (!phone) {
    throw new NotificationDiagnostic("Order has no customer phone number.");
  }

  const sendSmsFn =
    deps.sendSmsFn || sendSms;

  const result = await sendSmsFn(
    phone,
    `PugPep Order Updates: Payment confirmed for order ${order.order_number}. Total: $${money(
      order.total
    )}. We’ll text you again when your order ships. Reply STOP to opt out or HELP for help.`
  );

  if (
    result === false ||
    (
      result &&
      typeof result === "object" &&
      "success" in result &&
      result.success === false
    )
  ) {
    throw new NotificationDiagnostic("SMS provider rejected the notification.");
  }
}

/*
 * Process one notification channel independently.
 *
 * An email failure must not prevent SMS from
 * being attempted, or vice versa.
 */
async function processChannel(
  db: SupabaseClient,
  orderId: string,
  channel: Channel,
  deps: NotificationDependencies
): Promise<NotificationStatus> {
  const claim = await claimNotification(
    db,
    orderId,
    channel
  );

  if (typeof claim === "string") {
    return claim;
  }

  let outcome:
    | "sent"
    | "failed"
    | "skipped"
    | "deferred";

  let reason: string | null = null;

  try {
    const order = await loadOrder(db, orderId);

    if (!order || !isEligible(order)) {
      outcome = "deferred";
      reason = "Order is not eligible for notification.";
    } else if (
      channel === "sms" &&
      order.sms_consent !== true
    ) {
      outcome = "skipped";
      reason = "Customer did not consent to SMS.";
    } else {
      if (channel === "email") {
        await sendPaidOrderEmail(
          db,
          order,
          deps
        );
      } else {
        await sendPaidOrderSms(
          order,
          deps
        );
      }

      outcome = "sent";
    }
  } catch (error) {
    outcome = "failed";

    reason = error instanceof NotificationDiagnostic
      ? error.message
      : error instanceof Error && error.name === "TimeoutError"
        ? "Notification request timed out."
        : error instanceof TypeError
          ? "Notification encountered a network or runtime TypeError."
          : `Confirmation ${channel} attempt failed (unexpected error).`;

    console.error(
      "Paid notification failed:",
      {
        orderId,
        channel,
        attempts: claim.attempts,
        reason,
        errorType:
          error instanceof Error
            ? error.name
            : "UnknownError",
      }
    );
  }

  /*
   * Record completion separately from delivery.
   * If the provider accepted the message but database
   * completion fails, do not immediately release the
   * claim and risk an immediate duplicate.
   */
  await finishNotification(
    db,
    claim,
    outcome,
    reason
  );

  return outcome;
}

/*
 * MAIN ENTRY POINT
 *
 * Used by automatic payments, manual payment
 * confirmation, and scheduled retry processing.
 */
export async function processPaidOrderNotifications(
  db: SupabaseClient,
  orderId: string,
  deps: NotificationDependencies = {}
) {
  if (typeof window !== "undefined") {
    throw new Error(
      "Paid notifications must run on the server."
    );
  }

  if (!notificationsEnabled()) {
    return {
      ok: true,
      emailSent: false,
      smsSent: false,
      emailStatus: "disabled",
      smsStatus: "disabled",
    };
  }

  const [emailResult, smsResult] =
    await Promise.allSettled([
      processChannel(
        db,
        orderId,
        "email",
        deps
      ),

      smsNotificationsEnabled()
        ? processChannel(db, orderId, "sms", deps)
        : Promise.resolve<NotificationStatus>("disabled"),
    ]);

  const emailStatus: NotificationStatus =
    emailResult.status === "fulfilled"
      ? emailResult.value
      : "failed";

  const smsStatus: NotificationStatus =
    smsResult.status === "fulfilled"
      ? smsResult.value
      : "failed";

  if (
    emailResult.status === "rejected" ||
    smsResult.status === "rejected"
  ) {
    console.error(
      "Paid notification processing error:",
      { orderId }
    );
  }

  return {
    ok:
      emailStatus !== "failed" &&
      smsStatus !== "failed",

    emailSent:
      emailStatus === "sent" ||
      emailStatus === "already_sent",

    smsSent:
      smsStatus === "sent" ||
      smsStatus === "already_sent",

    emailStatus,
    smsStatus,
  };
}

/*
 * SCHEDULED RETRY PROCESSOR
 *
 * Finds eligible notifications that have not
 * been successfully completed.
 */
export async function processPaidNotificationQueue(
  db: SupabaseClient,
  limit = 10
) {
  if (!notificationsEnabled()) {
    return {
      enabled: false,
      examined: 0,
      emailsSent: 0,
      smsSent: 0,
      errors: [] as string[],
    };
  }

  const now = new Date().toISOString();

  const batchLimit = Math.max(
    1,
    Math.min(50, Math.floor(limit))
  );

  const orderIds = new Set<string>();

  const errors: string[] = [];

  const channels: Channel[] = smsNotificationsEnabled() ? ["email", "sms"] : ["email"];
  for (const channel of channels) {
    const { data, error } = await db
      .from(QUEUE_TABLE)
      .select(
        "order_id,orders!inner(status,deleted_at,closed_at,is_internal_order)"
      )
      .is(`${channel}_sent_at`, null)
      .lte(`${channel}_next_attempt_at`, now)
      .or(
        `${channel}_lease_until.is.null,${channel}_lease_until.lt.${now}`
      )
      .eq("orders.status", "paid")
      .is("orders.deleted_at", null)
      .is("orders.closed_at", null)
      .or(
        "is_internal_order.is.null,is_internal_order.eq.false",
        { referencedTable: "orders" }
      )
      .order(`${channel}_next_attempt_at`, {
        ascending: true,
      })
      .limit(batchLimit);

    if (error) {
      errors.push(
        `Unable to retrieve ${channel} notification queue.`
      );

      continue;
    }

    for (const row of data || []) {
      orderIds.add(String(row.order_id));
    }
  }

  let emailsSent = 0;
  let smsSent = 0;
  let examined = 0;

  const selectedIds = Array.from(orderIds)
    .slice(0, batchLimit);

  for (const orderId of selectedIds) {
    examined++;

    try {
      const result =
        await processPaidOrderNotifications(
          db,
          orderId
        );

      if (result.emailStatus === "sent") {
        emailsSent++;
      }

      if (result.smsStatus === "sent") {
        smsSent++;
      }

      if (!result.ok) {
        errors.push(
          `Notification needs retry: ${orderId}`
        );
      }
    } catch {
      errors.push(
        `Unable to process order: ${orderId}`
      );
    }
  }

  return {
    enabled: true,
    examined,
    emailsSent,
    smsSent,
    errors,
  };
}