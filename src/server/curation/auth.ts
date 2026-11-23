import { createHmac, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import type { CurationRole } from './catalog.js';
import {
  createSetupCode,
  pinMatchesHash,
  readOrCreateSessionSecret,
  readPinHash,
  removeSetupCode,
  removeVipPin,
  writePinHash,
  type CurationPaths,
} from './storage.js';

/** The session tokens a browser presented, read from its cookies. */
export interface PresentedTokens {
  curator: string | null;
  vip: string | null;
}

/**
 * Who may curate and who may see private photos: the curator PIN (from
 * the environment, or chosen on /curate with the one-time setup code),
 * the VIP PIN for authorized guests, and the session tokens both earn.
 *
 * Tokens are HMACs of the PIN hash under a per-folder secret, so changing
 * a PIN signs out every browser that used the old one. This module knows
 * nothing about HTTP; routes turn tokens into cookies.
 */
export class CurationAuth {
  private secret = '';
  private pinHash: string | null = null;
  private vipPinHash: string | null = null;
  private vipPinMtimeMs: number | null = null;
  private setupCode: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly paths: CurationPaths,
    /** A PIN from the environment; without one the curator chooses it on /curate. */
    private readonly envPin: string | null,
    /** Called after a change that alters what a role may see. */
    private readonly onChange: () => void = () => undefined,
  ) {}

  async initialize(): Promise<void> {
    this.secret = await readOrCreateSessionSecret(this.paths);
    this.pinHash = await readPinHash(this.paths);
    await this.reloadVipPin();
    // No PIN yet: whoever chooses it must show this code, which only
    // someone with access to the server's log or files can read.
    this.setupCode = this.enabled ? null : await createSetupCode(this.paths);
  }

  /** Pick up a VIP PIN another process changed. */
  async refresh(): Promise<void> {
    if ((await statMtime(this.paths.vipPinFile)) !== this.vipPinMtimeMs) await this.reloadVipPin();
  }

  get enabled(): boolean {
    return this.envPin !== null || this.pinHash !== null;
  }

  /** The one-time setup code while no PIN exists, else null. */
  getSetupCode(): string | null {
    return this.enabled ? null : this.setupCode;
  }

  /** A VIP PIN is set, so guests can become authorized. */
  get vipPinSet(): boolean {
    return this.enabled && this.vipPinHash !== null;
  }

  /**
   * Choose the curator PIN on a server that has none yet, proving access
   * with the setup code. Returns the curator's session token.
   */
  choosePin(pin: string, code: string): Promise<{ token: string } | 'already_set' | 'code_invalid'> {
    return this.serialize(async () => {
      this.pinHash = await readPinHash(this.paths);
      if (this.enabled) return 'already_set';
      if (!this.setupCode || !safeEqual(code.trim(), this.setupCode)) return 'code_invalid';
      this.pinHash = await writePinHash(this.paths, pin.trim());
      this.setupCode = null;
      await removeSetupCode(this.paths);
      this.onChange();
      return { token: this.curatorToken() };
    });
  }

  /**
   * Set or change the VIP PIN. Every browser authorized with the old
   * one is signed out, since its token was signed with the old hash.
   */
  setVipPin(pin: string): Promise<'ok' | 'same_as_curator'> {
    return this.serialize(async () => {
      const entered = pin.trim();
      if (await this.matchesCuratorPin(entered)) return 'same_as_curator';
      this.vipPinHash = await writePinHash(this.paths, entered, this.paths.vipPinFile);
      this.vipPinMtimeMs = await statMtime(this.paths.vipPinFile);
      this.onChange();
      return 'ok';
    });
  }

  /** Turn authorized guests off, signing every one of them out. */
  clearVipPin(): Promise<void> {
    return this.serialize(async () => {
      await removeVipPin(this.paths);
      this.vipPinHash = null;
      this.vipPinMtimeMs = null;
      this.onChange();
    });
  }

  /**
   * The role and session token a PIN earns: the curator PIN makes a
   * curator, the VIP PIN an authorized guest. Null for a wrong PIN.
   */
  async login(pin: string): Promise<{ role: 'curator' | 'vip'; token: string } | null> {
    const entered = pin.trim();
    if (await this.matchesCuratorPin(entered)) return { role: 'curator', token: this.curatorToken() };
    const vipToken = this.vipToken();
    if (vipToken !== null && (await pinMatchesHash(entered, this.vipPinHash!))) {
      return { role: 'vip', token: vipToken };
    }
    return null;
  }

  /** The role the presented tokens prove; everyone is a viewer while curation is off. */
  roleOf(tokens: PresentedTokens): CurationRole {
    if (!this.enabled) return 'viewer';
    if (tokens.curator !== null && safeEqual(tokens.curator, this.curatorToken())) return 'curator';
    const vipToken = this.vipToken();
    return vipToken !== null && tokens.vip !== null && safeEqual(tokens.vip, vipToken) ? 'vip' : 'viewer';
  }

  private async reloadVipPin(): Promise<void> {
    this.vipPinMtimeMs = await statMtime(this.paths.vipPinFile);
    this.vipPinHash = await readPinHash(this.paths, this.paths.vipPinFile);
  }

  private async matchesCuratorPin(entered: string): Promise<boolean> {
    return this.envPin !== null
      ? safeEqual(entered, this.envPin)
      : this.pinHash !== null && (await pinMatchesHash(entered, this.pinHash));
  }

  private curatorToken(): string {
    return createHmac('sha256', this.secret)
      .update(this.envPin ?? this.pinHash ?? '')
      .digest('base64url');
  }

  /** Signed with the VIP PIN's hash, so changing the PIN revokes it. */
  private vipToken(): string | null {
    if (!this.vipPinSet) return null;
    return createHmac('sha256', this.secret).update(`vip:${this.vipPinHash}`).digest('base64url');
  }

  private serialize<T>(run: () => Promise<T>): Promise<T> {
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }
}

async function statMtime(file: string): Promise<number | null> {
  try {
    return (await fs.stat(file)).mtimeMs;
  } catch {
    return null;
  }
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
