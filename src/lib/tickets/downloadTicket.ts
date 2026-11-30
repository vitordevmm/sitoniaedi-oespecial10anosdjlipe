import { createBrandedQr, loadTicketImage } from "./brandedQr";
import { Ticket } from "@/types/ticket";

/**
 * Faz o download do ingresso completo em alta resolução (PNG),
 * contendo o QR Code gigante e todos os dados de identificação do titular.
 */
export async function downloadTicketPass(
  ticket: Ticket,
  profileData?: { nome?: string; cpf?: string }
): Promise<void> {
  const finalName = ticket.userName || profileData?.nome || "Titular Oficial";
  const finalCpf = ticket.userCpf || profileData?.cpf || "";
  const finalNum = ticket.ticketNumberFormatted || `#${String(ticket.ticketNumber || 1).padStart(4, "0")}`;

  const qrDataUrl = await createBrandedQr(ticket.qrPayload || ticket.id, 600);

  const canvas = document.createElement("canvas");
  canvas.width = 800;
  canvas.height = 1120;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  // 1. Fundo escuro premium
  ctx.fillStyle = "#07090d";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.beginPath();
  ctx.roundRect(16, 16, 768, 1088, 32);
  ctx.fillStyle = "#101116";
  ctx.fill();

  // 2. Borda metálica dourada
  ctx.strokeStyle = "#c9a227";
  ctx.lineWidth = 6;
  ctx.stroke();

  // 3. Cabeçalho escuro com linha de brilho
  ctx.fillStyle = "#101116";
  ctx.beginPath();
  ctx.roundRect(24, 24, canvas.width - 48, 270, [24, 24, 0, 0]);
  ctx.fill();

  const grad = ctx.createLinearGradient(20, 20, canvas.width - 20, 20);
  grad.addColorStop(0, "#c9a227");
  grad.addColorStop(0.5, "#f5e6b8");
  grad.addColorStop(1, "#c9a227");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.roundRect(38, 40, canvas.width - 76, 5, 3);
  ctx.fill();

  const [sintonia, especial] = await Promise.all([
    loadTicketImage("/assets/logos/logo-sintonia-360-simbolo.png"),
    loadTicketImage("/assets/logos/logo-especial-10-anos-lipe.svg"),
  ]);
  ctx.drawImage(sintonia, 54, 60, 68, 90);
  const logoWidth = 300;
  const logoHeight = Math.min(130, logoWidth * especial.height / especial.width);
  ctx.drawImage(especial, 400 - logoWidth / 2, 54, logoWidth, logoHeight);

  // Título e Subtítulo
  ctx.fillStyle = "#f5e6b8";
  ctx.font = "bold 23px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(ticket.lotName || "1º Lote Oficial", canvas.width / 2, 220, 650);

  ctx.fillStyle = "#a8b2c3";
  ctx.font = "14px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
  ctx.fillText("VOUCHER OFICIAL DE ACESSO • PORTARIA CAPITU", canvas.width / 2, 250);

  // Setor
  ctx.fillStyle = "#f6f8fc";
  ctx.font = "bold 26px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
  ctx.fillText(ticket.sectorName || "Pista Geral & Bar Central", canvas.width / 2, 282, 650);

  // Número do Ingresso em destaque
  ctx.fillStyle = "#c9a227";
  ctx.font = "bold 20px monospace";
  ctx.fillText(finalNum, canvas.width / 2, 340);

  // Carrega e desenha o QR Code
  const img = await loadTicketImage(qrDataUrl);

  // Container branco do QR Code para leitura óptica perfeita
  const qrBoxSize = 500;
  const qrBoxX = (canvas.width - qrBoxSize) / 2;
  const qrBoxY = 366;

  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.roundRect(qrBoxX, qrBoxY, qrBoxSize, qrBoxSize, 18);
  ctx.fill();
  ctx.strokeStyle = "#c9a227";
  ctx.lineWidth = 4;
  ctx.stroke();

  // Desenha o QR Code centralizado dentro da moldura branca
  ctx.drawImage(img, qrBoxX + 15, qrBoxY + 15, qrBoxSize - 30, qrBoxSize - 30);

  // Identificação do Titular
  ctx.fillStyle = "#f6f8fc";
  ctx.font = "bold 22px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
  ctx.fillText(finalName, canvas.width / 2, 920, 680);

  if (finalCpf) {
    ctx.fillStyle = "#a8b2c3";
    ctx.font = "16px monospace";
    ctx.fillText(`CPF: ${finalCpf}`, canvas.width / 2, 948);
  }

  // Data e Local
  ctx.fillStyle = "#f5e6b8";
  ctx.font = "bold 18px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
  ctx.fillText("10 DE ABRIL DE 2027 • 22H", canvas.width / 2, 998);

  ctx.fillStyle = "#a8b2c3";
  ctx.font = "15px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
  ctx.fillText("CAPITU, TUPACIGUARA - MG", canvas.width / 2, 1028);

  // Aviso de Segurança na Base
  ctx.fillStyle = "#a8b2c3";
  ctx.font = "13px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
  ctx.fillText("Apresente este QR Code na portaria.", canvas.width / 2, 1066);

  // Dispara o download como imagem PNG
  canvas.toBlob((blob) => {
    if (!blob) return;
    const downloadUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const safeNum = finalNum.replace(/[^a-zA-Z0-9-]/g, "");
    link.download = `ingresso-sintonia-${safeNum}.png`;
    link.href = downloadUrl;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(downloadUrl);
  }, "image/png");
}

/**
 * Faz o download exclusivamente da imagem do QR Code puro em altíssima resolução (1000x1000 PNG).
 */
export async function downloadPureQrCode(ticket: Ticket): Promise<void> {
  const finalNum = ticket.ticketNumberFormatted || `#${String(ticket.ticketNumber || 1).padStart(4, "0")}`;

  const qrDataUrl = await createBrandedQr(ticket.qrPayload || ticket.id, 1000);

  const res = await fetch(qrDataUrl);
  const blob = await res.blob();
  const downloadUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  const safeNum = finalNum.replace(/[^a-zA-Z0-9-]/g, "");
  link.download = `qrcode-sintonia-${safeNum}.png`;
  link.href = downloadUrl;
  document.body.appendChild(link);
  link.click();
  setTimeout(() => {
    document.body.removeChild(link);
    URL.revokeObjectURL(downloadUrl);
  }, 200);
}

