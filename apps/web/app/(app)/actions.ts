"use server";

import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { toResult, type ActionResult } from "../../lib/action-result";
import { ACTIVE_WORKSPACE_COOKIE, getCtx, requireManager, type Ctx } from "../../lib/services/ctx";
import * as appts from "../../lib/services/appointments";
import * as catalog from "../../lib/services/catalog";
import * as clients from "../../lib/services/clients";
import * as helcim from "../../lib/services/helcim-connection";
import * as chat from "../../lib/services/messages";
import * as hours from "../../lib/services/hours";
import * as orders from "../../lib/services/orders";
import * as refunds from "../../lib/services/refunds";
import * as pay from "../../lib/services/pay";
import * as products from "../../lib/services/products";
import * as settings from "../../lib/services/settings";
import * as team from "../../lib/services/team";
import * as clock from "../../lib/services/timeclock";
import * as timeoff from "../../lib/services/timeoff";

// Thin wrappers: build ctx, call a service, refresh the pages.

async function run(fn: (ctx: Ctx) => Promise<{ message: string; id?: string; data?: string }>): Promise<ActionResult> {
  const ctx = await getCtx();
  return toResult(() => fn(ctx));
}

// Team
export const setTemporaryPasswordAction = async (input: unknown) => run((c) => team.setTemporaryPassword(c, input));
export const inviteAction = async (input: unknown) => run((c) => team.createInvite(c, input));
export const revokeInviteAction = async (input: unknown) => run((c) => team.revokeInvite(c, input));
export const updateMemberAction = async (input: unknown) => run((c) => team.updateMember(c, input));
export const removeMemberAction = async (input: unknown) => run((c) => team.removeMember(c, input));

// Services menu
export const saveServiceAction = async (input: unknown) => run((c) => catalog.saveService(c, input));
export const archiveServiceAction = async (input: unknown) => run((c) => catalog.archiveService(c, input));
export const saveCategoryAction = async (input: unknown) => run((c) => catalog.saveCategory(c, input));
export const deleteCategoryAction = async (input: unknown) => run((c) => catalog.deleteCategory(c, input));
export const saveStaffOverrideAction = async (input: unknown) => run((c) => catalog.saveStaffOverride(c, input));

// Card payments (Helcim)
export const saveHelcimConnectionAction = async (input: unknown) => run((c) => helcim.saveHelcimConnection(c, input));
export const saveHelcimDeviceAction = async (input: unknown) => run((c) => helcim.saveHelcimDevice(c, input));

// Products and stock
export const saveProductAction = async (input: unknown) => run((c) => products.saveProduct(c, input));
export const archiveProductAction = async (input: unknown) => run((c) => products.archiveProduct(c, input));
export const adjustStockAction = async (input: unknown) => run((c) => products.adjustStock(c, input));
/** A read, so it skips the page refresh that run() does. */
export const productDescriptionAction = async (input: unknown) => {
  const ctx = await getCtx();
  return toResult(() => products.getProductDescription(ctx, input), false);
};

