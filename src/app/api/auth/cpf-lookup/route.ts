import { createHmac } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { isValidCpf, sanitizeCpf } from "@/lib/validations/user";

const manual = () => NextResponse.json({ status: "manual" }, { headers: { "Cache-Control": "no-store" } });

async function readSmallJson(req: NextRequest): Promise<{ cpf?: unknown; consent?: unknown } | null> {
  const reader = req.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 128) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)))));
}

export async function POST(req: NextRequest) {
  const apiKey = process.env.APICPF_API_KEY;
  if (!apiKey) return manual();

  try {
    const origin = req.headers.get("origin");
    if (!origin || new URL(origin).host !== req.headers.get("host") || req.headers.get("sec-fetch-site") === "cross-site") {
      return NextResponse.json({ error: "Requisição não autorizada." }, { status: 403 });
    }
    if (!req.headers.get("content-type")?.startsWith("application/json")) {
      return NextResponse.json({ error: "Requisição inválida." }, { status: 415 });
    }
    const body = await readSmallJson(req);
    if (!body) return NextResponse.json({ error: "Requisição inválida." }, { status: 400 });
    const cpf = typeof body.cpf === "string" ? sanitizeCpf(body.cpf) : "";
    if (!isValidCpf(cpf)) return NextResponse.json({ error: "Confira o CPF informado." }, { status: 400 });
    if (body.consent !== true) return NextResponse.json({ error: "Autorize a consulta antes de continuar." }, { status: 400 });

    // Nenhum CPF ou IP em texto puro é persistido. Limites distribuídos evitam abuso e custos inesperados.
    const db = await getAdminDb();
    const hash = (value: string) => createHmac("sha256", apiKey).update(value).digest("hex").slice(0, 40);
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    const minute = Math.floor(Date.now() / 60_000);
    const hour = Math.floor(Date.now() / 3_600_000);
    const day = Math.floor(Date.now() / 86_400_000);
    const limits = [
      { ref: db.collection("cpf_lookup_limits").doc(`ip_${hour}_${hash(ip)}`), max: 3 },
      { ref: db.collection("cpf_lookup_limits").doc(`cpf_${day}_${hash(cpf)}`), max: 1 },
      // O plano permite 6/min e 100/dia. Mantemos margem e orçamento menor sem desafio antibot.
      { ref: db.collection("cpf_lookup_limits").doc(`global_minute_${minute}`), max: 5 },
      { ref: db.collection("cpf_lookup_limits").doc(`global_${day}`), max: 5 },
    ];
    const allowed = await db.runTransaction(async (tx) => {
      const snapshots = await Promise.all(limits.map(({ ref }) => tx.get(ref)));
      if (snapshots.some((snap, index) => (Number(snap.data()?.count) || 0) >= limits[index].max)) return false;
      limits.forEach(({ ref }, index) => tx.set(ref, { count: (Number(snapshots[index].data()?.count) || 0) + 1, updatedAt: Date.now(), expiresAt: new Date((day + 2) * 86_400_000) }));
      return true;
    });
    if (!allowed) return manual();

    const url = new URL("https://apicpf.com/api/consulta");
    url.searchParams.set("cpf", cpf);
    const response = await fetch(url, {
      headers: { "X-API-KEY": apiKey },
      cache: "no-store",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(7000),
    });
    if (!response.ok) return manual();

    const result = await response.json() as { code?: number; data?: { cpf?: string; nome?: string; data_nascimento?: string } };
    const data = result.data;
    const name = typeof data?.nome === "string" ? data.nome.trim().replace(/\s+/g, " ") : "";
    const birthDate = typeof data?.data_nascimento === "string" ? data.data_nascimento : "";
    const birth = /^\d{4}-\d{2}-\d{2}$/.test(birthDate) ? new Date(`${birthDate}T12:00:00Z`) : null;
    if (result.code !== 200 || sanitizeCpf(data?.cpf || "") !== cpf || name.length < 2 || name.length > 120 || !birth || Number.isNaN(birth.getTime()) || birth.toISOString().slice(0, 10) !== birthDate || birth > new Date()) return manual();

    return NextResponse.json({ status: "found", name, birthDate }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return manual();
  }
}
