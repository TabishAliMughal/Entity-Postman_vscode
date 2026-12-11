import * as mqtt from 'mqtt';

export interface MqttArgs { url: string; topic: string; payload?: string; qos: 0 | 1 | 2; retain: boolean; listenMs: number; username?: string; password?: string; log: (s: string) => void; rejectUnauthorized?: boolean }
export async function mqttSession(a: MqttArgs): Promise<{ received: { topic: string; payload: string; retain: boolean; qos: number }[] }> {
  const received: { topic: string; payload: string; retain: boolean; qos: number }[] = [];
  const c = await mqtt.connectAsync(a.url, { username: a.username, password: a.password, rejectUnauthorized: a.rejectUnauthorized ?? true, connectTimeout: 10000, reconnectPeriod: 0 }); a.log(`connected ${a.url}`);
  c.on('message', (t, p, pk) => { const m = { topic: t, payload: p.toString(), retain: pk.retain, qos: pk.qos }; received.push(m); a.log(`<- ${t} ${m.payload}${pk.retain ? ' (retained)' : ''} qos${pk.qos}`); });
  await c.subscribeAsync(a.topic, { qos: a.qos }); a.log(`subscribed ${a.topic} qos${a.qos}`);
  if (a.payload !== undefined) { await c.publishAsync(a.topic, a.payload, { qos: a.qos, retain: a.retain }); a.log(`-> ${a.topic} ${a.payload}`); }
  await new Promise((r) => setTimeout(r, a.listenMs)); await c.endAsync(); a.log('closed'); return { received };
}
