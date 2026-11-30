import QRCode from "qrcode";

const SPECIAL_LOGO = "/assets/logos/logo-especial-10-anos-lipe.svg";

export function loadTicketImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Não foi possível carregar a imagem: ${src}`));
    image.src = src;
  });
}

export async function createBrandedQr(payload: string, size: number): Promise<string> {
  const qr = await QRCode.toDataURL(payload, {
    width: size,
    margin: 3,
    color: { dark: "#07090d", light: "#ffffff" },
    errorCorrectionLevel: "H",
  });
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas indisponível");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(await loadTicketImage(qr), 0, 0, size, size);

  try {
    const logo = await loadTicketImage(SPECIAL_LOGO);
    const diameter = size * 0.19;
    const center = size / 2;
    ctx.save();
    ctx.beginPath();
    ctx.arc(center, center, diameter / 2 + size * 0.012, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(center, center, diameter / 2, 0, Math.PI * 2);
    ctx.fillStyle = "#0b1930";
    ctx.fill();
    ctx.shadowColor = "rgba(0,0,0,0.9)";
    ctx.shadowBlur = size * 0.012;
    const ratio = Math.min((diameter * 0.86) / logo.width, (diameter * 0.86) / logo.height);
    const width = logo.width * ratio;
    const height = logo.height * ratio;
    ctx.drawImage(logo, center - width / 2, center - height / 2, width, height);
    ctx.restore();
  } catch {
    // O código permanece legível mesmo se a marca não carregar.
  }
  return canvas.toDataURL("image/png");
}
