/**
 * Express `trust proxy` value from TRUST_PROXY. Default "loopback": only a proxy on the same machine
 * (cPanel/Passenger, nginx) may set X-Forwarded-For; a visitor connecting directly cannot spoof it.
 * Use a hop count ("1") or subnets ("loopback, 10.0.0.0/8") once the SuperHosting topology is confirmed.
 * "true" (trust everyone) is refused: it would let any visitor choose their own address.
 */
export function trustProxySetting(value: string | undefined): number | string | false {
  const setting = value?.trim() || "loopback";
  if (/^\d+$/.test(setting)) return Number(setting);
  if (setting === "false") return false;
  if (setting === "true") throw new Error('TRUST_PROXY=true would trust any client; use "loopback", a hop count or subnets.');
  return setting;
}

/** The visitor's IP as Express resolved it through the trusted proxies (`app.set("trust proxy", …)`); used for rate limits. */
export function clientAddress(request: { ip?: string; socket?: { remoteAddress?: string } }) {
  return (request.ip || request.socket?.remoteAddress || "unknown").slice(0, 128);
}
