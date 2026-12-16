import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConversionQueue } from './conversion-queue';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('File des conversions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'eclesify-queue-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('ne fait jamais deux conversions en même temps, et les envois passent avant le rattrapage', async () => {
    const queue = new ConversionQueue(join(dir, 'a.lock'));
    let active = 0;
    let maxActive = 0;
    const order: string[] = [];
    const job = (name: string) => async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await sleep(20);
      order.push(name);
      active -= 1;
    };
    // « first » démarre tout de suite ; ensuite deux rattrapages, puis un envoi qui les double
    void queue.add(job('first'), 'high');
    void queue.add(job('low1'), 'low');
    void queue.add(job('low2'), 'low');
    void queue.add(job('upload'), 'high');
    await queue.whenIdle();
    expect(maxActive).toBe(1);
    expect(order).toEqual(['first', 'upload', 'low1', 'low2']);
  });

  it('une panne ne bloque pas la file', async () => {
    const queue = new ConversionQueue(join(dir, 'b.lock'));
    const order: string[] = [];
    void queue.add(() => Promise.reject(new Error('boom')), 'high');
    void queue.add(() => {
      order.push('after');
      return Promise.resolve();
    }, 'high');
    await queue.whenIdle();
    expect(order).toEqual(['after']);
  });

  it('deux files (deux processus) partageant le verrou se relaient', async () => {
    const lock = join(dir, 'c.lock');
    const q1 = new ConversionQueue(lock);
    const q2 = new ConversionQueue(lock);
    let active = 0;
    let maxActive = 0;
    const job = async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await sleep(30);
      active -= 1;
    };
    await Promise.all([q1.add(job), q2.add(job), q1.add(job), q2.add(job)]);
    expect(maxActive).toBe(1);
  }, 30_000);
});
