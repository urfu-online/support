import type { BridgeChannel, BridgeConfig } from './types.js';

export class BridgeConfigError extends Error {
  constructor(public readonly missing: string[]) {
    super(`Missing required env: ${missing.join(', ')}`);
    this.name = 'BridgeConfigError';
  }
}

/** Проверяет наличие обязательных ENV и возвращает их значения. */
export function requireEnv<K extends string>(...names: K[]): Record<K, string> {
  const missing = names.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    throw new BridgeConfigError(missing);
  }
  return Object.fromEntries(names.map((name) => [name, process.env[name] as string])) as Record<K, string>;
}

export function loadBridgeConfig(channel: BridgeChannel): BridgeConfig {
  const { ZAMMAD_TOKEN: zammadToken, BRIDGE_OUTBOUND_SECRET: outboundSecret } = requireEnv(
    'ZAMMAD_TOKEN',
    'BRIDGE_OUTBOUND_SECRET',
  );
  return {
    channel,
    port: Number(process.env.PORT ?? '8080'),
    zammadUrl: (process.env.ZAMMAD_URL ?? 'http://zammad-web:3000').replace(/\/$/, ''),
    zammadToken,
    zammadGroupId: Number(process.env.ZAMMAD_GROUP_ID ?? '1'),
    redisUrl: process.env.REDIS_URL ?? 'redis://redis:6379',
    outboundSecret,
    ticketTitlePrefix: process.env.TICKET_TITLE_PREFIX ?? channel.toUpperCase(),
    endClosesTicket: (process.env.BRIDGE_END_CLOSES_TICKET ?? 'true').toLowerCase() !== 'false',
    goodbyeMessage:
      process.env.BRIDGE_GOODBYE_MESSAGE ??
      'Обращение закрыто. Напишите снова, если понадобится помощь.',
  };
}

/** /end, /закрыть, «закрыть обращение» и т.п. */
export function isEndCommand(text: string): boolean {
  const normalized = text.trim().toLowerCase().replace(/^\//, '');
  return (
    normalized === 'end' ||
    normalized === 'close' ||
    normalized === 'закрыть' ||
    normalized === 'стоп' ||
    normalized.startsWith('end ') ||
    normalized.startsWith('закрыть')
  );
}
