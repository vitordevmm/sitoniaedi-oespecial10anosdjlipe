import { getAdminDb } from "@/lib/firebase/admin";
import { getNextTicketSequence } from "@/lib/firebase/ticketsCounter";
import { sendTicketIssuedEmail } from "@/lib/email/resend";
import { getPaymentClient } from "@/lib/mercadopago/client";
import { Ticket } from "@/types/ticket";
import { getActiveLotForSector } from "@/lib/firebase/eventConfig";
import { FieldValue } from "firebase-admin/firestore";
import type { TicketOwner } from "@/lib/firebase/ticketOwners";

export interface IssueTicketParams {
  paymentId: string;
  paymentData?: any;
}

/**
 * Serviço atômico e idempotente de emissão de ingresso oficial.
 * Usado tanto no checkout síncrono (Cartão de Crédito) quanto no Webhook assíncrono (PIX/Cartão).
 * 
 * Garante:
 * 1. Idempotência: nunca emite ingressos duplicados para o mesmo paymentId.
 * 2. Numeração atômica sequencial (#0001, #0002...).
 * 3. Transação atômica no Firestore (salva ingresso + atualiza pedido + rastreamento de cupom).
 * 4. Envio de e-mail oficial com o voucher e QR Code via Resend.
 */
export async function issueTicketForPayment({
  paymentId,
  paymentData,
}: IssueTicketParams): Promise<Ticket | null> {
  const db = await getAdminDb();

  // Um pedido com vários titulares precisa ser emitido integralmente em uma transação.
  // A metadata também impede emitir somente o ingresso do comprador se o webhook
  // chegar antes de o pedido ser salvo no Firestore.
  const groupOrder = await db.collection("pedidos").doc(String(paymentId)).get();
  if (Array.isArray(groupOrder.data()?.ticketOwners)) {
    return issueGroupTickets(paymentId, groupOrder.data()!, paymentData);
  }
  if (Number(paymentData?.metadata?.ticket_quantity || 1) > 1) return null;

  // 1. Idempotência preventiva: checa se já existe ingresso emitido para este paymentId
  const existingTicketSnap = await db
    .collection("ingressos")
    .where("paymentId", "==", String(paymentId))
    .limit(1)
    .get();

  if (!existingTicketSnap.empty) {
    const existingDoc = existingTicketSnap.docs[0];
    console.log(`[Ticket Issuer] Ingresso já emitido para o pagamento ${paymentId}: ${existingDoc.id}`);
    return existingDoc.data() as Ticket;
  }

  // 2. Se paymentData não foi fornecido, consulta diretamente no Mercado Pago
  let data = paymentData;
  if (!data) {
    try {
      const paymentClient = getPaymentClient();
      data = await paymentClient.get({ id: String(paymentId) });
    } catch (fetchErr) {
      console.error(`[Ticket Issuer] Erro ao consultar pagamento ${paymentId} no Mercado Pago:`, fetchErr);
      return null;
    }
  }

  if (!data || data.status !== "approved") {
    console.log(`[Ticket Issuer] Pagamento ${paymentId} possui status '${data?.status}', ignorando emissão.`);
    return null;
  }
  if (Number(data.metadata?.ticket_quantity || 1) > 1) return null;

  const metadata = data.metadata || {};
  let userId = metadata.user_id;
  const userEmail = (metadata.user_email || data.payer?.email || "").toLowerCase().trim();
  const userName =
    metadata.user_name ||
    `${data.payer?.first_name || ""} ${data.payer?.last_name || ""}`.trim() ||
    "Portador do Ingresso";
  const userCpf = metadata.user_cpf || data.payer?.identification?.number || "";
  const sector = metadata.sector || "pista";

  if (!userEmail) {
    console.error("[Ticket Issuer] Pagamento sem e-mail do comprador:", paymentId);
    return null;
  }

  // Verifica dados do pedido armazenado em pedidos/{paymentId} (recupera cupom caso metadata do MP tenha sido truncado)
  let pedidoData: any = null;
  try {
    const pedidoDoc = await db.collection("pedidos").doc(String(paymentId)).get();
    if (pedidoDoc.exists) {
      pedidoData = pedidoDoc.data();
      if (!userId && pedidoData.userId) {
        userId = pedidoData.userId;
      }
    }
  } catch (pErr) {
    console.warn("[Ticket Issuer] Erro ao buscar documento do pedido:", pErr);
  }

  const couponCode = (metadata.coupon_code || pedidoData?.couponCode || "").toUpperCase().trim();
  const influencerName = metadata.influencer_name || pedidoData?.influencerName || "";
  const originalPrice = metadata.original_price !== undefined ? Number(metadata.original_price) : (pedidoData?.originalPrice !== undefined ? Number(pedidoData.originalPrice) : undefined);
  const discountAmount = metadata.discount_amount !== undefined ? Number(metadata.discount_amount) : (pedidoData?.discountAmount !== undefined ? Number(pedidoData.discountAmount) : undefined);

  // 3. Numeração sequencial atômica
  const seq = await getNextTicketSequence(db);

  // 4. Busca dados adicionais do usuário cadastrado (idade, nascimento)
  let userAge: number | undefined;
  let userBirthDate: string | undefined;

  if (userId) {
    try {
      const userDoc = await db.collection("usuarios").doc(userId).get();
      if (userDoc.exists) {
        const u = userDoc.data();
        userAge = u?.idade;
        userBirthDate = u?.dataNascimento;
      }
    } catch (uErr) {
      console.warn("[Ticket Issuer] Erro ao buscar dados do usuário:", uErr);
    }
  }

  const randomHex = Math.random().toString(36).substring(2, 8).toUpperCase();
  const timestampSec = Math.floor(Date.now() / 1000).toString().slice(-4);
  const ticketId = `SINTONIA-10A-${timestampSec}${randomHex}`;

  const baseUrl = process.env.NEXT_PUBLIC_APP_URL || "https://sintoniaedicaoespecial.online";
  const qrPayload = `${baseUrl}/validar/${ticketId}`;

  const isCreditCard =
    data.payment_type_id === "credit_card" ||
    (data.payment_method_id && data.payment_method_id !== "pix");

  const activeLot = await getActiveLotForSector(sector);

  const finalTicket: Ticket & { paymentId: string } = {
    id: ticketId,
    paymentId: String(paymentId),
    ticketNumber: seq.number,
    ticketNumberFormatted: seq.formatted,
    userId: userId || "",
    userEmail,
    userName,
    userCpf,
    userAge,
    userBirthDate,
    sector: sector as any,
    sectorName: metadata.sector_name || pedidoData?.sectorName || activeLot.sectorName || "Pista Geral & Bar Central",
    lot: Number(metadata.lot) || pedidoData?.lot || activeLot.order || 1,
    lotName: metadata.lot_name || pedidoData?.lotName || activeLot.name || "1º Lote Oficial",
    price: data.transaction_amount !== undefined ? Number(data.transaction_amount) : (pedidoData?.amount !== undefined ? Number(pedidoData.amount) : Number(activeLot.price) || 60.0),
    status: "approved",
    qrPayload,
    purchaseDate: new Date().toISOString(),
    paymentMethod: isCreditCard ? "credit_card" : "pix",
    ...(couponCode ? {
      couponCode,
      influencerName,
      ...(originalPrice !== undefined ? { originalPrice } : {}),
      ...(discountAmount !== undefined ? { discountAmount } : {}),
    } : {}),
  };

  // 5. Transação Atômica no Firestore
  await db.runTransaction(async (transaction) => {
    // Revalida idempotência dentro da transação caso tenha ocorrido corrida
    const doubleCheck = await transaction.get(
      db.collection("ingressos").where("paymentId", "==", String(paymentId)).limit(1)
    );
    if (!doubleCheck.empty) {
      console.log(`[Ticket Issuer Transaction] Ingresso concorrente já registrado para ${paymentId}`);
      return;
    }

    const ticketRef = db.collection("ingressos").doc(ticketId);
    transaction.set(ticketRef, {
      ...finalTicket,
      createdAt: new Date(),
    });

    const pedidoRef = db.collection("pedidos").doc(String(paymentId));
    transaction.set(
      pedidoRef,
      {
        status: "approved",
        ticketId,
        approvedAt: new Date(),
        updatedAt: new Date(),
      },
      { merge: true }
    );

    // Se houver cupom aplicado, atualiza métricas atômicas do cupom e cria registro de compra
    if (couponCode) {
      const couponRef = db.collection("cupons").doc(couponCode);
      transaction.set(
        couponRef,
        {
          soldCount: FieldValue.increment(1),
          totalRevenue: FieldValue.increment(finalTicket.price),
          totalDiscountGiven: FieldValue.increment(discountAmount || 0),
          updatedAt: new Date(),
        },
        { merge: true }
      );

      const purchaseRef = db.collection("cupom_compras").doc(ticketId);
      transaction.set(purchaseRef, {
        ticketId,
        couponCode,
        influencerName,
        userId: userId || "",
        userName,
        userEmail,
        userCpf,
        sector,
        lot: finalTicket.lot,
        originalPrice: originalPrice ?? finalTicket.price,
        finalPrice: finalTicket.price,
        discountAmount: discountAmount || 0,
        paymentMethod: finalTicket.paymentMethod,
        paymentId: String(paymentId),
        purchasedAt: finalTicket.purchaseDate,
        status: "approved",
        createdAt: new Date(),
      });

      if (userId) {
        const appRef = db.collection("cupom_aplicacoes").doc(`${couponCode}_${userId}`);
        transaction.set(
          appRef,
          {
            status: "purchased",
            ticketId,
            lastPaymentId: String(paymentId),
            purchasedAt: finalTicket.purchaseDate,
            updatedAt: new Date(),
          },
          { merge: true }
        );
      }
    }
  });

  console.log(`[Ticket Issuer] Ingresso ${ticketId} emitido com sucesso para ${userEmail}! ${couponCode ? `(Cupom: ${couponCode})` : ""}`);

  // 6. Envio do voucher por e-mail com QR Code em segundo plano
  try {
    await sendTicketIssuedEmail({
      userEmail,
      userName,
      userCpf,
      ticketId,
      sectorName: finalTicket.sectorName,
      lotName: finalTicket.lotName,
      price: finalTicket.price,
      qrPayload,
    });
  } catch (emailErr) {
    console.error("[Ticket Issuer] Erro ao enviar e-mail de ingresso:", emailErr);
  }

  return finalTicket;
}

