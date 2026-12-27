import dns from 'node:dns/promises';
import net from 'node:net';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata.goog',
]);

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function isBlockedIpv4(ip: string): boolean {
  const value = ipv4ToInt(ip);
  const inRange = (cidrBase: string, maskBits: number) => {
    const mask = maskBits === 0 ? 0 : (~0 << (32 - maskBits)) >>> 0;
    return (value & mask) === (ipv4ToInt(cidrBase) & mask);
  };

  return (
    inRange('0.0.0.0', 8) || // "this" network
    inRange('10.0.0.0', 8) || // RFC1918
    inRange('100.64.0.0', 10) || // CGNAT
    inRange('127.0.0.0', 8) || // Loopback
    inRange('169.254.0.0', 16) || // Link-local / cloud metadata (169.254.169.254)
    inRange('172.16.0.0', 12) || // RFC1918
    inRange('192.168.0.0', 16) // RFC1918
  );
}

function isBlockedIp(rawIp: string): boolean {
  const normalized = rawIp.trim().toLowerCase();

  // Unwrap IPv4-mapped IPv6 addresses:
  // both dotted-quad (::ffff:127.0.0.1) and URL-canonical hex (::ffff:7f00:1)
  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice(7);
    if (net.isIPv4(mapped)) {
      return isBlockedIpv4(mapped);
    }
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isBlockedIpv4(ipv4);
    }
  }

  if (net.isIPv4(normalized)) {
    return isBlockedIpv4(normalized);
  }

  if (net.isIPv6(normalized)) {
    if (normalized === '::1' || normalized === '::') return true;
    // Unique local (fc00::/7) and link-local (fe80::/10)
    if (/^(fc|fd)/i.test(normalized)) return true;
    if (/^fe[89ab]/i.test(normalized)) return true;
  }

  return false;
}

export function areLocalTargetsAllowed(): boolean {
  if (process.env.ALLOW_LOCAL_TARGETS === 'true') return true;
  if (process.env.ALLOW_LOCAL_TARGETS === 'false') return false;
  // Default to false in production, true in local development
  return process.env.NODE_ENV !== 'production';
}

export async function validateTargetSafety(targetUrl: URL): Promise<string | null> {
  if (areLocalTargetsAllowed()) {
    return null;
  }

  const hostname = targetUrl.hostname.replace(/^\[|\]$/g, '').toLowerCase();

  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local')
  ) {
    return `Target host "${hostname}" is blocked because ALLOW_LOCAL_TARGETS=false.`;
  }

  if (net.isIP(hostname) !== 0) {
    if (isBlockedIp(hostname)) {
      return `Target IP "${hostname}" is blocked (loopback, private, link-local, or metadata address) because ALLOW_LOCAL_TARGETS=false.`;
    }
    return null;
  }

  try {
    const records = await dns.lookup(hostname, { all: true });
    for (const record of records) {
      if (isBlockedIp(record.address)) {
        return `Target host "${hostname}" resolves to blocked IP "${record.address}" because ALLOW_LOCAL_TARGETS=false.`;
      }
    }
  } catch {
    return `Unable to resolve target host "${hostname}".`;
  }

  return null;
}
