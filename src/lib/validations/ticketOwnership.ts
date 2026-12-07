import { z } from "zod";

const cpf = z.string().max(14).transform((value) => value.replace(/\D/g, ""))
  .refine((value) => /^\d{11}$/.test(value) && !/^(\d)\1{10}$/.test(value), "CPF inválido.");

export const pixRecipientsSchema = z.array(cpf).max(9).default([]);

export const transferTicketSchema = z.object({
  ticketId: z.string().regex(/^SINTONIA-10A-[A-Z0-9-]{4,40}$/),
  cpf,
});
