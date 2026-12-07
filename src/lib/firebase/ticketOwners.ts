import type { Firestore } from "firebase-admin/firestore";
import { getAdminAuth } from "@/lib/firebase/admin";

export interface TicketOwner {
  userId: string;
  userEmail: string;
  userName: string;
  userCpf: string;
  userAge?: number;
  userBirthDate?: string;
}

export function cleanCpf(value: unknown): string {
  return typeof value === "string" ? value.replace(/\D/g, "") : "";
}

export async function hasActiveTicket(db: Firestore, owner: TicketOwner): Promise<boolean> {
  const formatted = `${owner.userCpf.slice(0, 3)}.${owner.userCpf.slice(3, 6)}.${owner.userCpf.slice(6, 9)}-${owner.userCpf.slice(9)}`;
  const [byUid, byCpf, byFormatted] = await Promise.all([
    db.collection("ingressos").where("userId", "==", owner.userId).get(),
    db.collection("ingressos").where("userCpf", "==", owner.userCpf).get(),
    db.collection("ingressos").where("userCpf", "==", formatted).get(),
  ]);
  return [...byUid.docs, ...byCpf.docs, ...byFormatted.docs].some((doc) => doc.data().status !== "cancelled");
}

export async function findTicketOwnerByCpf(db: Firestore, cpfInput: unknown): Promise<TicketOwner | null> {
  const cpf = cleanCpf(cpfInput);
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return null;
  const formatted = `${cpf.slice(0, 3)}.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-${cpf.slice(9)}`;
  const [plain, legacy] = await Promise.all([
    db.collection("usuarios").where("cpf", "==", cpf).limit(2).get(),
    db.collection("usuarios").where("cpf", "==", formatted).limit(2).get(),
  ]);
  const matches = new Map([...plain.docs, ...legacy.docs].map((doc) => [doc.id, doc]));
  if (matches.size !== 1) return null;
  const data = [...matches.values()][0].data();
  const userId = String(data.uid || "");
  if (!userId || !data.email || !data.nome) return null;
  let verifiedEmail = String(data.email).toLowerCase().trim();
  try {
    const authUser = await (await getAdminAuth()).getUser(userId);
    if (authUser.disabled) return null;
    verifiedEmail = String(authUser.email || verifiedEmail).toLowerCase().trim();
  } catch { return null; }
  return {
    userId,
    userEmail: verifiedEmail,
    userName: String(data.nome).trim(),
    userCpf: cpf,
    userAge: typeof data.idade === "number" ? data.idade : undefined,
    userBirthDate: typeof data.dataNascimento === "string" ? data.dataNascimento : undefined,
  };
}
