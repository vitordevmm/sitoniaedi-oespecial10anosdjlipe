import { NextRequest, NextResponse } from "next/server";
import { getAdminAuth, getAdminDb } from "@/lib/firebase/admin";
import { findTicketOwnerByCpf } from "@/lib/firebase/ticketOwners";
import { sendTicketIssuedEmail } from "@/lib/email/resend";
import { transferTicketSchema } from "@/lib/validations/ticketOwnership";

export async function POST(req: NextRequest) {
  try {
    const token = req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
    if (!token) return NextResponse.json({ error: "Faça login novamente." }, { status: 401 });
    const actor = await (await getAdminAuth()).verifyIdToken(token).catch(() => null);
    if (!actor) return NextResponse.json({ error: "Sessão inválida." }, { status: 401 });
    const rawBody = await req.text();
    if (rawBody.length > 1024) return NextResponse.json({ error: "Pedido muito grande." }, { status: 413 });
    const body = JSON.parse(rawBody);
    const parsed = transferTicketSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Dados da transferência inválidos." }, { status: 400 });
    }
    const { ticketId, cpf } = parsed.data;
    const db = await getAdminDb();
    const recipient = await findTicketOwnerByCpf(db, cpf);
    if (!recipient || recipient.userId === actor.uid) {
      return NextResponse.json({ error: "O CPF precisa pertencer a outra pessoa cadastrada no site." }, { status: 400 });
    }
    const ticketRef = db.collection("ingressos").doc(ticketId);
    const transferRef = db.collection("transferencias_ingressos").doc();
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ticketRef);
      const ticket = snap.data();
      if (!ticket || ticket.userId !== actor.uid || ticket.status !== "approved") {
        throw new Error("Ingresso indisponível para transferência.");
      }
      tx.update(ticketRef, {
        userId: recipient.userId, userEmail: recipient.userEmail, userName: recipient.userName,
        userCpf: recipient.userCpf, userAge: recipient.userAge ?? null,
        userBirthDate: recipient.userBirthDate ?? null, transferredAt: new Date().toISOString(), updatedAt: new Date(),
      });
      tx.set(transferRef, { ticketId, fromUserId: actor.uid, toUserId: recipient.userId, transferredAt: new Date() });
    });
    try {
      const updated = (await ticketRef.get()).data();
      if (updated) await sendTicketIssuedEmail({
        userEmail: recipient.userEmail, userName: recipient.userName, userCpf: recipient.userCpf,
        ticketId, sectorName: updated.sectorName, lotName: updated.lotName,
        price: updated.price, qrPayload: updated.qrPayload,
      });
    } catch (emailError) { console.error("[Ticket Transfer] Falha no e-mail:", emailError); }
    return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof Error && error.message === "Ingresso indisponível para transferência.") {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    console.error("[Ticket Transfer] Falha:", error);
    return NextResponse.json({ error: "Não foi possível transferir o ingresso." }, { status: 500 });
  }
}