// Register
export const createOrderAction = async (input: unknown) => run((c) => orders.createOrder(c, input));
export const payWithCashAction = async (input: unknown) => run((c) => orders.payWithCash(c, input));
export const chargeCardAction = async (input: unknown) => run((c) => orders.chargeCard(c, input));
export const abandonPaymentAction = async (input: unknown) => run((c) => orders.abandonPayment(c, input));
export const emailReceiptAction = async (input: unknown) => run((c) => orders.emailReceipt(c, input));
export const fulfillOrderAction = async (input: unknown) => run((c) => orders.fulfillOrder(c, input));
export const resolveReviewAction = async (input: unknown) => run((c) => orders.resolveReview(c, input));
async function clientIp() {
  const h = await headers();
  return (h.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || undefined;
}
export const refundOrderAction = async (input: unknown) => {
  const ipAddress = await clientIp();
  return run((c) => refunds.refundOrder(c, { ...(input as object), ipAddress }));
};
export const retryRefundAction = async (input: unknown) => {
  const ipAddress = await clientIp();
  return run((c) => refunds.retryRefund(c, { ...(input as object), ipAddress }));
};
export const resolvePendingRefundAction = async (input: unknown) => run((c) => refunds.resolvePendingRefund(c, input));
export const cancelOrderAction = async (input: unknown) => run((c) => orders.cancelOrder(c, input));
/** Polled by the register while a card payment is waiting. Does not refresh the page. */
export async function orderStatusAction(orderId: string) {
  const ctx = await getCtx();
  await orders.reapStalePayments(ctx.workspace.id);
  const r = await orders.getOrder(ctx, String(orderId));
  if (!r) return null;
  return { status: r.order.status, paymentStatus: r.payment?.status ?? null, needsReview: r.payment?.needsReview ?? false };
}

// Hours
export const saveBusinessHoursAction = async (input: unknown) => run((c) => hours.saveBusinessHours(c, input));
export const saveStaffHoursAction = async (input: unknown) => run((c) => hours.saveStaffHours(c, input));
export const saveOverrideAction = async (input: unknown) => run((c) => hours.saveOverride(c, input));
export const deleteOverrideAction = async (input: unknown) => run((c) => hours.deleteOverride(c, input));

// Clients
export const saveClientAction = async (input: unknown) => run((c) => clients.saveClient(c, input));
export const archiveClientAction = async (input: unknown) => run((c) => clients.archiveClient(c, input));
/** Owners and managers only. Checked here and again in the service. */
export async function deleteClientAction(input: unknown) {
  const ctx = await getCtx();
  return toResult(async () => {
    requireManager(ctx);
    const r = await clients.deleteClient(ctx, input);
    return { message: r.message };
  });
}
export async function searchClientsAction(q: string) {
  const ctx = await getCtx();
  const rows = await clients.searchClients(ctx, String(q ?? "").slice(0, 100), 12);
  return rows.map((r) => ({ id: r.id, name: clients.clientName(r), email: r.email, phone: clients.formatPhone(r.phone) }));
}

// Appointments
export const bookAction = async (input: unknown) => run((c) => appts.bookByStaff(c, input));
export const rescheduleAction = async (input: unknown) => run((c) => appts.rescheduleByStaff(c, input));
export const setStatusAction = async (input: unknown) => run((c) => appts.setStatus(c, input));
export const saveStaffNoteAction = async (input: unknown) => run((c) => appts.saveStaffNote(c, input));

/** Open times for the booking dialog (staff side: working hours, no lead time). */
export async function staffSlotsAction(input: { serviceId: string; membershipId: string; day: string; excludeAppointmentId?: string }) {
  const ctx = await getCtx();
  const res = await appts.availability(ctx.workspace, { serviceId: input.serviceId, staffId: input.membershipId, day: input.day, now: new Date(0), online: false, excludeAppointmentId: input.excludeAppointmentId });
  return res?.slots[0]?.starts ?? [];
}

// Time clock
export const clockInAction = async () => run((c) => clock.clockIn(c));
export const clockOutAction = async () => run((c) => clock.clockOut(c));
export const startBreakAction = async (input: unknown) => run((c) => clock.startBreak(c, input));
export const endBreakAction = async () => run((c) => clock.endBreak(c));
export const saveEntryAction = async (input: unknown) => run((c) => clock.saveEntry(c, input));
export const deleteEntryAction = async (input: unknown) => run((c) => clock.deleteEntry(c, input));

// Time off
export const requestTimeOffAction = async (input: unknown) => run((c) => timeoff.requestTimeOff(c, input));
export const reviewTimeOffAction = async (input: unknown) => run((c) => timeoff.reviewTimeOff(c, input));
export const cancelTimeOffAction = async (input: unknown) => run((c) => timeoff.cancelTimeOff(c, input));

// Settings
export const updateBusinessAction = async (input: unknown) => run((c) => settings.updateBusiness(c, input));
export const updateSettingsAction = async (input: unknown) => run((c) => settings.updateSettings(c, input));

/** Switch which business the app shows. Only to businesses the person belongs to. */
export async function switchWorkspaceAction(workspaceId: string) {
  const ctx = await getCtx();
  if (!ctx.workspaces.some((w) => w.id === workspaceId)) return { ok: false, error: "You are not on that team." } as ActionResult;
  (await cookies()).set(ACTIVE_WORKSPACE_COOKIE, workspaceId, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 24 * 365 });
  revalidatePath("/", "layout");
  return { ok: true, message: "Switched." } as ActionResult;
}

// Pay rates (owners only)
export const savePayProfileAction = async (input: unknown) => run((c) => pay.savePayProfile(c, input));

// Team chat
export const startDirectAction = async (input: unknown) => run((c) => chat.startDirect(c, input));
export const createGroupAction = async (input: unknown) => run((c) => chat.createGroup(c, input));
export const addGroupMembersAction = async (input: unknown) => run((c) => chat.addGroupMembers(c, input));
export const removeGroupMemberAction = async (input: unknown) => run((c) => chat.removeGroupMember(c, input));
export const sendMessageAction = async (input: unknown) => run((c) => chat.sendMessage(c, input));
export const deleteMessageAction = async (input: unknown) => run((c) => chat.deleteMessage(c, input));
export const setMutedAction = async (input: unknown) => run((c) => chat.setMuted(c, input));

/** Polling reads. These return data, not a message, and skip the page refresh. */
export async function pollChatAction(conversationId: string | null, parentId: string | null) {
  const ctx = await getCtx();
  try {
    const conversations = await chat.listConversations(ctx);
    let msgs: Awaited<ReturnType<typeof chat.listMessages>> = [];
    let thread: Awaited<ReturnType<typeof chat.listMessages>> = [];
    if (conversationId && conversations.some((c) => c.id === conversationId)) {
      msgs = await chat.listMessages(ctx, { conversationId });
      if (parentId) thread = await chat.listMessages(ctx, { conversationId, parentId });
      await chat.markRead(ctx, { conversationId });
    }
    return { ok: true as const, conversations, messages: msgs, thread };
  } catch (e) {
    console.error(e);
    return { ok: false as const };
  }
}
