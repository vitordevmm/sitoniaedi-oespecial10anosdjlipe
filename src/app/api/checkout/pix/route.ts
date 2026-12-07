import { NextRequest, NextResponse } from "next/server";
import { createPixPayment } from "@/lib/mercadopago/client";
import { getAdminDb } from "@/lib/firebase/admin";
import { sendPendingPaymentEmail } from "@/lib/email/resend";
import { validateAndCalculateCoupon } from "@/lib/firebase/coupons";
import { getAdminAuth } from "@/lib/firebase/admin";
import { findTicketOwnerByCpf, hasActiveTicket, type TicketOwner } from "@/lib/firebase/ticketOwners";
import { getEventConfigFromDb } from "@/lib/firebase/eventConfig";
import { pixRecipientsSchema } from "@/lib/validations/ticketOwnership";

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    if (rawBody.length > 4096) return NextResponse.json({ error: "Pedido muito grande." }, { status: 413 });
    const body = JSON.parse(rawBody);
    const { userId, userEmail, sector = "pista", couponCode } = body;
    const parsedRecipients = pixRecipientsSchema.safeParse(body.recipientCpfs);
    if (!parsedRecipients.success) return NextResponse.json({ error: "CPF adicional inválido." }, { status: 400 });
    const recipientCpfs = parsedRecipients.data;

    const bearer = req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
    if (!bearer) return NextResponse.json({ error: "Faça login novamente." }, { status: 401 });
    const decoded = await (await getAdminAuth()).verifyIdToken(bearer).catch(() => null);
    if (!decoded) return NextResponse.json({ error: "Sessão inválida. Faça login novamente." }, { status: 401 });
    if (decoded.uid !== userId || decoded.email?.toLowerCase() !== String(userEmail).toLowerCase()) {
      return NextResponse.json({ error: "Identidade do comprador inválida." }, { status: 403 });
    }

    if (!userEmail || !userId) {
      return NextResponse.json(
        { error: "É necessário estar autenticado para gerar o pagamento do ingresso." },
        { status: 401 }
      );
    }

    const db = await getAdminDb();
    const config = await getEventConfigFromDb({ fallbackOnError: false });
    if (!Array.isArray(recipientCpfs) || recipientCpfs.length + 1 > config.ingressos.maxPerPurchase || recipientCpfs.length > 9 || sector !== "pista") {
      return NextResponse.json({ error: "Quantidade ou setor inválido para compra PIX." }, { status: 400 });
    }
    const buyerDoc = await db.collection("usuarios").where("uid", "==", decoded.uid).limit(1).get();
    const legacyBuyer = buyerDoc.empty ? await db.collection("usuarios").doc(String(decoded.email).toLowerCase()).get() : null;
    if (buyerDoc.empty && !legacyBuyer?.exists) return NextResponse.json({ error: "Cadastro do comprador não encontrado." }, { status: 400 });
    const buyer = buyerDoc.empty ? legacyBuyer!.data()! : buyerDoc.docs[0].data();
    const buyerCpf = String(buyer.cpf || "").replace(/\D/g, "");
    if (buyerCpf.length !== 11) return NextResponse.json({ error: "CPF do comprador inválido." }, { status: 400 });
    const owners: TicketOwner[] = [{ userId: decoded.uid, userEmail: String(decoded.email).toLowerCase(), userName: String(buyer.nome), userCpf: buyerCpf,
      userAge: buyer.idade, userBirthDate: buyer.dataNascimento }];
    if (await hasActiveTicket(db, owners[0])) return NextResponse.json({ error: "Você já possui um ingresso." }, { status: 409 });
    for (const rawCpf of recipientCpfs) {
      const owner = await findTicketOwnerByCpf(db, rawCpf);
      if (!owner || owners.some((o) => o.userCpf === owner.userCpf)) {
        return NextResponse.json({ error: "Cada CPF adicional deve pertencer a uma conta diferente já cadastrada no site." }, { status: 400 });
      }
      if (await hasActiveTicket(db, owner)) return NextResponse.json({ error: "Esta pessoa já possui um ingresso." }, { status: 409 });
      owners.push(owner);
    }

    const finalName = owners[0].userName;
    const finalCpf = owners[0].userCpf;

    // 2. Preço oficial do lote ativo (sincronizado com as configurações oficiais de evento)
    const activeLot = config.lotes.find((lot) => lot.sector === sector && lot.active);
    if (!activeLot || !Number.isFinite(Number(activeLot.price)) || Number(activeLot.price) <= 0) {
      return NextResponse.json({ error: "Lote ativo indisponível. Tente novamente em instantes." }, { status: 503 });
    }
    const baseLotPrice = Number(activeLot.price);
    const lotTitle = activeLot.name || "1º Lote Oficial";
    const sectorTitle = activeLot.sectorName || "Pista Geral & Bar Central";
    const lotOrder = activeLot.order || 1;

    // 3. Validação segura do cupom de desconto/rastreamento no servidor
    let unitAmount = baseLotPrice;
    let appliedCouponInfo: any = null;

    if (couponCode && typeof couponCode === "string" && couponCode.trim()) {
      try {
        const couponResult = await validateAndCalculateCoupon(db, couponCode, baseLotPrice);
        if (!(couponResult.coupon.unlimited ?? true) && couponResult.coupon.maxUses &&
            Number(couponResult.coupon.soldCount || 0) + owners.length > couponResult.coupon.maxUses) {
          return NextResponse.json({ error: "O cupom não possui usos suficientes para essa quantidade de ingressos." }, { status: 400 });
        }
        unitAmount = couponResult.finalPrice;
        appliedCouponInfo = {
          couponCode: couponResult.code,
          influencerName: couponResult.influencerName,
          originalPrice: couponResult.originalPrice,
          discountAmount: couponResult.discountAmount,
          discountType: couponResult.discountType,
          discountValue: couponResult.discountValue,
        };
      } catch (couponErr: any) {
        return NextResponse.json(
          { error: couponErr?.message || "Cupom inválido ou expirado." },
          { status: 400 }
        );
      }
    }

    const amount = Math.round(unitAmount * owners.length * 100) / 100;
    // 4. Cria cobrança PIX no Mercado Pago
    const pixResponse = await createPixPayment({
      transactionAmount: amount,
      description: `Ingresso ${lotTitle} - Sintonia Edição Especial 10 Anos DJ Lipe`,
      payerEmail: userEmail,
      payerName: finalName || "Cliente Sintonia",
      payerCpf: finalCpf,
      metadata: {
        user_id: userId,
        user_email: userEmail.toLowerCase().trim(),
        user_name: finalName,
        user_cpf: finalCpf,
        sector,
        sector_name: sectorTitle,
        lot: lotOrder,
        lot_name: lotTitle,
        ticket_quantity: owners.length,
        ...(appliedCouponInfo
          ? {
              coupon_code: appliedCouponInfo.couponCode,
              influencer_name: appliedCouponInfo.influencerName,
              original_price: appliedCouponInfo.originalPrice,
              discount_amount: appliedCouponInfo.discountAmount,
            }
          : {}),
      },
    });

    const paymentId = String(pixResponse.id);

    // 5. Salva a intenção de pedido no Firestore para rastreabilidade e reconciliação
    await db.collection("pedidos").doc(paymentId).set({
      paymentId,
      userId,
      userEmail: userEmail.toLowerCase().trim(),
      userName: finalName,
      userCpf: finalCpf || "",
      sector,
      sectorName: sectorTitle,
      lot: lotOrder,
      lotName: lotTitle,
      amount,
      unitPrice: unitAmount,
      unitOriginalPrice: baseLotPrice,
      unitDiscountAmount: appliedCouponInfo?.discountAmount || 0,
      ...(owners.length > 1 ? { ticketOwners: owners } : {}),
      status: pixResponse.status, // "pending"
      paymentMethod: "pix",
      qrCode: pixResponse.qrCode,
      dateOfExpiration: pixResponse.dateOfExpiration,
      ...(appliedCouponInfo || {}),
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Atualiza status na aplicação de cupom do usuário
    if (appliedCouponInfo?.couponCode && userId) {
      try {
        const appId = `${appliedCouponInfo.couponCode}_${userId}`;
        await db
          .collection("cupom_aplicacoes")
          .doc(appId)
          .set(
            {
              lastPaymentId: paymentId,
              status: "pending_payment",
              lastAppliedAt: new Date().toISOString(),
            },
            { merge: true }
          );
      } catch (trackErr) {
        console.warn("[PIX Coupon Track Error]:", trackErr);
      }
    }

    // 6. Envia o e-mail de reserva de vaga com o PIX Copia e Cola oficial em segundo plano
    if (pixResponse.qrCode) {
      try {
        await sendPendingPaymentEmail({
          userEmail: userEmail.toLowerCase().trim(),
          userName: finalName,
          sectorName: sectorTitle,
          lotName: lotTitle,
          price: amount,
          pixCopiaECola: pixResponse.qrCode,
          expiresInMinutes: 15,
        });
      } catch (emailErr) {
        console.error("[Checkout PIX] Erro ao enviar e-mail de PIX pendente:", emailErr);
      }
    }

    return NextResponse.json({
      success: true,
      paymentId: pixResponse.id,
      status: pixResponse.status,
      qrCode: pixResponse.qrCode,
      qrCodeBase64: pixResponse.qrCodeBase64,
      ticketUrl: pixResponse.ticketUrl,
      dateOfExpiration: pixResponse.dateOfExpiration,
    });
  } catch (error: any) {
    console.error("[Checkout PIX] Erro ao criar cobrança PIX:", error);
    let message = error?.message || "Não foi possível gerar a cobrança PIX no Mercado Pago.";
    const errStr = (String(error?.message || "") + " " + JSON.stringify(error?.cause || "")).toLowerCase();
    
    if (errStr.includes("without key enabled") || errStr.includes("key enabled for qr")) {
      message =
        "A conta do Mercado Pago ainda não possui uma Chave PIX cadastrada para receber pagamentos. Acesse o aplicativo ou site do Mercado Pago na conta do vendedor e cadastre qualquer chave PIX (CPF, Celular, E-mail ou Chave Aleatória) para ativar o recebimento de PIX instantâneo.";
    }

    return NextResponse.json({ error: message }, { status: 500 });
  }
}
