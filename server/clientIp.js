// The visitor's own address, for the rate limits, login history and sign-up location.
//
// On Render, requests pass through Cloudflare first, so Express's req.ip is one
// of Cloudflare's servers: it changes between requests and is shared by
// strangers. Cloudflare puts the visitor's address in CF-Connecting-IP and
// replaces anything the visitor sent under that name. Only trusted on Render;
// anywhere else a visitor could make it up.
import { isIP } from 'node:net';

export function clientIp(req, res, next) {
  const ip = process.env.RENDER ? req.get('cf-connecting-ip')?.trim() : null;
  if (ip && isIP(ip)) Object.defineProperty(req, 'ip', { value: ip, configurable: true });
  next();
}
