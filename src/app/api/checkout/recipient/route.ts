import { NextRequest, NextResponse } from "next/server";
import { getAdminAuth, getAdminDb } from "@/lib/firebase/admin";
import { cleanCpf, findTicketOwnerByCpf, hasActiveTicket } from "@/lib/firebase/ticketOwners";

export async function POST(req: NextRequest) {
  const bearer = req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
  if (!bearer) return NextResponse.json({ error: "Faça login novamente." }, { status: 401 });
  const actor = await (await getAdminAuth()).verifyIdToken(bearer).catch(() => null);
  if (!actor) return NextResponse.json({ error: "Sessão inválida." }, { status: 401 });
  try {
    const raw = await req.text();
    if (raw.length > 128) return NextResponse.json({ error: "CPF inválido." }, { status: 400 });
    const cpf = cleanCpf(JSON.parse(raw)?.cpf);
    if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) {
      return NextResponse.json({ error: "CPF inválido." }, { status: 400 });
    }
    const db = await getAdminDb();
    const minute = Math.floor(Date.now() / 60000);
    const rateRef = db.collection("checkout_recipient_limits").doc(actor.uid);
    const allowed = await db.runTransaction(async (tx) => {
      const snap = await tx.get(rateRef);
      const count = snap.data()?.minute === minute ? Number(snap.data()?.count || 0) : 0;
      if (count >= 20) return false;
      tx.set(rateRef, { minute, count: count + 1 });
      return true;
    });
    if (!allowed) return NextResponse.json({ error: "Aguarde um minuto para consultar outro CPF." }, { status: 429 });
    const owner = await findTicketOwnerByCpf(db, cpf);
    if (!owner) return NextResponse.json({ error: "CPF não encontrado em uma conta ativa do site." }, { status: 404 });
    if (owner.userId === actor.uid) return NextResponse.json({ error: "Seu CPF já recebe o primeiro ingresso." }, { status: 400 });
    if (await hasActiveTicket(db, owner)) return NextResponse.json({ error: "Esta pessoa já possui um ingresso." }, { status: 409 });
    return NextResponse.json({ name: owner.userName }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Não foi possível validar o CPF agora." }, { status: 503 });
  }
}
