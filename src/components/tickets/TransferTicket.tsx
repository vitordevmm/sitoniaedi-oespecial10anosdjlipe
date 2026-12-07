"use client";

import { useState } from "react";
import { useAuth } from "@/context/AuthContext";
import { useConfirm } from "@/context/ConfirmContext";

export function TransferTicket({ ticketId }: { ticketId: string }) {
  const { user, refreshTickets } = useAuth();
  const { confirm } = useConfirm();
  const [open, setOpen] = useState(false);
  const [cpf, setCpf] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const transfer = async () => {
    const clean = cpf.replace(/\D/g, "");
    if (!user || clean.length !== 11) { setError("Informe o CPF completo da pessoa cadastrada."); return; }
    const approved = await confirm({
      title: "Transferir este ingresso?",
      description: `O ingresso sairá da sua conta e passará para a conta do CPF ${cpf}. Você não poderá desfazer essa ação. Só o novo titular poderá transferi-lo de volta.`,
      confirmText: "Confirmar transferência", cancelText: "Cancelar", variant: "warning",
    });
    if (!approved) return;
    setBusy(true); setError("");
    try {
      const res = await fetch("/api/tickets/transfer", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
        body: JSON.stringify({ ticketId, cpf: clean }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Falha na transferência.");
      setOpen(false); setCpf("");
      await refreshTickets();
    } catch (err) { setError(err instanceof Error ? err.message : "Falha na transferência."); }
    finally { setBusy(false); }
  };

  return <div className="w-full mt-2 text-left">
    <button type="button" onClick={() => setOpen(!open)} disabled={busy}
      className="w-full rounded-xl border border-[#c9a227]/50 px-3 py-2 text-xs font-bold text-[#f5e6b8] disabled:opacity-50">
      Transferir ingresso por CPF
    </button>
    {open && <div className="mt-2 space-y-2 rounded-xl border border-[#0b1930] bg-[#101116] p-3">
      <label className="block text-xs text-[#a8b2c3]">CPF do novo titular (precisa ter conta)
        <input value={cpf} onChange={(e) => setCpf(e.target.value)} inputMode="numeric" maxLength={14}
          placeholder="000.000.000-00" className="mt-1 w-full rounded-lg border border-[#c9a227]/40 bg-[#07090d] p-2 text-[#f6f8fc]" />
      </label>
      {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
      <button type="button" onClick={transfer} disabled={busy} className="w-full rounded-lg bg-[#c9a227] p-2 text-xs font-bold text-[#07090d] disabled:opacity-50">
        {busy ? "Transferindo..." : "Continuar"}
      </button>
    </div>}
  </div>;
}