async function issueGroupTickets(paymentId: string, order: FirebaseFirestore.DocumentData, providedPayment?: any): Promise<Ticket | null> {
  const db = await getAdminDb();
  const owners = order.ticketOwners as TicketOwner[];
  const paymentMethod = order.paymentMethod === "credit_card" ? "credit_card" : "pix";
  if (owners.length < 2 || owners.length > 10 || new Set(owners.map((o) => o.userCpf)).size !== owners.length) return null;
  const payment = providedPayment || await getPaymentClient().get({ id: paymentId });
  if (payment.status !== "approved" || Math.round(Number(payment.transaction_amount) * 100) !== Math.round(Number(order.amount) * 100)) return null;
  const orderRef = db.collection("pedidos").doc(paymentId);
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL || "https://sintoniaedicaoespecial.online";
  const now = new Date().toISOString();
  const ticketIds = owners.map(() => `SINTONIA-10A-${crypto.randomUUID().replace(/-/g, "").slice(0, 16).toUpperCase()}`);
  const issued = await db.runTransaction(async (tx) => {
    const currentOrder = await tx.get(orderRef);
    if (currentOrder.data()?.ticketIds?.length === owners.length) return null;
    if (!Array.isArray(currentOrder.data()?.ticketOwners) || currentOrder.data()?.ticketOwners.length !== owners.length) throw new Error("Pedido inconsistente.");
    const ticketsSnap = await tx.get(db.collection("ingressos").select("ticketNumber", "status"));
    const counterRef = db.collection("configuracoes").doc("contadores");
    const counterSnap = await tx.get(counterRef);
    const occupied = new Set(ticketsSnap.docs.filter((d) => d.data().status !== "cancelled").map((d) => Number(d.data().ticketNumber)).filter((n) => n > 0));
    // Uma emissão individual pode ter reservado o contador antes de gravar seu ingresso.
    // Avance além desse número para não duplicar sequências em pagamentos concorrentes.
    let sequence = Math.max(1, Number(counterSnap.data()?.lastAssignedNumber || 0) + 1);
    const tickets: Ticket[] = owners.map((owner, index) => {
      while (occupied.has(sequence)) sequence++;
      const number = sequence++;
      const ticket: Ticket = {
        id: ticketIds[index], ticketNumber: number, ticketNumberFormatted: `#${String(number).padStart(4, "0")}`,
        ...owner, sector: order.sector, sectorName: order.sectorName, lot: order.lot, lotName: order.lotName,
        price: Number(order.unitPrice), status: "approved", qrPayload: `${baseUrl}/validar/${ticketIds[index]}`,
        purchaseDate: now, paymentId, paymentMethod,
        ...(order.couponCode ? { couponCode: order.couponCode, influencerName: order.influencerName,
          originalPrice: order.unitOriginalPrice, discountAmount: order.unitDiscountAmount } : {}),
      };
      tx.set(db.collection("ingressos").doc(ticket.id), { ...ticket, createdAt: new Date() });
      if (order.couponCode) tx.set(db.collection("cupom_compras").doc(ticket.id), {
        ticketId: ticket.id, couponCode: order.couponCode, influencerName: order.influencerName || "",
        userId: owner.userId, userName: owner.userName, userEmail: owner.userEmail, userCpf: owner.userCpf,
        sector: order.sector, lot: order.lot, originalPrice: order.unitOriginalPrice,
        finalPrice: order.unitPrice, discountAmount: order.unitDiscountAmount || 0,
        paymentMethod, paymentId, purchasedAt: now, status: "approved", createdAt: new Date(),
      });
      return ticket;
    });
    tx.set(counterRef, { ticketSequence: Math.max(Number(counterSnap.data()?.ticketSequence || 0), sequence - 1), lastAssignedNumber: sequence - 1, updatedAt: new Date() }, { merge: true });
    tx.set(orderRef, { status: "approved", ticketId: ticketIds[0], ticketIds, approvedAt: new Date(), updatedAt: new Date() }, { merge: true });
    if (order.couponCode) {
      tx.set(db.collection("cupons").doc(order.couponCode), {
        soldCount: FieldValue.increment(owners.length), totalRevenue: FieldValue.increment(Number(order.amount)),
        totalDiscountGiven: FieldValue.increment(Number(order.unitDiscountAmount || 0) * owners.length), updatedAt: new Date(),
      }, { merge: true });
      tx.set(db.collection("cupom_aplicacoes").doc(`${order.couponCode}_${order.userId}`),
        { status: "purchased", ticketIds, lastPaymentId: paymentId, purchasedAt: now, updatedAt: new Date() }, { merge: true });
    }
    return tickets;
  });
  if (!issued) return null;
  await Promise.allSettled(issued.map((ticket) => sendTicketIssuedEmail({
    userEmail: ticket.userEmail, userName: ticket.userName, userCpf: ticket.userCpf,
    ticketId: ticket.id, sectorName: ticket.sectorName, lotName: ticket.lotName,
    price: ticket.price, qrPayload: ticket.qrPayload,
  })));
  return issued[0];
}
