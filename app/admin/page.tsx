/** PUGPEP ADMIN OPERATIONS CENTER | app/admin/page.tsx | /admin */
"use client";



import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import emailjs from "emailjs-com";
import { createClient } from "../../lib/supabaseClient";
import { Html5QrcodeScanner } from "html5-qrcode";

const EMAILJS_SERVICE_ID =
  "service_quxnkin";

const SHIPPING_EMAIL_TEMPLATE_ID =
  "template_piq2u0f";

const PROCESSED_EMAIL_TEMPLATE_ID =
  "template_qdr0i7h";

const EMAILJS_PUBLIC_KEY =
  "yc_0cE0Mcl3tfzc11";

type ShippingCarrier = "usps" | "ups";

function officialTrackingUrl(carrier: ShippingCarrier, number: string) {
  const encoded = encodeURIComponent(number.trim());
  return carrier === "usps"
    ? `https://tools.usps.com/go/TrackConfirmAction.action?tLabels=${encoded}`
    : `https://www.ups.com/track?loc=en_US&tracknum=${encoded}`;
}

// Only preselect when the number's format strongly identifies a carrier.
// Otherwise the operator must make an explicit choice.
function detectShippingCarrier(value: string): ShippingCarrier | "" {
  const number = value.trim().replace(/\s+/g, "").toUpperCase();
  if (/^1Z[0-9A-Z]{16}$/.test(number)) return "ups";
  if (/^(9[2345]\d{18,24}|\d{20,22})$/.test(number)) return "usps";
  return "";
}

const PUGPEP_LOGO_URL =
  "https://pugpep.com/pugpep-logo.png";

type Order = {
  id: string;
  order_number: string;
  customer_name: string;
  customer_email: string;
  customer_phone?: string | null;
  shipping_address?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  total: number;
  net_revenue?: number;
  product_cost_total?: number;
  estimated_shipping_cost?: number;
  estimated_packaging_cost?: number;
  estimated_profit?: number;
  profit_margin_percent?: number;
  promo_code?: string | null;
  promo_discount?: number;
  reward_discount?: number;
  reward_points_used?: number;
  rewards_points_earned?: number;
  rewards_applied?: boolean;
  user_id?: string | null;
  total_discount?: number;
  payment_method?: string;
  status: string;
  shipping_status?: string;
  tracking_number?: string | null;
  tracking_carrier?: string | null;
  created_at: string;
  deleted_at?: string | null;
  deleted_by?: string | null;
  cancelled_at?: string | null;
  cancellation_reason?: string | null;
  status_before_cancel?: string | null;
  closed_at?: string | null;
  closed_by?: string | null;
  sales_tax_amount?: number | null;
  sales_tax_rate?: number | null;
  sales_tax_state?: string | null;
  sales_tax_postal_code?: string | null;
  is_internal_order?: boolean;
};



function getOrderRevenue(order: Order) {
  // Historical snapshot only. Never query or recalculate from current product prices.
  return order.net_revenue == null
    ? Number(order.total || 0)
    : Number(order.net_revenue);
}

function getOrderCost(order: Order) {
  // These are the costs saved on the order when it was created.
  return (
    Number(order.product_cost_total || 0) +
    Number(order.estimated_shipping_cost || 0) +
    Number(order.estimated_packaging_cost || 0)
  );
}

function getOrderProfit(order: Order) {
  return order.estimated_profit == null
    ? getOrderRevenue(order) - getOrderCost(order)
    : Number(order.estimated_profit);
}

function getOrderMargin(order: Order) {
  if (order.profit_margin_percent != null) {
    return Number(order.profit_margin_percent);
  }

  const revenue = getOrderRevenue(order);
  if (revenue <= 0) return 0;

  return (getOrderProfit(order) / revenue) * 100;
}

