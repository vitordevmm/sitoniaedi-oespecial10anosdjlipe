const files = {
  sintonia: "logo-sintonia-360-escrita.png",
  especial: "logo-especial-10-anos-lipe.svg",
  ghve: "logo-ghve-branca.svg",
  rl: "logo-rl-producoes.svg",
} as const;

export function brandSrc(key: keyof typeof files, appUrl: string, embedded: boolean): string {
  return embedded ? `cid:brand-${key}` : `${appUrl}/assets/logos/${files[key]}`;
}

export function emailBrandHeader(appUrl: string, embedded: boolean): string {
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
    <tr><td align="center" style="padding-bottom: 6px;">
      <img src="${brandSrc("sintonia", appUrl, embedded)}" alt="Sintonia" width="112" style="display:block; width:112px; max-width:75%; height:auto; border:0;" />
    </td></tr>
    <tr><td align="center" style="font-size:10px; font-weight:800; letter-spacing:2.5px; text-transform:uppercase; color:#c9a227; padding-bottom:10px;">APRESENTA</td></tr>
    <tr><td align="center" style="padding-bottom:12px;">
      <img src="${brandSrc("especial", appUrl, embedded)}" alt="Especial 10 Anos DJ Lipe" width="185" style="display:block; width:185px; max-width:85%; height:auto; border:0;" />
    </td></tr>
  </table>`;
}

export function emailProducerLogos(appUrl: string, embedded: boolean): string {
  return `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 auto 10px auto;">
    <tr>
      <td align="center" style="padding:4px 10px;"><img src="${brandSrc("ghve", appUrl, embedded)}" alt="GHVE Eventos" width="82" style="display:block; width:82px; max-width:100%; height:auto; border:0;" /></td>
      <td align="center" style="padding:4px 10px;"><img src="${brandSrc("rl", appUrl, embedded)}" alt="RL Produções" width="58" style="display:block; width:58px; max-width:100%; height:auto; border:0;" /></td>
    </tr>
  </table>`;
}
