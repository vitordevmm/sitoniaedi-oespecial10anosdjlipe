import { NextRequest, NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { getPaymentClient } from "@/lib/mercadopago/client";
import { issueTicketForPayment } from "@/lib/firebase/ticketIssuer";
import { getAdminAuth } from "@/lib/firebase/admin";

export async function GET(req: NextRequest) {
  try {
    const paymentId = req.nextUrl.searchParams.get("paymentId");

    if (!paymentId) {
      return NextResponse.json({ error: "paymentId é obrigatório" }, { status: 400 });
    }
    if (!/^\d{1,30}$/.test(paymentId)) return NextResponse.json({ error: "Pagamento inválido." }, { status: 400 });
    const token = req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
    if (!token) return NextResponse.json({ error: "Autenticação necessária." }, { status: 401 });
    const actor = await (await getAdminAuth()).verifyIdToken(token).catch(() => null);
    if (!actor) return NextResponse.json({ error: "Sessão inválida." }, { status: 401 });

    const db = await getAdminDb();
    const pedidoDoc = await db.collection("pedidos").doc(paymentId).get();
    if (!pedidoDoc.exists || pedidoDoc.data()?.userId !== actor.uid) {
      return NextResponse.json({ error: "Pagamento não encontrado." }, { status: 404 });
    }

    if (pedidoDoc.exists) {
      const data = pedidoDoc.data();
      if (data?.status === "approved" && data?.ticketId) {
        return NextResponse.json({
          status: "approved",
          ticketId: data.ticketId,
        });
      }
    }

    // Fallback: se ainda estiver pendente no banco (ou sem ticketId), checa diretamente no Mercado Pago
    // e garante a emissão atômica e envio do e-mail caso o webhook tenha atrasado ou falhado
    try {
      const paymentClient = getPaymentClient();
      const mpPayment = await paymentClient.get({ id: paymentId });

      if (mpPayment.status === "approved") {
        const issuedTicket = await issueTicketForPayment({
          paymentId,
          paymentData: mpPayment,
        });

        const confirmedTicketId = issuedTicket?.id || (await db.collection("pedidos").doc(paymentId).get()).data()?.ticketId;

        return NextResponse.json({
          status: confirmedTicketId ? "approved" : "pending",
          ticketId: confirmedTicketId || null,
        });
      }

      return NextResponse.json({
        status: mpPayment.status || "pending",
      });
    } catch (mpErr) {
      console.warn("[Checkout Status] Falha ao consultar Mercado Pago no fallback:", mpErr);
      return NextResponse.json({
        status: pedidoDoc.data()?.status || "pending",
      });
    }
  } catch (error: any) {
    if (error && typeof error === "object" && "digest" in error && error.digest === "NEXT_PRERENDER_INTERRUPTED") {
      throw error;
    }
    console.error("[Checkout Status] Erro ao consultar status:", error);
    return NextResponse.json({ error: "Erro ao consultar status" }, { status: 500 });
  }
}