export default function AdminPage() {
  const supabase = useMemo(() => createClient(), []);

  const [orders, setOrders] = useState<Order[]>([]);
  const [orderLotSummaries, setOrderLotSummaries] = useState<Record<string, string[]>>({});
  const [loading, setLoading] = useState(true);
  const [authorized, setAuthorized] = useState(false);
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [notice, setNotice] = useState("");
  const [stateFilter, setStateFilter] = useState("all");
  const [selectedMonth, setSelectedMonth] = useState("all");

  const [deletingOrderId, setDeletingOrderId] = useState<string | null>(null);
  const [markingPaidOrderId, setMarkingPaidOrderId] = useState<string | null>(null);
  const [restoringOrderId, setRestoringOrderId] = useState<string | null>(null);
  const [cancellingOrderId, setCancellingOrderId] = useState<string | null>(null);
  const [closingOrderId, setClosingOrderId] =
    useState<string | null>(null);
  const [deliveryOrderId, setDeliveryOrderId] =
    useState<string | null>(null);

  const [deliveryStatus, setDeliveryStatus] =
    useState("not shipped");

  const [trackingNumber, setTrackingNumber] =
    useState("");

  const [shippingCarrier, setShippingCarrier] = useState<ShippingCarrier | "">("");

  const [savingDelivery, setSavingDelivery] =
    useState(false);

  const [scannerOpen, setScannerOpen] =
    useState(false);

  async function loadOrders() {
    const { data, error } = await supabase
      .from("orders")
      .select("*")
      .order("created_at", { ascending: false });

    if (error) {
      alert(error.message);
      return;
    }

    const loadedOrders = (data || []) as Order[];
    setOrders(loadedOrders);

    const orderIds = loadedOrders.map((order) => order.id);

    if (orderIds.length === 0) {
      setOrderLotSummaries({});
      return;
    }

    const { data: lotRows, error: lotError } = await supabase
      .from("order_items")
      .select("order_id,product_name,dosage,lot_number")
      .in("order_id", orderIds);

    if (lotError) {
      console.error("Unable to load order lot snapshots:", lotError);
      setOrderLotSummaries({});
      return;
    }

    const nextLotSummaries: Record<string, string[]> = {};

    for (const row of lotRows || []) {
      const orderId = String(row.order_id || "");
      const lotNumber = String(row.lot_number || "").trim();

      if (!orderId || !lotNumber) continue;

      const productName = String(row.product_name || "Product");
      const dosage = String(row.dosage || "").trim();
      const label = `${productName}${dosage ? ` ${dosage}` : ""}: ${lotNumber}`;

      if (!nextLotSummaries[orderId]) {
        nextLotSummaries[orderId] = [];
      }

      if (!nextLotSummaries[orderId].includes(label)) {
        nextLotSummaries[orderId].push(label);
      }
    }

    setOrderLotSummaries(nextLotSummaries);
  }

  useEffect(() => {
    async function loadAdmin() {
      const { data: userData, error: userError } = await supabase.auth.getUser();

      if (userError) {
        alert(userError.message);
        setAuthorized(false);
        setLoading(false);
        return;
      }

      if (!userData.user) {
        setAuthorized(false);
        setLoading(false);
        return;
      }

      const {
        data: adminAccess,
        error: adminAccessError,
      } = await supabase.rpc(
        "is_pugpep_admin"
      );

      if (
        adminAccessError ||
        !adminAccess
      ) {
        if (adminAccessError) {
          console.error(
            "Admin role check failed:",
            adminAccessError
          );
        }

        setAuthorized(false);
        setLoading(false);
        return;
      }

      setAuthorized(true);
      await loadOrders();
      setLoading(false);
    }

    loadAdmin();
  }, [supabase]);

  async function togglePaymentStatus(
    id: string
  ) {
    if (markingPaidOrderId) {
      return;
    }

    const order =
      orders.find(
        (item) =>
          item.id === id
      );

    if (!order) {
      setNotice(
        "Order was not found."
      );
      return;
    }

    if (
      order.closed_at ||
      order.deleted_at
    ) {
      setNotice(
        "Reopen and restore this order before changing payment status."
      );
      return;
    }

    const currentlyPaid =
      order.status ===
      "paid";

    const shipped =
      order.shipping_status ===
        "shipped" ||
      order.shipping_status ===
        "delivered" ||
      order.shipping_status ===
        "out for delivery";

    if (currentlyPaid) {
      const warning =
        shipped
          ? `Order ${order.order_number} has already been shipped or delivered.\n\nMark it unpaid anyway? Shipping and tracking will remain unchanged. Revenue and sales-rep commission will stop counting.`
          : `Mark order ${order.order_number} unpaid?\n\nRevenue and sales-rep commission will stop counting.`;

      if (
        !window.confirm(
          warning
        )
      ) {
        return;
      }
    }

    setMarkingPaidOrderId(
      id
    );

    setNotice("");

    try {
      const {
        error,
      } =
        await supabase.rpc(
          "admin_set_order_payment_status",
          {
            target_order_id:
              id,
            should_be_paid:
              !currentlyPaid,
          }
        );

      if (error) {
        setNotice(
          `Payment status could not be updated: ${error.message}`
        );
        return;
      }

      setNotice(
        currentlyPaid
          ? `Order ${order.order_number} marked unpaid. Revenue and commission were removed from active totals.`
          : `Order ${order.order_number} marked paid. Revenue and eligible commission are now active.`
      );

      if (!currentlyPaid) {
        // Payment is already recorded. A notification failure must not
        // undo payment; the scheduled queue processor will retry it.
        try {
          const { data: { session }, error: sessionError } =
            await supabase.auth.getSession();

          if (sessionError || !session?.access_token) {
            throw new Error("No active admin session.");
          }

          const response = await fetch("/api/admin/paid-notifications", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${session.access_token}`,
            },
            body: JSON.stringify({ orderId: id }),
          });

          const result = await response.json().catch(() => null);

          if (!response.ok || result?.ok !== true) {
            throw new Error("Notification attempt was unsuccessful.");
          }

          if (result.emailSent) {
            setNotice(`Order ${order.order_number} marked paid. Confirmation email accepted by the email provider.`);
          } else if (result.emailStatus !== "disabled") {
            setNotice(`Order ${order.order_number} marked paid. Confirmation email is awaiting processing.`);
          }
        } catch {
          setNotice(`Order ${order.order_number} marked paid. Notification could not be confirmed; scheduled processing will retry eligible queued notifications.`);
        }
      }

      await loadOrders();
    } finally {
      setMarkingPaidOrderId(
        null
      );
    }
  }


  async function toggleCancellation(
    order: Order
  ) {
    if (
      cancellingOrderId ||
      order.deleted_at ||
      order.closed_at
    ) {
      if (order.closed_at) {
        setNotice(
          "Reopen this order before changing its cancellation status."
        );
      }

      return;
    }

    const isCancelled =
      order.status ===
      "cancelled";

    const confirmed =
      window.confirm(
        isCancelled
          ? `Uncancel order ${order.order_number}?`
          : `Cancel order ${order.order_number}?`
      );

    if (!confirmed) {
      return;
    }

    setCancellingOrderId(
      order.id
    );

    setNotice("");

    try {
      const {
        error,
      } = isCancelled
        ? await supabase.rpc(
            "admin_reopen_cancelled_order",
            {
              target_order_id:
                order.id,
            }
          )
        : await supabase.rpc(
            "admin_cancel_order",
            {
              target_order_id:
                order.id,
              reason:
                "Cancelled by administrator",
            }
          );

      if (error) {
        setNotice(
          `Order could not be ${
            isCancelled
              ? "uncancelled"
              : "cancelled"
          }: ${error.message}`
        );

        return;
      }

      setNotice(
        `Order ${
          order.order_number
        } ${
          isCancelled
            ? "uncancelled"
            : "cancelled"
        }.`
      );

      await loadOrders();
    } catch (error) {
      console.error(
        "Cancellation toggle failed:",
        error
      );

      setNotice(
        error instanceof Error
          ? error.message
          : "Unable to update cancellation status."
      );
    } finally {
      setCancellingOrderId(
        null
      );
    }
  }

  async function toggleDeleted(
    order: Order
  ) {
    if (
      deletingOrderId ||
      restoringOrderId
    ) {
      return;
    }

    if (order.deleted_at) {
      const confirmed =
        window.confirm(
          `Restore order ${order.order_number} from Recently Deleted?`
        );

      if (!confirmed) {
        return;
      }

      setRestoringOrderId(
        order.id
      );

      setNotice("");

      try {
        const {
          error,
        } =
          await supabase.rpc(
            "admin_restore_order",
            {
              target_order_id:
                order.id,
            }
          );

        if (error) {
          setNotice(
            `Order could not be restored: ${error.message}`
          );

          return;
        }

        setNotice(
          `Order ${order.order_number} restored.`
        );

        await loadOrders();
      } finally {
        setRestoringOrderId(
          null
        );
      }

      return;
    }

    const confirmed =
      window.confirm(
        `Move order ${order.order_number} to Recently Deleted?\n\nIt can be restored later.`
      );

    if (!confirmed) {
      return;
    }

    setDeletingOrderId(
      order.id
    );

    setNotice("");

    try {
      const {
        error,
      } =
        await supabase.rpc(
          "admin_soft_delete_order",
          {
            target_order_id:
              order.id,
          }
        );

      if (error) {
        setNotice(
          `Order could not be deleted: ${error.message}`
        );

        return;
      }

      setNotice(
        `Order ${order.order_number} moved to Recently Deleted.`
      );

      await loadOrders();
    } finally {
      setDeletingOrderId(
        null
      );
    }
  }

  async function toggleClosed(
    order: Order
  ) {
    if (
      closingOrderId ||
      order.deleted_at
    ) {
      return;
    }

    const isClosed =
      Boolean(
        order.closed_at
      );

    const confirmed =
      window.confirm(
        isClosed
          ? `Reopen order ${order.order_number} for editing?`
          : `Close order ${order.order_number}?\n\nClosed orders cannot be edited until reopened.`
      );

    if (!confirmed) {
      return;
    }

    setClosingOrderId(
      order.id
    );

    setNotice("");

    try {
      const {
        error,
      } =
        await supabase.rpc(
          "admin_set_order_closed",
          {
            target_order_id:
              order.id,
            should_close:
              !isClosed,
          }
        );

      if (error) {
        setNotice(
          `Order could not be ${
            isClosed
              ? "reopened"
              : "closed"
          }: ${error.message}`
        );

        return;
      }

      setNotice(
        `Order ${
          order.order_number
        } ${
          isClosed
            ? "reopened"
            : "closed"
        }.`
      );

      setDeliveryOrderId(
        null
      );

      setScannerOpen(
        false
      );

      await loadOrders();
    } finally {
      setClosingOrderId(
        null
      );
    }
  }


  useEffect(() => {
    if (
      !scannerOpen ||
      !deliveryOrderId
    ) {
      return;
    }

    const scannerId =
      `tracking-scanner-${deliveryOrderId}`;

    const scanner =
      new Html5QrcodeScanner(
        scannerId,
        {
          fps: 10,
          qrbox: {
            width: 280,
            height: 120,
          },
          rememberLastUsedCamera:
            true,
        },
        false
      );

    scanner.render(
      (
        decodedText
      ) => {
        const captured =
          decodedText.trim();

        if (!captured) {
          return;
        }

        setTrackingNumber(captured);
        const scanCarrier = shippingCarrier || detectShippingCarrier(captured);
        if (!shippingCarrier && scanCarrier) setShippingCarrier(scanCarrier);

        setDeliveryStatus(
          "shipped"
        );

        /*
         * A scan can safely save the tracking/status, but customer
         * notifications are reserved for the dedicated
         * "Mark Shipped & Notify Customer" button below.
         */
        void saveDeliveryUpdate(
          deliveryOrderId,
          "shipped",
          captured,
          false,
          scanCarrier
        );

        setScannerOpen(
          false
        );

        void scanner
          .clear()
          .catch(() => {});
      },
      () => {
        // Normal scan misses are ignored while the camera is active.
      }
    );

    return () => {
      void scanner
        .clear()
        .catch(() => {});
    };
  }, [
    scannerOpen,
    deliveryOrderId,
    shippingCarrier,
  ]);

  function openDeliveryPanel(
    order: Order
  ) {
    if (
      order.closed_at ||
      order.deleted_at
    ) {
      setNotice(
        "Reopen this order before editing delivery information."
      );

      return;
    }

    if (
      deliveryOrderId ===
      order.id
    ) {
      setDeliveryOrderId(
        null
      );

      setScannerOpen(
        false
      );

      return;
    }

    setDeliveryOrderId(
      order.id
    );

    setDeliveryStatus(
      order.shipping_status ||
        "not shipped"
    );

    const existingNumber = String(order.tracking_number || "");
    setTrackingNumber(existingNumber);
    let savedCarrier: ShippingCarrier | "" = "";
    try {
      const stored = window.localStorage.getItem(`pugpep:shipping-carrier:${order.id}`);
      if (stored === "usps" || stored === "ups") savedCarrier = stored;
    } catch { /* local preferences may be disabled */ }
    setShippingCarrier(
      (order.tracking_carrier === "usps" || order.tracking_carrier === "ups"
        ? order.tracking_carrier
        : savedCarrier) || detectShippingCarrier(existingNumber)
    );

    setScannerOpen(
      false
    );

    setNotice("");
  }

  async function saveDeliveryUpdate(
    orderId = deliveryOrderId,
    status = deliveryStatus,
    tracking = trackingNumber,
    notifyCustomer = false,
    carrier: ShippingCarrier | "" = shippingCarrier,
    resendTrackingEmail = false
  ) {
    if (!orderId || savingDelivery) {
      return;
    }

    const currentOrder = orders.find(
      (order) => order.id === orderId
    );

    if (!currentOrder) {
      setNotice("Order was not found.");
      return;
    }

    const cleanedTracking = tracking.trim();
    const finalStatus = status.trim().toLowerCase();
    if (cleanedTracking && !carrier) {
      setNotice("Select USPS or UPS before saving a tracking number or sending notifications.");
      return;
    }
    const previousStatus = String(currentOrder.shipping_status || "not shipped")
      .trim().toLowerCase();
    const newlyProcessed = finalStatus === "processed" && previousStatus !== "processed";

    if (
      ["processed", "shipped", "out for delivery", "delivered"].includes(finalStatus) &&
      !cleanedTracking
    ) {
      setNotice("A tracking number is required for Processed, Shipped, Out for Delivery, and Delivered.");
      return;
    }

    // The processed notification says payment has been confirmed.
    if (newlyProcessed && String(currentOrder.status || "").trim().toLowerCase() !== "paid") {
      setNotice("Mark this order Paid before moving it to Processed.");
      return;
    }

    if (currentOrder.closed_at || currentOrder.deleted_at) {
      setNotice("Reopen or restore this order before updating its delivery status.");
      return;
    }

    if (resendTrackingEmail) {
      if (!cleanedTracking || !carrier || !currentOrder.customer_email?.trim() ||
          currentOrder.is_internal_order || currentOrder.status !== "paid" ||
          !["processed", "shipped", "out for delivery", "delivered"].includes(previousStatus) ||
          finalStatus !== previousStatus) {
        setNotice("Tracking email requires an open, paid customer order with an existing fulfillment status, tracking number, carrier and email address.");
        return;
      }
      const confirmed = window.confirm(
        `Are you sure you want to save tracking and resend the email for order ${currentOrder.order_number}?\n\n` +
        `Previous: ${currentOrder.tracking_carrier?.toUpperCase() || "Unknown"} / ${currentOrder.tracking_number || "None"}\n` +
        `New: ${carrier.toUpperCase()} / ${cleanedTracking}\n\n` +
        `The customer will receive another email. Shipping status will remain ${previousStatus}.`
      );
      if (!confirmed) return;
    }

    setSavingDelivery(true);
    setNotice("");

    try {
      const { data: savedOrder, error } = await supabase
        .from("orders")
        .update({
          shipping_status: finalStatus,
          tracking_number: cleanedTracking || null,
          tracking_carrier: cleanedTracking ? carrier : null,
        })
        .eq("id", orderId)
        .is("closed_at", null)
        .is("deleted_at", null)
        .select("id")
        .maybeSingle();

      if (error || !savedOrder) {
        setNotice(
          `Delivery information could not be saved: ${error?.message || "Order is locked or unavailable."}`
        );
        return;
      }

      if (cleanedTracking && carrier) {
        try { window.localStorage.setItem(`pugpep:shipping-carrier:${orderId}`, carrier); }
        catch { /* still usable in this browser session */ }
      }

      const warnings: string[] = [];

      if (cleanedTracking) {
        const {
          data: { session },
        } = await supabase.auth.getSession();

        try {
        const registrationResponse = await fetch(
          "/api/tracking/register",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: session?.access_token
                ? `Bearer ${session.access_token}`
                : "",
            },
            body: JSON.stringify({
              orderId,
              trackingNumber: cleanedTracking,
              carrier,
            }),
          }
        );

        const registration = await registrationResponse
          .json()
          .catch(() => null);

        if (!registrationResponse.ok) {
          warnings.push(
            `Carrier selection could not be saved: ${
              registration?.error ||
              "unknown registration error"
            }`
          );
        }

        } catch (trackingError) {
          console.error("Carrier selection save failed:", trackingError);
          warnings.push("Carrier selection could not be saved.");
        }

        if (resendTrackingEmail && warnings.length > 0) {
          setNotice(`Tracking saved, but carrier registration failed. Email was not sent. ${warnings.join(" ")}`);
          await loadOrders();
          return;
        }

        if (resendTrackingEmail || newlyProcessed || (notifyCustomer && finalStatus === "shipped")) {
          /*
           * Send shipping email through the same EmailJS service
           * already used by PugPep order confirmations.
           */
          try {
            /*
             * Load the historical order-item snapshot saved with this
             * order. Never rebuild shipping-email details from current
             * product prices.
             */
            const {
              data: shippingEmailItems,
              error: shippingEmailItemsError,
            } = await supabase
              .from("order_items")
              .select(
                "product_name,dosage,purchase_type,quantity,line_revenue,price,actual_unit_price,lot_number"
              )
              .eq(
                "order_id",
                currentOrder.id
              )
              .order(
                "product_name",
                {
                  ascending: true,
                }
              );

            if (
              shippingEmailItemsError
            ) {
              throw shippingEmailItemsError;
            }

            const formattedItems =
              (
                shippingEmailItems ||
                []
              ).map(
                (item) => {
                  const quantity =
                    Math.max(
                      1,
                      Number(
                        item.quantity ||
                        1
                      )
                    );

                  const lineTotal =
                    Number(
                      item.line_revenue ??
                      item.price ??
                      (
                        Number(
                          item.actual_unit_price ||
                          0
                        ) *
                        quantity
                      )
                    );

                  const lotNumber =
                    String(
                      item.lot_number ||
                      ""
                    ).trim();

                  const itemName =
                    [
                      item.product_name,
                      item.dosage,
                      item.purchase_type
                        ? item.purchase_type ===
                          "kit"
                          ? "Kit"
                          : "Single"
                        : null,
                      lotNumber
                        ? `Lot ${lotNumber}`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" — ");

                  return {
                    name:
                      itemName,
                    lot_number:
                      lotNumber ||
                      "Not captured",
                    quantity,
                    total:
                      Number.isFinite(
                        lineTotal
                      )
                        ? lineTotal
                        : 0,
                  };
                }
              );

            const orderDetails =
              formattedItems.length >
              0
                ? formattedItems
                    .map(
                      (item) =>
                        `${item.quantity} × ${item.name} — $${item.total.toFixed(2)}`
                    )
                    .join("\n")
                : "Order details unavailable.";

            const shippingAddress =
              [
                currentOrder
                  .shipping_address,
                [
                  currentOrder.city,
                  currentOrder.state,
                  currentOrder.zip,
                ]
                  .filter(Boolean)
                  .join(" "),
              ]
                .filter(Boolean)
                .join("\n");

            const orderTotal =
              Number(
                currentOrder.total ||
                0
              );

            const trackingUrl = officialTrackingUrl(carrier as ShippingCarrier, cleanedTracking);

            await emailjs.send(
              EMAILJS_SERVICE_ID,
              (newlyProcessed || (resendTrackingEmail && finalStatus === "processed")) ? PROCESSED_EMAIL_TEMPLATE_ID : SHIPPING_EMAIL_TEMPLATE_ID,
              {
                /*
                 * Recipient / greeting variables
                 */
                name:
                  currentOrder.customer_name,
                customer_name:
                  currentOrder.customer_name,
                email:
                  currentOrder.customer_email,
                to_email:
                  currentOrder.customer_email,
                admin_email:
                  "Support@PugPep.com",

                /*
                 * Shipping variables
                 */
                order_number:
                  currentOrder.order_number,
                shipping_status:
                  finalStatus,
                tracking_number:
                  cleanedTracking,
                tracking_url: trackingUrl,
                tracking_link: trackingUrl,
                carrier: carrier.toUpperCase(),
                shipping_address:
                  shippingAddress ||
                  "Address unavailable",

                /*
                 * Order variables used by the shipping template
                 */
                order_details:
                  orderDetails,
                order_total:
                  orderTotal.toFixed(
                    2
                  ),

                /*
                 * Also send the item array in case the EmailJS template
                 * is later changed to loop over items.
                 */
                items:
                  formattedItems.map(
                    (item) => ({
                      name:
                        item.name,
                      lot_number:
                        item.lot_number,
                      quantity:
                        item.quantity,
                      price: item.total.toFixed(2),
                    })
                  ),

                /*
                 * Email clients require an absolute public URL.
                 * In EmailJS use:
                 *   <img src="{{logo_url}}" alt="PugPep Logo">
                 */
                logo_url:
                  PUGPEP_LOGO_URL,
              },
              EMAILJS_PUBLIC_KEY
            );
          } catch (emailError) {
            console.error(
              "Shipping email could not be sent:",
              emailError
            );

            warnings.push(
              "Shipping email could not be sent."
            );
          }

          /*
           * Send the shipping SMS when a customer phone number exists.
           * This remains ready for your SMS provider setup.
           */
          if (notifyCustomer && finalStatus === "shipped" && currentOrder.customer_phone) {
            try {
              const smsResponse = await fetch(
                "/api/send-shipping-sms",
                {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/json",
                    Authorization: session?.access_token
                      ? `Bearer ${session.access_token}`
                      : "",
                  },
                  body: JSON.stringify({
                    orderNumber:
                      currentOrder.order_number,
                    shippingStatus:
                      finalStatus,
                    trackingNumber:
                      cleanedTracking,
                    carrier,
                  }),
                }
              );

              if (!smsResponse.ok) {
                const smsResult =
                  await smsResponse
                    .json()
                    .catch(() => null);

                warnings.push(
                  `Shipping SMS could not be sent: ${
                    smsResult?.error ||
                    "unknown SMS error"
                  }`
                );
              }
            } catch (smsError) {
              console.error(
                "Shipping SMS could not be sent:",
                smsError
              );

              warnings.push(
                "Shipping SMS could not be sent."
              );
            }
          } else if (notifyCustomer && finalStatus === "shipped") {
            warnings.push(
              "No customer phone number is saved, so no shipping SMS was sent."
            );
          }
        }
      }

      const warningText =
        warnings.length > 0
          ? ` ${warnings.join(" ")}`
          : "";

      setNotice(
        resendTrackingEmail
          ? `Order ${currentOrder.order_number}: ${carrier.toUpperCase()} tracking ${cleanedTracking} saved. ${warnings.length ? "Email could not be confirmed; you may retry." : "Updated tracking email accepted by EmailJS."}${warningText}`
          : newlyProcessed
          ? `Order ${currentOrder.order_number} marked Processed. Tracking ${cleanedTracking} was saved and the Processed email was attempted.${warningText}`
          : notifyCustomer && finalStatus === "shipped"
          ? `Order ${currentOrder.order_number} marked shipped. Tracking ${cleanedTracking} was saved and customer notifications were attempted.${warningText}`
          : cleanedTracking
          ? `Tracking ${cleanedTracking} saved and delivery status set to ${finalStatus}.${warningText}`
          : `Delivery status updated to ${finalStatus}.${warningText}`
      );

      setDeliveryStatus(finalStatus);
      setTrackingNumber(cleanedTracking);
      setShippingCarrier(carrier);

      await loadOrders();
    } catch (deliveryError) {
      console.error("Delivery update failed:", deliveryError);
      setNotice("Delivery update could not be confirmed. Reload the order before retrying.");
    } finally {
      setSavingDelivery(false);
    }
  }

  if (loading) {
    return (
      <main style={pageStyle}>
        <h1>Loading admin...</h1>
      </main>
    );
  }

  if (!authorized) {
    return (
      <main style={pageStyle}>
        <h1 style={{ color: "#ff45d8" }}>Access Denied</h1>
        <p>You must be logged in as admin.</p>
        <Link href="/login" style={{ color: "#00d9ff" }}>
          Go to Login
        </Link>
      </main>
    );
  }

  function getMonthKey(dateValue: string) {
    const date = new Date(dateValue);

    if (Number.isNaN(date.getTime())) {
      return "";
    }

    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
  }

  function formatMonthLabel(monthKey: string) {
    if (monthKey === "all") return "All Months";

    const [year, month] = monthKey.split("-").map(Number);

    return new Date(year, month - 1, 1).toLocaleDateString(undefined, {
      month: "long",
      year: "numeric",
    });
  }

  function shiftMonth(monthKey: string, amount: number) {
    if (monthKey === "all") return;

    const [year, month] = monthKey.split("-").map(Number);
    const next = new Date(year, month - 1 + amount, 1);

    setSelectedMonth(
      `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}`
    );
  }

  const monthOptions = Array.from(
    new Set(
      orders
        .map((order) => getMonthKey(order.created_at))
        .filter(Boolean)
    )
  ).sort((a, b) => b.localeCompare(a));

  const monthScopedOrders = orders.filter((order) => {
    if (selectedMonth === "all") return true;
    return getMonthKey(order.created_at) === selectedMonth;
  });

  const activeOrders = monthScopedOrders.filter((order) => !order.deleted_at);
  const deletedOrders = monthScopedOrders.filter((order) => Boolean(order.deleted_at));
  const pendingCount = activeOrders.filter((order) => order.status === "pending").length;
  const paidCount = activeOrders.filter(
    (order) =>
      order.status === "paid" &&
      (
        !order.shipping_status ||
        order.shipping_status === "not shipped" ||
        order.shipping_status === "ready to ship"
      )
  ).length;
  const shippedCount = activeOrders.filter((order) => order.shipping_status === "shipped").length;
  const deliveredCount = activeOrders.filter((order) => order.shipping_status === "delivered").length;
  const cancelledCount = activeOrders.filter((order) => order.status === "cancelled").length;
  const closedCount = activeOrders.filter(
    (order) => Boolean(order.closed_at)
  ).length;

  const availableStates = Array.from(
    new Set(
      activeOrders
        .map((order) =>
          String(order.state || "")
            .trim()
            .toUpperCase()
        )
        .filter(Boolean)
    )
  ).sort((a, b) => a.localeCompare(b));

  const filteredOrders = monthScopedOrders.filter((order) => {
    const query = search.trim().toLowerCase();
    const matchesSearch =
      !query ||
      order.order_number?.toLowerCase().includes(query) ||
      order.customer_name?.toLowerCase().includes(query) ||
      order.customer_email?.toLowerCase().includes(query) ||
      order.promo_code?.toLowerCase().includes(query) ||
      order.payment_method?.toLowerCase().includes(query) ||
      order.tracking_number?.toLowerCase().includes(query) ||
      order.state?.toLowerCase().includes(query) ||
      order.city?.toLowerCase().includes(query) ||
      order.zip?.toLowerCase().includes(query) ||
      (orderLotSummaries[order.id] || []).some((lot) =>
        lot.toLowerCase().includes(query)
      );

    if (!matchesSearch) return false;

    const orderState = String(
      order.state || ""
    )
      .trim()
      .toUpperCase();

    if (
      stateFilter !== "all" &&
      orderState !== stateFilter
    ) {
      return false;
    }
    if (filter === "deleted") return Boolean(order.deleted_at);
    if (order.deleted_at) return false;
    if (filter === "all") return true;
    if (filter === "pending") return order.status === "pending";
    if (filter === "paid") {
      return (
        order.status === "paid" &&
        (
          !order.shipping_status ||
          order.shipping_status === "not shipped" ||
          order.shipping_status === "ready to ship"
        )
      );
    }
    if (filter === "shipped") return order.shipping_status === "shipped";
    if (filter === "delivered") return order.shipping_status === "delivered";
    if (filter === "cancelled") return order.status === "cancelled";
    if (filter === "closed") return Boolean(order.closed_at);
    return true;
  });

  const visibleFinancialOrders =
    filteredOrders.filter(
      (order) =>
        order.status === "paid" &&
        !order.deleted_at &&
        !order.is_internal_order
    );

  const visibleRevenue =
    visibleFinancialOrders.reduce(
      (sum, order) =>
        sum +
        getOrderRevenue(order),
      0
    );

  const visibleProfit =
    visibleFinancialOrders.reduce(
      (sum, order) =>
        sum +
        getOrderProfit(order),
      0
    );

  const visibleDiscounts =
    visibleFinancialOrders.reduce(
      (sum, order) =>
        sum +
        Number(
          order.total_discount ||
            0
        ),
      0
    );

  const visibleCosts =
    visibleFinancialOrders.reduce(
      (sum, order) =>
        sum +
        getOrderCost(order),
      0
    );

  const visibleSalesTax =
    visibleFinancialOrders.reduce(
      (sum, order) => sum + Number(order.sales_tax_amount || 0),
      0
    );

  const visibleMargin =
    visibleRevenue > 0
      ? (visibleProfit / visibleRevenue) * 100
      : 0;

  const averageOrderValue =
    visibleFinancialOrders.length > 0
      ? visibleRevenue /
        visibleFinancialOrders.length
      : 0;

  const now = new Date();

  const todayOrders =
    activeOrders.filter((order) => {
      const created =
        new Date(
          order.created_at
        );

      return (
        order.status === "paid" &&
        !order.is_internal_order &&
        created.getDate() === now.getDate() &&
      created.getMonth() === now.getMonth() &&
        created.getFullYear() ===
          now.getFullYear()
      );
    });

  const todayRevenue = todayOrders.reduce(
    (sum, order) => sum + getOrderRevenue(order),
    0
  );

  const todayProfit = todayOrders.reduce(
    (sum, order) => sum + getOrderProfit(order),
    0
  );

  return (
    <main style={pageStyle}>
      <div style={container}>
        <header style={heroPanel}>
          <div style={heroGlowPink} />
          <div style={heroGlowCyan} />

          <div style={heroCopy}>
            <div style={heroTopline}>
              <span style={heroPill}>PUGPEP ADMIN</span>
              <span style={heroLiveDot}>● LIVE OPERATIONS</span>
            </div>

            <p style={eyebrow}>ORDERS &amp; FULFILLMENT</p>

            <h1 style={pageTitle}>Operations Center</h1>

            <p style={subtitle}>
              Manage payment status, fulfillment, shipping, and order history
              from one streamlined workspace.
            </p>
          </div>

          <div style={heroActions}>
            <Link href="/admin/promos" style={secondaryLink}>
              Promo Codes
            </Link>

            <Link href="/admin/analytics" style={primaryLink}>
              Analytics
            </Link>
          </div>
        </header>

        {notice && (
          <div style={noticeBanner}>
            <span>{notice}</span>

            <button
              type="button"
              onClick={() => setNotice("")}
              style={noticeClose}
            >
              ×
            </button>
          </div>
        )}

        <section style={overviewPanel}>
          <div style={overviewHeader}>
            <div>
              <p style={sectionEyebrow}>LIVE OPERATIONS</p>
              <h2 style={sectionTitle}>Today at a Glance</h2>
            </div>

            <span style={overviewBadge}>
              {activeOrders.length} ACTIVE ORDERS
            </span>
          </div>

          <div style={statsGrid}>
            <StatCard
              label="Revenue"
              value={`$${todayRevenue.toFixed(2)}`}
              accent="#00d9ff"
            />

            <StatCard
              label="Profit"
              value={`$${todayProfit.toFixed(2)}`}
              accent={todayProfit >= 0 ? "#00ff99" : "#ff6f6f"}
            />

            <StatCard
              label="Pending"
              value={String(pendingCount)}
              accent="#ff6f6f"
            />

            <StatCard
              label="Ready"
              value={String(paidCount)}
              accent="#ffcc00"
            />

            <StatCard
              label="Shipped"
              value={String(shippedCount)}
              accent="#00d9ff"
            />

            <StatCard
              label="Delivered"
              value={String(deliveredCount)}
              accent="#00ff99"
            />

            <StatCard label="Cancelled" value={String(cancelledCount)} accent="#ff6f6f" />
            <StatCard label="Closed" value={String(closedCount)} accent="#9ea7ff" />
            <StatCard label="Deleted" value={String(deletedOrders.length)} accent="#b8bcc4" />
          </div>
        </section>

        <section style={toolbarPanel}>
          <div style={toolbarHeadingRow}>
            <div>
              <p style={sectionEyebrow}>ORDER CONTROLS</p>
              <h2 style={sectionTitle}>Find and Filter Orders</h2>
            </div>

            <div style={currentViewBadge}>
              <span style={currentViewLabel}>CURRENT VIEW</span>
              <strong>{formatMonthLabel(selectedMonth)}</strong>
              <span>
                {monthScopedOrders.length} order{monthScopedOrders.length === 1 ? "" : "s"}
              </span>
            </div>
          </div>

          <div style={controlGrid}>
            <div style={searchGroup}>
              <label htmlFor="order-search" style={searchLabel}>
                Search
              </label>

              <input
                id="order-search"
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Order, customer, state, ZIP, promo, payment, tracking..."
                style={searchInput}
              />
            </div>

            <div style={compactControlGroup}>
              <span style={monthLabel}>MONTH</span>

              <div style={monthControls}>
                <button
                  type="button"
                  onClick={() => shiftMonth(selectedMonth, -1)}
                  disabled={selectedMonth === "all"}
                  style={{
                    ...monthArrowButton,
                    opacity: selectedMonth === "all" ? 0.4 : 1,
                    cursor: selectedMonth === "all" ? "not-allowed" : "pointer",
                  }}
                  aria-label="Previous month"
                >
                  ←
                </button>

                <select
                  value={selectedMonth}
                  onChange={(event) => {
                    const nextMonth = event.target.value;
                    setSelectedMonth(nextMonth);

                    if (nextMonth === "all") {
                      setSearch("");
                      setFilter("all");
                      setStateFilter("all");
                    }
                  }}
                  style={monthSelect}
                >
                  <option
                    value="all"
                    style={{ background: "#0b0b0d", color: "#ffffff" }}
                  >
                    All Months
                  </option>
                  {monthOptions.map((monthKey) => (
                    <option
                      key={monthKey}
                      value={monthKey}
                      style={{ background: "#0b0b0d", color: "#ffffff" }}
                    >
                      {formatMonthLabel(monthKey)}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={() => shiftMonth(selectedMonth, 1)}
                  disabled={selectedMonth === "all"}
                  style={{
                    ...monthArrowButton,
                    opacity: selectedMonth === "all" ? 0.4 : 1,
                    cursor: selectedMonth === "all" ? "not-allowed" : "pointer",
                  }}
                  aria-label="Next month"
                >
                  →
                </button>
              </div>
            </div>

            <label style={compactControlGroup}>
              <span style={monthLabel}>STATE</span>
              <select
                value={stateFilter}
                onChange={(event) => setStateFilter(event.target.value)}
                style={monthSelect}
              >
                <option
                  value="all"
                  style={{ background: "#0b0b0d", color: "#ffffff" }}
                >
                  All States
                </option>
                {availableStates.map((state) => (
                  <option
                    key={state}
                    value={state}
                    style={{ background: "#0b0b0d", color: "#ffffff" }}
                  >
                    {state}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div style={filterRow}>
            {[
              { key: "all", label: `All (${activeOrders.length})` },
              { key: "pending", label: `Pending (${pendingCount})` },
              { key: "paid", label: `Ready (${paidCount})` },
              { key: "shipped", label: `Shipped (${shippedCount})` },
              { key: "delivered", label: `Delivered (${deliveredCount})` },
              { key: "cancelled", label: `Cancelled (${cancelledCount})` },
              { key: "closed", label: `Closed (${closedCount})` },
              { key: "deleted", label: `Deleted (${deletedOrders.length})` },
            ].map((item) => {
              const active = filter === item.key;

              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setFilter(item.key)}
                  style={{
                    ...filterButton,
                    borderColor: active
                      ? "#00ff99"
                      : "rgba(255,255,255,.10)",
                    background: active
                      ? "rgba(0,255,153,.10)"
                      : "transparent",
                    color: active
                      ? "#00ff99"
                      : "#a9abb3",
                  }}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          <div style={toolbarFootnote}>
            Search and filter the operational order record by month, state,
            and fulfillment status. Historical sales-tax snapshots remain unchanged.
          </div>
        </section>

        <section style={financialGrid}>
          <FinancialCard
            label="Visible Revenue"
            value={`$${visibleRevenue.toFixed(2)}`}
            accent="#00d9ff"
          />

          <FinancialCard
            label="Visible Costs"
            value={`$${visibleCosts.toFixed(2)}`}
            accent="#ffcc66"
          />

          <FinancialCard
            label="Visible Profit"
            value={`$${visibleProfit.toFixed(2)}`}
            accent={visibleProfit >= 0 ? "#00ff99" : "#ff6f6f"}
          />

          <FinancialCard
            label="Margin"
            value={`${visibleMargin.toFixed(1)}%`}
            accent={visibleMargin >= 15 ? "#00ff99" : "#ffcc00"}
          />

          <FinancialCard
            label="Discounts"
            value={`$${visibleDiscounts.toFixed(2)}`}
            accent="#ff75df"
          />

          <FinancialCard
            label="Average Order"
            value={`$${averageOrderValue.toFixed(2)}`}
            accent="#7df9ff"
          />

          <FinancialCard
            label="Sales Tax Collected"
            value={`$${visibleSalesTax.toFixed(2)}`}
            accent="#9ea7ff"
          />
        </section>

        <section style={ordersPanel}>
          <div style={ordersHeader}>
            <div>
              <p style={sectionEyebrow}>ORDER QUEUE</p>

              <h2 style={sectionTitle}>
                {filteredOrders.length} Visible Order
                {filteredOrders.length === 1 ? "" : "s"}
              </h2>

              <p style={ordersMonthCaption}>
                {formatMonthLabel(selectedMonth)}
              </p>
            </div>

            {(search || filter !== "all" || stateFilter !== "all") && (
              <button
                type="button"
                onClick={() => {
                  setSearch("");
                  setFilter("all");
                  setStateFilter("all");
                              }}
                style={clearButton}
              >
                Reset View
              </button>
            )}
          </div>

          {monthScopedOrders.length === 0 ? (
            <div style={emptyState}>
              <p style={muted}>
                No orders found for {formatMonthLabel(selectedMonth)}.
              </p>
            </div>
          ) : filteredOrders.length === 0 ? (
            <div style={emptyState}>
              <p style={muted}>No orders match this search or filter.</p>
            </div>
          ) : (
            <div style={orderGrid}>
              {filteredOrders.map((order) => {
                const isDeleting = deletingOrderId === order.id;
                const isMarkingPaid = markingPaidOrderId === order.id;
                const isPaid = order.status === "paid";
                const revenue = getOrderRevenue(order);
                const cost = getOrderCost(order);
                const profit = getOrderProfit(order);
                const margin = getOrderMargin(order);

                return (
                  <article
                    key={order.id}
                    style={{
                      ...orderCard,
                      opacity:
                        isDeleting
                          ? 0.55
                          : order.closed_at
                          ? 0.82
                          : 1,
                      borderColor:
                        order.closed_at
                          ? "rgba(158,167,255,.38)"
                          : "rgba(255,255,255,.12)",
                    }}
                  >
                    <div style={orderCardHeader}>
                      <div>
                        <Link
                          href={`/admin/orders/${order.id}`}
                          style={orderNumber}
                        >
                          {order.order_number}
                        </Link>

                        <p style={orderDate}>
                          {new Date(order.created_at).toLocaleString()}
                        </p>
                      </div>

                      <span style={getStatusBadgeStyle(order)}>
                        {getStatusLabel(order)}
                      </span>
                    </div>

                    <div style={customerBlock}>
                      <strong style={customerName}>
                        {order.customer_name}
                      </strong>

                      <span style={customerEmail}>
                        {order.customer_email}
                      </span>
                    </div>

                    <div style={lotSummaryBlock}>
                      <span style={lotSummaryLabel}>PRODUCT LOTS</span>

                      {(orderLotSummaries[order.id] || []).length > 0 ? (
                        <div style={lotSummaryList}>
                          {(orderLotSummaries[order.id] || []).map((lot) => (
                            <span key={lot} style={lotSummaryValue}>
                              {lot}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span style={lotSummaryMissing}>
                          No lot captured for this order
                        </span>
                      )}
                    </div>

                    <div style={orderMetrics}>
                      <OrderMetric
                        label="Revenue"
                        value={`$${revenue.toFixed(2)}`}
                        accent="#00d9ff"
                      />

                      <OrderMetric
                        label="Cost"
                        value={`$${cost.toFixed(2)}`}
                        accent="#ffcc66"
                      />

                      <OrderMetric
                        label="Profit"
                        value={`$${profit.toFixed(2)}`}
                        accent={profit >= 0 ? "#00ff99" : "#ff6f6f"}
                      />

                      <OrderMetric
                        label="Margin"
                        value={`${margin.toFixed(1)}%`}
                      />
                    </div>

                    <div style={orderMetaGrid}>
                      {order.is_internal_order && (
                        <MetaItem
                          label="Order Type"
                          value="INTERNAL · EXCLUDED"
                          accent="#ff75df"
                        />
                      )}

                      <MetaItem
                        label="State"
                        value={String(order.state || "—").toUpperCase()}
                        accent="#7df9ff"
                      />

                      <MetaItem
                        label="Sales Tax Collected"
                        value={`$${Number(order.sales_tax_amount || 0).toFixed(2)}`}
                        accent={
                          Number(order.sales_tax_amount || 0) > 0
                            ? "#9ea7ff"
                            : undefined
                        }
                      />

                      <MetaItem
                        label="Payment"
                        value={order.payment_method || "-"}
                      />
                      <MetaItem
                        label="Shipping"
                        value={
                          order.shipping_status ||
                          "not shipped"
                        }
                        accent={
                          order.shipping_status ===
                          "delivered"
                            ? "#00ff99"
                            : order.shipping_status ===
                                "out for delivery"
                            ? "#9ea7ff"
                            : order.shipping_status ===
                                "shipped"
                            ? "#00d9ff"
                            : order.shipping_status ===
                                "ready to ship"
                            ? "#ffcc00"
                            : undefined
                        }
                      />

                      <MetaItem
                        label="Tracking"
                        value={
                          order.tracking_number ||
                          "Not added"
                        }
                        accent={
                          order.tracking_number
                            ? "#7df9ff"
                            : undefined
                        }
                      />

                      <MetaItem
                        label="Order Access"
                        value={
                          order.closed_at
                            ? "Closed"
                            : "Open"
                        }
                        accent={
                          order.closed_at
                            ? "#9ea7ff"
                            : "#00ff99"
                        }
                      />

                      <MetaItem
                        label="Promo"
                        value={order.promo_code || "None"}
                        accent={order.promo_code ? "#00ff99" : undefined}
                      />

                      <MetaItem
                        label="Discount"
                        value={`$${Number(order.total_discount || 0).toFixed(2)}`}
                      />

                      <MetaItem
                        label="PugPoints"
                        value={String(Number(order.rewards_points_earned || 0))}
                      />
                    </div>

                    <div
                      className="order-action-row"
                      style={actionRow}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          void toggleClosed(
                            order
                          )
                        }
                        disabled={
                          Boolean(
                            order.deleted_at
                          ) ||
                          Boolean(
                            closingOrderId
                          )
                        }
                        title={
                          order.closed_at
                            ? "Reopen this order for editing"
                            : "Close and lock this order"
                        }
                        style={{
                          ...viewButton,
                          opacity:
                            order.deleted_at ||
                            closingOrderId
                              ? 0.45
                              : 1,
                        }}
                      >
                        {closingOrderId ===
                        order.id
                          ? "Saving..."
                          : order.closed_at
                          ? "Open"
                          : "Close"}
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          void togglePaymentStatus(
                            order.id
                          )
                        }
                        disabled={
                          Boolean(
                            order.closed_at
                          ) ||
                          Boolean(
                            order.deleted_at
                          ) ||
                          isMarkingPaid ||
                          Boolean(
                            markingPaidOrderId
                          ) ||
                          Boolean(
                            deletingOrderId
                          ) ||
                          Boolean(
                            cancellingOrderId
                          )
                        }
                        title={
                          order.closed_at
                            ? "Reopen this order before editing payment"
                            : isPaid
                            ? "Click to mark this order unpaid"
                            : "Click to mark this order paid"
                        }
                        style={{
                          ...paidButton,
                          opacity:
                            order.closed_at ||
                            order.deleted_at ||
                            isMarkingPaid ||
                            markingPaidOrderId ||
                            deletingOrderId ||
                            cancellingOrderId
                              ? 0.45
                              : 1,
                        }}
                      >
                        {isMarkingPaid
                          ? "Saving..."
                          : isPaid
                          ? "Paid ✓"
                          : "Mark Paid"}
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          openDeliveryPanel(
                            order
                          )
                        }
                        disabled={
                          Boolean(
                            order.closed_at
                          ) ||
                          Boolean(
                            order.deleted_at
                          )
                        }
                        title={
                          order.closed_at
                            ? "Reopen this order before editing delivery"
                            : "Update delivery status and tracking"
                        }
                        style={{
                          ...deliveryButton,
                          opacity:
                            order.closed_at ||
                            order.deleted_at
                              ? 0.45
                              : 1,
                        }}
                      >
                        {deliveryOrderId ===
                        order.id
                          ? "Hide"
                          : "Delivery"}
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          void toggleCancellation(
                            order
                          )
                        }
                        disabled={
                          Boolean(
                            order.closed_at
                          ) ||
                          Boolean(
                            order.deleted_at
                          ) ||
                          Boolean(
                            cancellingOrderId
                          )
                        }
                        title={
                          order.closed_at
                            ? "Reopen this order before changing cancellation"
                            : order.status ===
                              "cancelled"
                            ? "Restore the previous order status"
                            : "Cancel this order"
                        }
                        style={{
                          ...cancelButton,
                          opacity:
                            order.closed_at ||
                            order.deleted_at ||
                            cancellingOrderId
                              ? 0.45
                              : 1,
                        }}
                      >
                        {cancellingOrderId ===
                        order.id
                          ? "Saving..."
                          : order.status ===
                            "cancelled"
                          ? "Uncancel"
                          : "Cancel"}
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          void toggleDeleted(
                            order
                          )
                        }
                        disabled={
                          Boolean(
                            deletingOrderId
                          ) ||
                          Boolean(
                            restoringOrderId
                          ) ||
                          Boolean(
                            markingPaidOrderId
                          ) ||
                          Boolean(
                            cancellingOrderId
                          ) ||
                          Boolean(
                            closingOrderId
                          )
                        }
                        title={
                          order.deleted_at
                            ? "Restore this order"
                            : "Move this order to Recently Deleted"
                        }
                        style={{
                          ...deleteButton,
                          opacity:
                            deletingOrderId ||
                            restoringOrderId ||
                            markingPaidOrderId ||
                            cancellingOrderId ||
                            closingOrderId
                              ? 0.45
                              : 1,
                        }}
                      >
                        {deletingOrderId ===
                        order.id
                          ? "Moving..."
                          : restoringOrderId ===
                            order.id
                          ? "Restoring..."
                          : order.deleted_at
                          ? "Undelete"
                          : "Delete"}
                      </button>
                    </div>

                    {deliveryOrderId ===
                      order.id && (
                      <div style={deliveryPanel}>
                        <div style={deliveryPanelHeader}>
                          <div style={{ flex: "0 1 auto", minWidth: 0 }}>
                            <strong style={{ ...deliveryTitle, marginTop: 0, whiteSpace: "nowrap", fontSize: 16 }}>{order.order_number}</strong>
                          </div>

                          <div role="radiogroup" aria-label="Shipping carrier" style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8, flex: "1 1 auto", minWidth: 0, flexWrap: "nowrap" }}>
                            {(["usps", "ups"] as const).map((carrier) => (
                              <label key={carrier} style={{ display: "inline-flex", alignItems: "center", gap: 5, cursor: "pointer", border: shippingCarrier === carrier ? "1px solid #7df9ff" : "1px solid rgba(255,255,255,.22)", borderRadius: 20, padding: "5px 9px", background: shippingCarrier === carrier ? "rgba(125,249,255,.12)" : "rgba(255,255,255,.04)", color: "#fff", fontSize: 12, fontWeight: 800, whiteSpace: "nowrap" }}>
                                <input type="radio" name={`carrier-${order.id}`} value={carrier} checked={shippingCarrier === carrier} onChange={() => setShippingCarrier(carrier)} style={{ accentColor: "#7df9ff", width: 13, height: 13, margin: 0 }} />
                                {carrier.toUpperCase()}
                              </label>
                            ))}
                          </div>

                          <button
                            type="button"
                            aria-label="Close delivery panel"
                            onClick={() => {
                              setDeliveryOrderId(null);
                              setScannerOpen(false);
                            }}
                            style={{ ...deliveryCloseButton, flex: "0 0 27px" }}
                          >
                            ×
                          </button>
                        </div>

                        <div className="quick-delivery-grid" style={deliveryGrid}>
                          <label style={deliveryField}>
                            <span style={deliveryLabel}>
                              Shipping Status
                            </span>

                            <select
                              value={deliveryStatus}
                              onChange={(event) =>
                                setDeliveryStatus(
                                  event.target.value
                                )
                              }
                              style={deliveryInput}
                            >
                              <option value="not shipped">
                                Not Shipped
                              </option>

                              <option value="ready to ship">
                                Ready to Ship
                              </option>

                              <option value="processed">
                                Processed — Tracking Required · Sends Email
                              </option>

                              <option value="shipped">
                                Shipped — Tracking Required
                              </option>

                              <option value="out for delivery">
                                Out for Delivery
                              </option>

                              <option value="delivered">
                                Delivered
                              </option>
                            </select>
                          </label>

                          <label style={deliveryField}>
                            <span style={deliveryLabel}>
                              Tracking Number
                            </span>

                            <input
                              value={trackingNumber}
                              onChange={(event) =>
                                setTrackingNumber(
                                  event.target.value
                                )
                              }
                              placeholder="Scan or enter tracking"
                              style={deliveryInput}
                            />
                          </label>
                        </div>

                        <div className="delivery-action-row" style={deliveryActions}>
                          <button
                            type="button"
                            onClick={() =>
                              void saveDeliveryUpdate()
                            }
                            disabled={savingDelivery}
                            style={{
                              ...saveDeliveryButton,
                              opacity:
                                savingDelivery
                                  ? 0.6
                                  : 1,
                            }}
                          >
                            {savingDelivery
                              ? "Saving..."
                              : "Save Delivery"}
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              setScannerOpen(
                                (
                                  current
                                ) =>
                                  !current
                              )
                            }
                            style={scanButton}
                          >
                            {scannerOpen
                              ? "Close Scanner"
                              : "Scan Tracking Code"}
                          </button>
                        </div>

                        <button
                          type="button"
                          onClick={() =>
                            void saveDeliveryUpdate(
                              order.id,
                              "shipped",
                              trackingNumber,
                              true
                            )
                          }
                          disabled={
                            savingDelivery ||
                            !trackingNumber.trim()
                          }
                          title={
                            !trackingNumber.trim()
                              ? "Enter or scan a tracking number first"
                              : "Mark this order shipped and send the customer an email and SMS"
                          }
                          style={{
                            ...shipNotifyButton,
                            opacity:
                              savingDelivery ||
                              !trackingNumber.trim()
                                ? 0.5
                                : 1,
                            cursor:
                              savingDelivery ||
                              !trackingNumber.trim()
                                ? "not-allowed"
                                : "pointer",
                          }}
                        >
                          {savingDelivery
                            ? "Shipping..."
                            : "Mark Shipped & Notify Customer"}
                        </button>

                        {order.status === "paid" && !order.is_internal_order &&
                          ["processed", "shipped", "out for delivery", "delivered"].includes(String(order.shipping_status || "").trim().toLowerCase()) && (
                          <button
                            type="button"
                            onClick={() => void saveDeliveryUpdate(
                              order.id,
                              String(order.shipping_status || "").trim().toLowerCase(),
                              trackingNumber,
                              false,
                              shippingCarrier,
                              true
                            )}
                            disabled={savingDelivery || !trackingNumber.trim() || !shippingCarrier}
                            style={{
                              ...shipNotifyButton,
                              opacity: savingDelivery || !trackingNumber.trim() || !shippingCarrier ? 0.5 : 1,
                            }}
                            title="Save corrected tracking and carrier, then resend the customer email without changing fulfillment status"
                          >
                            {savingDelivery ? "Saving..." : "Update Tracking & Resend Email"}
                          </button>
                        )}

                        {scannerOpen && (
                          <div style={scannerPanel}>
                            <p style={scannerInstructions}>
                              Point the camera at the tracking barcode. A successful scan saves the tracking number and shipping status. Select USPS or UPS before saving or notifying the customer. Use Mark Shipped & Notify Customer to send the shipping email and SMS.
                            </p>

                            <div
                              id={`tracking-scanner-${order.id}`}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
        <style jsx>{`
          @media (max-width: 680px) {
            .quick-delivery-grid {
              grid-template-columns: minmax(0, 1fr) !important;
            }

            .order-action-row {
              grid-template-columns:
                repeat(2, minmax(0, 1fr)) !important;
            }

            .delivery-action-row {
              grid-template-columns:
                minmax(0, 1fr) !important;
            }
          }
        `}</style>
      </div>
    </main>
  );
}

function getStatusLabel(order: Order) {
  if (order.deleted_at) return "DELETED";
  if (order.closed_at) return "CLOSED";
  if (order.status === "cancelled") return "CANCELLED";
  if (order.shipping_status === "delivered") return "DELIVERED";
  if (order.shipping_status === "out for delivery") return "OUT FOR DELIVERY";
  if (order.shipping_status === "shipped") return "SHIPPED";
  if (order.shipping_status === "ready to ship") return "READY TO SHIP";
  if (order.status === "paid") return "PAID";
  return "PENDING";
}

function getStatusBadgeStyle(order: Order) {
  const deleted = Boolean(order.deleted_at);
  const cancelled = order.status === "cancelled";
  const shippingStatus =
    order.shipping_status || "not shipped";

  let background = "rgba(255,77,77,.12)";
  let color = "#ff4d4d";

  if (deleted) {
    background = "rgba(184,188,196,.10)";
    color = "#b8bcc4";
  } else if (order.closed_at) {
    background = "rgba(158,167,255,.10)";
    color = "#9ea7ff";
  } else if (cancelled) {
    background = "rgba(255,111,111,.10)";
    color = "#ff7f7f";
  } else if (shippingStatus === "delivered") {
    background = "rgba(0,255,153,.12)";
    color = "#00ff99";
  } else if (shippingStatus === "out for delivery") {
    background = "rgba(158,167,255,.12)";
    color = "#9ea7ff";
  } else if (shippingStatus === "shipped") {
    background = "rgba(0,217,255,.12)";
    color = "#00d9ff";
  } else if (shippingStatus === "ready to ship") {
    background = "rgba(255,204,0,.12)";
    color = "#ffcc00";
  } else if (order.status === "paid") {
    background = "rgba(255,191,0,.12)";
    color = "#ffcc00";
  }

  return {
    padding: "7px 11px",
    borderRadius: 999,
    fontWeight: 900,
    fontSize: 12,
    background,
    color,
  };
}

function StatCard({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent: string;
}) {
  return (
    <div
      style={{
        ...statCard,
        borderColor: `${accent}55`,
        boxShadow: `0 0 18px ${accent}18`,
      }}
    >
      <span style={{ ...statLabel, color: accent }}>{label}</span>
      <strong style={statValue}>{value}</strong>
    </div>
  );
}

function FinancialCard({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent: string;
}) {
  return (
    <div style={financialCard}>
      <span style={financialLabel}>{label}</span>
      <strong style={{ ...financialValue, color: accent }}>{value}</strong>
    </div>
  );
}

function OrderMetric({
  label,
  value,
  accent = "#ffffff",
}: {
  label: string;
  value: string;
  accent?: string;
}) {
  return (
    <div style={orderMetric}>
      <span style={metricLabel}>{label}</span>
      <strong style={{ color: accent }}>{value}</strong>
    </div>
  );
}

function MetaItem({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent?: string;
}) {
  return (
    <div style={metaItem}>
      <span style={metaLabel}>{label}</span>
      <strong style={{ color: accent || "#ffffff" }}>{value}</strong>
    </div>
  );
}

const pageStyle = {
  minHeight: "100vh",
  padding: "clamp(18px, 3vw, 34px)",
  background:
    "radial-gradient(circle at 12% 0%, rgba(255,69,216,.055), transparent 26%), radial-gradient(circle at 88% 4%, rgba(0,217,255,.055), transparent 26%), #030305",
  color: "#ffffff",
};

const container = {
  width: "100%",
  maxWidth: 1480,
  margin: "0 auto",
};

const heroPanel = {
  position: "relative" as const,
  overflow: "hidden",
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 24,
  padding: "clamp(22px, 3vw, 30px)",
  border: "1px solid rgba(255,255,255,.10)",
  borderRadius: 22,
  background:
    "linear-gradient(135deg, rgba(255,69,216,.10), rgba(0,217,255,.065) 46%, rgba(0,255,153,.055))",
  boxShadow:
    "0 24px 70px rgba(0,0,0,.34), inset 0 1px 0 rgba(255,255,255,.04)",
  flexWrap: "wrap" as const,
};

const heroGlowPink = {
  position: "absolute" as const,
  width: 260,
  height: 260,
  top: -150,
  left: -70,
  borderRadius: "50%",
  background: "rgba(255,69,216,.14)",
  filter: "blur(55px)",
  pointerEvents: "none" as const,
};

const heroGlowCyan = {
  position: "absolute" as const,
  width: 280,
  height: 280,
  right: -90,
  bottom: -175,
  borderRadius: "50%",
  background: "rgba(0,217,255,.13)",
  filter: "blur(60px)",
  pointerEvents: "none" as const,
};

const heroCopy = {
  position: "relative" as const,
  zIndex: 1,
  minWidth: 0,
};

const heroTopline = {
  marginBottom: 10,
  display: "flex",
  alignItems: "center",
  gap: 8,
  flexWrap: "wrap" as const,
};

const heroPill = {
  padding: "5px 8px",
  border: "1px solid rgba(255,69,216,.34)",
  borderRadius: 999,
  background: "rgba(255,69,216,.08)",
  color: "#ff75df",
  fontSize: 9,
  fontWeight: 1000,
  letterSpacing: ".10em",
};

const heroLiveDot = {
  color: "#00ff99",
  fontSize: 9,
  fontWeight: 1000,
  letterSpacing: ".08em",
};

const heroActions = {
  position: "relative" as const,
  zIndex: 1,
  display: "flex",
  gap: 9,
  flexWrap: "wrap" as const,
};

const eyebrow = {
  margin: 0,
  color: "#00d9ff",
  fontSize: 13,
  fontWeight: 900,
  letterSpacing: ".15em",
};

const pageTitle = {
  margin: "5px 0 0",
  color: "#ffffff",
  fontSize: "clamp(34px, 4.4vw, 52px)",
  letterSpacing: "-.04em",
  lineHeight: .98,
  textShadow: "0 0 28px rgba(0,217,255,.08)",
};

const subtitle = {
  maxWidth: 760,
  margin: "11px 0 0",
  color: "#9aa0aa",
  fontSize: 14,
  lineHeight: 1.55,
};

const headerLinks = {
  display: "flex",
  gap: 10,
  flexWrap: "wrap" as const,
};

const primaryLink = {
  minHeight: 40,
  padding: "9px 14px",
  display: "grid",
  placeItems: "center",
  border: "1px solid rgba(0,255,153,.50)",
  borderRadius: 11,
  background:
    "linear-gradient(135deg, rgba(0,255,153,.18), rgba(0,217,255,.10))",
  color: "#00ff99",
  boxShadow: "0 0 22px rgba(0,255,153,.08)",
  textDecoration: "none",
  fontSize: 12,
  fontWeight: 950,
};

const secondaryLink = {
  minHeight: 40,
  padding: "9px 14px",
  display: "grid",
  placeItems: "center",
  border: "1px solid rgba(0,217,255,.28)",
  borderRadius: 11,
  background:
    "linear-gradient(135deg, rgba(0,217,255,.08), rgba(255,69,216,.05))",
  color: "#7df9ff",
  textDecoration: "none",
  fontSize: 12,
  fontWeight: 900,
};

const noticeBanner = {
  marginTop: 18,
  padding: "14px 16px",
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 12,
  border: "1px solid rgba(0,255,153,.45)",
  borderRadius: 12,
  background: "rgba(0,255,153,.08)",
  color: "#00ff99",
  fontSize: 16,
  fontWeight: 800,
};

const noticeClose = {
  border: 0,
  background: "transparent",
  color: "#00ff99",
  fontSize: 22,
  cursor: "pointer",
};

const overviewPanel = {
  marginTop: 18,
  padding: 18,
  border: "1px solid rgba(255,255,255,.09)",
  borderRadius: 18,
  background:
    "linear-gradient(145deg, rgba(10,10,15,.97), rgba(5,5,8,.99))",
  boxShadow: "0 18px 52px rgba(0,0,0,.24)",
};

const overviewHeader = {
  marginBottom: 13,
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 12,
  flexWrap: "wrap" as const,
};

const overviewBadge = {
  padding: "6px 9px",
  border: "1px solid rgba(0,217,255,.24)",
  borderRadius: 999,
  background: "rgba(0,217,255,.055)",
  color: "#7df9ff",
  fontSize: 9,
  fontWeight: 950,
  letterSpacing: ".06em",
};

const statsGrid = {
  display: "grid",
  gridTemplateColumns: "repeat(9, minmax(0, 1fr))",
  gap: 8,
};

const statCard = {
  position: "relative" as const,
  overflow: "hidden",
  minWidth: 0,
  minHeight: 82,
  padding: "11px 10px",
  display: "grid",
  alignContent: "center",
  gap: 5,
  border: "1px solid",
  borderRadius: 12,
  background:
    "linear-gradient(145deg, rgba(255,255,255,.035), rgba(255,255,255,.012))",
  boxShadow: "inset 0 1px 0 rgba(255,255,255,.025)",
};

const statLabel = {
  color: "#858b96",
  fontSize: 8,
  fontWeight: 950,
  letterSpacing: ".05em",
  lineHeight: 1.2,
  textTransform: "uppercase" as const,
};

const statValue = {
  fontSize: "clamp(18px, 1.6vw, 25px)",
  lineHeight: 1,
  whiteSpace: "nowrap" as const,
};

const toolbarPanel = {
  marginTop: 18,
  padding: 18,
  display: "grid",
  gap: 14,
  border: "1px solid rgba(255,255,255,.09)",
  borderRadius: 18,
  background:
    "linear-gradient(145deg, rgba(10,10,15,.97), rgba(5,5,8,.99))",
  boxShadow: "0 18px 52px rgba(0,0,0,.22)",
};

const toolbarHeadingRow = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 12,
  flexWrap: "wrap" as const,
};

const toolbarEyebrow = {
  margin: 0,
  color: "#ff75df",
  fontSize: 9,
  fontWeight: 1000,
  letterSpacing: ".12em",
};

const toolbarTitle = {
  margin: "3px 0 0",
  color: "#ffffff",
  fontSize: 18,
};

const currentViewBadge = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  padding: "6px 9px",
  border: "1px solid rgba(255,255,255,.08)",
  borderRadius: 9,
  background: "rgba(255,255,255,.02)",
  color: "#7f858f",
  fontSize: 9,
};

const currentViewLabel = {
  color: "#5f6570",
  fontWeight: 1000,
  letterSpacing: ".08em",
};

const controlGrid = {
  display: "grid",
  gridTemplateColumns:
    "minmax(360px, 2.2fr) minmax(240px, 1fr) minmax(150px, .65fr)",
  gap: 10,
  alignItems: "end",
};

const searchGroup = {
  minWidth: 0,
  display: "grid",
  gap: 6,
};

const searchLabel = {
  color: "#858b94",
  fontSize: 9,
  fontWeight: 1000,
  letterSpacing: ".08em",
  textTransform: "uppercase" as const,
};

const searchInput = {
  width: "100%",
  minHeight: 44,
  boxSizing: "border-box" as const,
  padding: "11px 13px",
  border: "1px solid rgba(0,217,255,.20)",
  borderRadius: 11,
  outline: "none",
  background:
    "linear-gradient(145deg, rgba(0,217,255,.04), rgba(255,255,255,.015))",
  color: "#ffffff",
  fontSize: 13,
  boxShadow: "inset 0 1px 0 rgba(255,255,255,.025)",
};

const compactControlGroup = {
  minWidth: 0,
  display: "grid",
  gap: 6,
};

const toolbarFootnote = {
  paddingTop: 9,
  borderTop: "1px solid rgba(255,255,255,.055)",
  color: "#5e646e",
  fontSize: 9,
  lineHeight: 1.45,
};

const monthToolbar = {
  flex: "1 1 560px",
  minWidth: 0,
  padding: 12,
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 14,
  flexWrap: "wrap" as const,
  border: "1px solid rgba(0,217,255,.24)",
  borderRadius: 14,
  background:
    "linear-gradient(135deg, rgba(0,217,255,.055), rgba(255,69,216,.035))",
};

const monthPickerGroup = {
  display: "grid",
  gap: 8,
};

const monthLabel = {
  color: "#8f8f98",
  fontSize: 11,
  fontWeight: 900,
  letterSpacing: ".12em",
};

const monthControls = {
  display: "grid",
  gridTemplateColumns: "36px minmax(0, 1fr) 36px",
  gap: 6,
  alignItems: "center",
};

const monthSelect = {
  width: "100%",
  minHeight: 44,
  boxSizing: "border-box" as const,
  padding: "10px 11px",
  border: "1px solid rgba(255,69,216,.18)",
  borderRadius: 11,
  background:
    "linear-gradient(145deg, rgba(255,69,216,.035), rgba(255,255,255,.012))",
  color: "#ffffff",
  colorScheme: "dark",
  fontSize: 12,
  fontWeight: 800,
  outline: "none",
};

const monthArrowButton = {
  minHeight: 44,
  border: "1px solid rgba(0,217,255,.20)",
  borderRadius: 11,
  background: "rgba(0,217,255,.04)",
  color: "#7df9ff",
  fontSize: 16,
  fontWeight: 950,
};

const monthSummary = {
  display: "grid",
  justifyItems: "end",
  gap: 2,
};

const monthSummaryEyebrow = {
  color: "#8f8f98",
  fontSize: 10,
  fontWeight: 900,
  letterSpacing: ".12em",
};

const monthSummaryTitle = {
  color: "#00ff99",
  fontSize: 22,
};

const monthSummaryMeta = {
  color: "#b8b8c1",
  fontSize: 13,
};

const ordersMonthCaption = {
  margin: "5px 0 0",
  color: "#00ff99",
  fontSize: 13,
  fontWeight: 900,
  letterSpacing: ".05em",
};

const filterRow = {
  display: "flex",
  gap: 6,
  flexWrap: "wrap" as const,
};

const filterButton = {
  minHeight: 32,
  padding: "6px 10px",
  border: "1px solid",
  borderRadius: 999,
  fontSize: 9,
  fontWeight: 900,
  letterSpacing: ".02em",
  cursor: "pointer",
  transition: "all .18s ease",
};

const financialGrid = {
  marginTop: 18,
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(185px, 1fr))",
  gap: 14,
};

const financialCard = {
  padding: 18,
  display: "grid",
  gap: 7,
  border: "1px solid rgba(255,255,255,.11)",
  borderRadius: 14,
  background: "rgba(255,255,255,.03)",
};

const financialLabel = {
  color: "#a7a7af",
  fontSize: 13,
  fontWeight: 900,
  textTransform: "uppercase" as const,
};

const financialValue = {
  fontSize: 28,
};

const ordersPanel = {
  marginTop: 22,
  padding: "clamp(18px, 3vw, 24px)",
  border: "1px solid rgba(0,217,255,.32)",
  borderRadius: 18,
  background:
    "linear-gradient(145deg, rgba(8,8,12,.96), rgba(15,8,18,.94))",
};

const ordersHeader = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 14,
  flexWrap: "wrap" as const,
  marginBottom: 18,
};

const sectionEyebrow = {
  margin: 0,
  color: "#ff75df",
  fontSize: 9,
  fontWeight: 1000,
  letterSpacing: ".12em",
};

const sectionTitle = {
  margin: "4px 0 0",
  color: "#ffffff",
  fontSize: 20,
  lineHeight: 1.1,
};

const clearButton = {
  minHeight: 44,
  padding: "10px 14px",
  border: "1px solid rgba(255,69,216,.44)",
  borderRadius: 9,
  background: "rgba(255,69,216,.07)",
  color: "#ff75df",
  fontSize: 15,
  fontWeight: 900,
  cursor: "pointer",
};

const emptyState = {
  padding: 28,
  display: "grid",
  justifyItems: "center",
  border: "1px dashed rgba(0,217,255,.28)",
  borderRadius: 12,
};

const muted = {
  color: "#a7a7af",
  fontSize: 16,
  lineHeight: 1.6,
};

const orderGrid = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 360px), 1fr))",
  gap: 16,
};

const orderCard = {
  padding: 18,
  display: "grid",
  gap: 16,
  border: "1px solid rgba(255,255,255,.12)",
  borderRadius: 15,
  background: "rgba(0,0,0,.26)",
  boxShadow: "0 0 18px rgba(0,217,255,.05)",
};

const orderCardHeader = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "flex-start",
  gap: 12,
};

const orderNumber = {
  color: "#ff75df",
  textDecoration: "none",
  fontSize: 21,
  fontWeight: 900,
  overflowWrap: "anywhere" as const,
};

const orderDate = {
  margin: "6px 0 0",
  color: "#8f8f98",
  fontSize: 13,
};

const customerBlock = {
  display: "grid",
  gap: 4,
};

const customerName = {
  fontSize: 19,
};

const customerEmail = {
  color: "#b1b1b8",
  overflowWrap: "anywhere" as const,
};

const lotSummaryBlock = {
  padding: 12,
  display: "grid",
  gap: 7,
  border: "1px solid rgba(0,217,255,.18)",
  borderRadius: 11,
  background: "rgba(0,217,255,.035)",
};

const lotSummaryLabel = {
  color: "#7df9ff",
  fontSize: 10,
  fontWeight: 900,
  letterSpacing: ".11em",
};

const lotSummaryList = {
  display: "grid",
  gap: 4,
};

const lotSummaryValue = {
  color: "#ffffff",
  fontSize: 13,
  fontWeight: 800,
  overflowWrap: "anywhere" as const,
};

const lotSummaryMissing = {
  color: "#777984",
  fontSize: 12,
};

const orderMetrics = {
  display: "grid",
  gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
  gap: 10,
};

const orderMetric = {
  padding: 13,
  display: "grid",
  gap: 5,
  border: "1px solid rgba(255,255,255,.08)",
  borderRadius: 10,
  background: "rgba(255,255,255,.025)",
};

const metricLabel = {
  color: "#8f8f98",
  fontSize: 11,
  fontWeight: 900,
  textTransform: "uppercase" as const,
};

const orderMetaGrid = {
  display: "grid",
  gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
  gap: 10,
};

const metaItem = {
  minWidth: 0,
  display: "grid",
  gap: 4,
};

const metaLabel = {
  color: "#8f8f98",
  fontSize: 11,
  fontWeight: 900,
  textTransform: "uppercase" as const,
};

const actionRow = {
  display: "grid",
  gridTemplateColumns:
    "repeat(5, minmax(0, 1fr))",
  gap: 7,
  alignItems: "stretch",
};





const deliveryPanel = {
  padding: 16,
  display: "grid",
  gap: 14,
  border: "1px solid rgba(0,217,255,.32)",
  borderRadius: 13,
  background:
    "linear-gradient(145deg, rgba(0,217,255,.055), rgba(255,69,216,.045))",
};

const deliveryPanelHeader = {
  display: "flex" as const,
  alignItems: "center" as const,
  justifyContent: "space-between" as const,
  gap: 8,
  flexWrap: "nowrap" as const,
  minWidth: 0,
};

const deliveryEyebrow = {
  display: "block",
  color: "#00d9ff",
  fontSize: 10,
  fontWeight: 900,
  letterSpacing: ".12em",
};

const deliveryTitle = {
  display: "block",
  marginTop: 4,
  color: "#ffffff",
  fontSize: 18,
};

const deliveryCloseButton = {
  width: 27,
  height: 27,
  flexShrink: 0,
  padding: 0,
  lineHeight: 1,
  border: "1px solid rgba(255,255,255,.16)",
  borderRadius: 9,
  background: "rgba(255,255,255,.04)",
  color: "#ffffff",
  fontSize: 17,
  cursor: "pointer",
};

const deliveryGrid = {
  display: "grid",
  gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
  gap: 12,
};

const deliveryField = {
  minWidth: 0,
  display: "grid",
  gap: 6,
};

const deliveryLabel = {
  color: "#cfcfd6",
  fontSize: 13,
  fontWeight: 900,
};

const deliveryInput = {
  width: "100%",
  minWidth: 0,
  minHeight: 48,
  boxSizing: "border-box" as const,
  padding: "12px 13px",
  border: "1px solid rgba(255,255,255,.16)",
  borderRadius: 9,
  background: "#050507",
  color: "#ffffff",
  fontSize: 15,
};

const deliveryActions = {
  display: "grid",
  gridTemplateColumns:
    "repeat(2, minmax(0, 1fr))",
  gap: 10,
  alignItems: "stretch",
};



const scannerPanel = {
  padding: 14,
  border: "1px solid rgba(255,69,216,.28)",
  borderRadius: 12,
  background: "rgba(0,0,0,.38)",
};

const scannerInstructions = {
  margin: "0 0 12px",
  color: "#b7b7bf",
  fontSize: 13,
  lineHeight: 1.6,
};


const actionButtonBase = {
  minHeight: 40,
  minWidth: 0,
  width: "100%",
  padding: "7px 8px",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 4,
  boxSizing: "border-box" as const,
  borderRadius: 9,
  fontSize: 12,
  fontWeight: 900,
  lineHeight: 1.15,
  whiteSpace: "nowrap" as const,
  textAlign: "center" as const,
  textDecoration: "none",
  cursor: "pointer",
  transition:
    "transform .16s ease, border-color .16s ease, background .16s ease, opacity .16s ease",
};

const viewButton = {
  ...actionButtonBase,
  border: "1px solid rgba(0,217,255,.52)",
  background:
    "linear-gradient(180deg, rgba(0,217,255,.13), rgba(0,217,255,.06))",
  color: "#7df9ff",
};

const paidButton = {
  ...actionButtonBase,
  border: "1px solid rgba(0,255,153,.52)",
  background:
    "linear-gradient(180deg, rgba(0,255,153,.14), rgba(0,255,153,.06))",
  color: "#00ff99",
};

const deliveryButton = {
  ...actionButtonBase,
  border: "1px solid rgba(0,217,255,.52)",
  background:
    "linear-gradient(180deg, rgba(0,217,255,.13), rgba(0,217,255,.06))",
  color: "#7df9ff",
};

const restoreButton = {
  ...actionButtonBase,
  border: "1px solid rgba(0,255,153,.52)",
  background:
    "linear-gradient(180deg, rgba(0,255,153,.14), rgba(0,255,153,.06))",
  color: "#00ff99",
};

const cancelButton = {
  ...actionButtonBase,
  border: "1px solid rgba(255,204,0,.54)",
  background:
    "linear-gradient(180deg, rgba(255,204,0,.14), rgba(255,204,0,.06))",
  color: "#ffcc00",
};

const deleteButton = {
  ...actionButtonBase,
  border: "1px solid rgba(255,93,93,.56)",
  background:
    "linear-gradient(180deg, rgba(255,93,93,.14), rgba(255,93,93,.06))",
  color: "#ff8585",
};

const saveDeliveryButton = {
  ...actionButtonBase,
  border: "1px solid rgba(0,255,153,.52)",
  background:
    "linear-gradient(180deg, rgba(0,255,153,.14), rgba(0,255,153,.06))",
  color: "#00ff99",
};

const shipNotifyButton = {
  width: "100%",
  minHeight: 54,
  padding: "13px 18px",
  border:
    "1px solid rgba(0,255,153,.72)",
  borderRadius: 10,
  background:
    "linear-gradient(180deg, rgba(46,234,111,.22), rgba(25,184,87,.16))",
  color: "#00ff99",
  fontSize: 16,
  fontWeight: 900,
  letterSpacing: ".01em",
  boxShadow:
    "0 0 18px rgba(0,255,153,.08)",
};

const scanButton = {
  ...actionButtonBase,
  border: "1px solid rgba(255,69,216,.52)",
  background:
    "linear-gradient(180deg, rgba(255,69,216,.14), rgba(255,69,216,.06))",
  color: "#ff75df",
};