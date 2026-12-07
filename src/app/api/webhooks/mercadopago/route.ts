import { NextRequest, NextResponse } from "next/server";
import { verifyWebhookSignature, getPaymentClient } from "@/lib/mercadopago/client";
import { issueTicketForPayment } from "@/lib/firebase/ticketIssuer";

export async function POST(req: NextRequest) {
  try {
    const signatureHeader = req.headers.get("x-signature");
    const requestIdHeader = req.headers.get("x-request-id");

    const queryId = req.nextUrl.searchParams.get("data.id") || req.nextUrl.searchParams.get("id");

    let body: any = {};
    try {
      body = await req.json();
    } catch {
      // Alguns webhooks antigos podem vir vazios no body
    }

    const dataId = String(body?.data?.id || queryId || "");

    // 1. Validação de assinatura HMAC-SHA256
    const isSignatureValid = verifyWebhookSignature(signatureHeader, requestIdHeader, dataId);
    if (!isSignatureValid) {
      console.warn("[MercadoPago Webhook] Assinatura HMAC rejeitada para dataId:", dataId);
      return new NextResponse("Unauthorized", { status: 401 });
    }

    // 2. Mercado Pago exige resposta 200 imediata para não enfileirar retentativas
    const topic = body?.type || body?.topic || req.nextUrl.searchParams.get("topic");

    if (dataId && (topic === "payment" || !topic)) {
      const payment = await getPaymentClient().get({ id: dataId });
      if (payment.status === "approved") {
        const ticket = await issueTicketForPayment({ paymentId: dataId, paymentData: payment });
        if (!ticket) return new NextResponse("Emission pending; retry", { status: 503 });
      }
    }

    return new NextResponse("OK", { status: 200 });
  } catch (error) {
    console.error("[MercadoPago Webhook] Erro na rota:", error);
    return new NextResponse("Internal Error; retry", { status: 503 });
  }
}

