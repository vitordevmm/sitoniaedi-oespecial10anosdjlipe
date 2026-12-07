import { NextRequest, NextResponse } from "next/server";
import { createCardPayment } from "@/lib/mercadopago/client";
import { getAdminDb, getAdminAuth } from "@/lib/firebase/admin";
import { issueTicketForPayment } from "@/lib/firebase/ticketIssuer";
import { getEventConfigFromDb } from "@/lib/firebase/eventConfig";
import { findTicketOwnerByCpf, hasActiveTicket, type TicketOwner } from "@/lib/firebase/ticketOwners";
import { pixRecipientsSchema } from "@/lib/validations/ticketOwnership";
import { validateAndCalculateCoupon } from "@/lib/firebase/coupons";
import { normalizeCouponCode } from "@/lib/validations/coupon";

function getCardRejectedMessage(statusDetail?: string): string {
  switch (statusDetail) {
    case "cc_rejected_bad_filled_card_number":
      return "Número de cartão de crédito inválido.";
    case "cc_rejected_bad_filled_date":
      return "Data de validade incorreta.";
    case "cc_rejected_bad_filled_security_code":
      return "Código de segurança (CVV) incorreto.";
    case "cc_rejected_bad_filled_other":
      return "Verifique os dados do cartão informados.";
    case "cc_rejected_insufficient_amount":
      return "Limite insuficiente no cartão para concluir a transação.";
    case "cc_rejected_call_for_authorize":
      return "Pagamento não autorizado pelo banco emissor. Ligue para a operadora do seu cartão para autorizar a compra.";
    case "cc_rejected_card_disabled":
      return "Cartão desabilitado. Contate o banco emissor para desbloqueá-lo.";
    case "cc_rejected_duplicated_payment":
      return "Pagamento duplicado identificado recentemente.";
    case "cc_rejected_high_risk":
      return "Transação recusada por políticas de prevenção a fraudes. Tente outro cartão ou pague via PIX.";
    case "cc_rejected_max_attempts":
      return "Número máximo de tentativas atingido. Tente outro cartão ou utilize a opção PIX.";
    default:
      return "Pagamento não aprovado pela operadora do cartão. Verifique os dados ou utilize outro cartão.";
  }
}

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    if (rawBody.length > 4096) return NextResponse.json({ error: "Pedido muito grande." }, { status: 413 });
    const body = JSON.parse(rawBody);
    const {
      token,
      issuer_id,
      payment_method_id,
      installments = 1,
      userId,
      userEmail,
      userName,
      userCpf,
      sector = "pista",
      couponCode,
    } = body;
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
        { error: "É necessário estar autenticado para realizar o pagamento." },
        { status: 401 }
      );
    }

    if (!token || !payment_method_id) {
      return NextResponse.json(
        { error: "Dados do cartão incompletos ou tokenização expirada. Tente novamente." },
        { status: 400 }
      );
    }

    const db = await getAdminDb();

    const config = await getEventConfigFromDb({ fallbackOnError: false });
    if (recipientCpfs.length + 1 > config.ingressos.maxPerPurchase || sector !== "pista") {
      return NextResponse.json({ error: "Quantidade ou setor inválido para compra no cartão." }, { status: 400 });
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

    // 2. Preço oficial do lote ativo (segurança server-side sincronizada com configuracoes/evento)
    const activeLot = config.lotes.find((lot) => lot.sector === sector && lot.active);
    if (!activeLot || !Number.isFinite(Number(activeLot.price)) || Number(activeLot.price) <= 0) {
      return NextResponse.json({ error: "Lote ativo indisponível. Tente novamente em instantes." }, { status: 503 });
    }
    const baseLotPrice = Number(activeLot.price);
    const lotTitle = activeLot.name || "1º Lote Oficial";
    const sectorTitle = activeLot.sectorName || "Pista Geral & Bar Central";
    const lotOrder = activeLot.order || 1;

    // 3. Validação do cupom de desconto/rastreamento no servidor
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
    const safeInstallments = Math.max(1, Math.min(12, Number(installments) || 1));

    // 4. Processa cobrança de cartão no Mercado Pago
    // O Mercado Pago calcula e repassa as taxas de parcelamento ao comprador conforme a configuração da conta
    const cardResponse = await createCardPayment({
      transactionAmount: amount,
      token,
      description: `Ingresso ${lotTitle} - Sintonia Edição Especial 10 Anos DJ Lipe`,
      installments: safeInstallments,
      paymentMethodId: payment_method_id,
      issuerId: issuer_id,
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
        installments: safeInstallments,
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

    const paymentId = String(cardResponse.id);

    // 5. Salva registro do pedido no Firestore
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
      status: cardResponse.status,
      statusDetail: cardResponse.statusDetail,
      paymentMethod: "credit_card",
      paymentMethodId: cardResponse.paymentMethodId,
      installments: cardResponse.installments,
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
              status: cardResponse.status === "approved" ? "purchased" : "pending_payment",
              lastAppliedAt: new Date().toISOString(),
            },
            { merge: true }
          );
      } catch (trackErr) {
        console.warn("[Card Coupon Track Error]:", trackErr);
      }
    }

    // 6. Se aprovado imediatamente, emite o voucher com QR Code e envia e-mail
    if (cardResponse.status === "approved") {
      const ticket = await issueTicketForPayment({
        paymentId,
        paymentData: {
          id: cardResponse.id,
          status: "approved",
          transaction_amount: amount,
          payment_type_id: "credit_card",
          payment_method_id: cardResponse.paymentMethodId,
          metadata: {
            user_id: userId,
            user_email: userEmail,
            user_name: finalName,
            user_cpf: finalCpf,
            sector,
            ...(appliedCouponInfo
              ? {
                  coupon_code: appliedCouponInfo.couponCode,
                  influencer_name: appliedCouponInfo.influencerName,
                  original_price: appliedCouponInfo.originalPrice,
                  discount_amount: appliedCouponInfo.discountAmount,
                }
              : {}),
          },
        },
      });

      return NextResponse.json({
        success: true,
        status: ticket?.id ? "approved" : "pending_issuance",
        paymentId: cardResponse.id,
        ticketId: ticket?.id || null,
        ...(!ticket?.id ? { message: "Pagamento aprovado. A emissão dos ingressos está em processamento; acompanhe na sua conta." } : {}),
      });
    }

    // 6. Se em análise (in_process ou pending)
    if (cardResponse.status === "in_process" || cardResponse.status === "pending") {
      return NextResponse.json({
        success: true,
        status: cardResponse.status,
        statusDetail: cardResponse.statusDetail,
        paymentId: cardResponse.id,
        message: "Pagamento em análise pela operadora do cartão. Assim que aprovado, o ingresso será emitido.",
      });
    }

    // 7. Se rejeitado (rejected)
    const errorMsg = getCardRejectedMessage(cardResponse.statusDetail);
    return NextResponse.json(
      {
        success: false,
        status: "rejected",
        statusDetail: cardResponse.statusDetail,
        error: errorMsg,
      },
      { status: 400 }
    );
  } catch (error: any) {
    console.error("[Checkout Cartão] Erro ao processar pagamento com cartão:", error);
    const message = error?.message || "Não foi possível concluir o pagamento com cartão.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
