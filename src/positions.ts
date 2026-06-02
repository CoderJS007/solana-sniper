import { Connection, PublicKey } from '@solana/web3.js';
import { getAssociatedTokenAddress, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from '@solana/spl-token';
import fs from 'fs';
import path from 'path';
import { DRY_RUN } from './config';

export interface Position {
  mint:              string;
  name:              string;
  entryLamports:     bigint;
  originalAmount:    bigint;
  tokenAmount:       bigint;
  entryTime:         number;
  tpLevel:           number;
  lastSellAttemptAt: number;
}

// Serialised form stored in JSON (bigint → string)
interface PositionJSON {
  mint:              string;
  name:              string;
  entryLamports:     string;
  originalAmount:    string;
  tokenAmount:       string;
  entryTime:         number;
  tpLevel:           number;
  lastSellAttemptAt: number;
}

const STORE_FILE = path.join(process.cwd(), 'positions.json');

export const positions = new Map<string, Position>();

// ── Persistence helpers ───────────────────────────────────────────────────────

function toJSON(p: Position): PositionJSON {
  return {
    ...p,
    entryLamports:  p.entryLamports.toString(),
    originalAmount: p.originalAmount.toString(),
    tokenAmount:    p.tokenAmount.toString(),
  };
}

function fromJSON(p: PositionJSON): Position {
  return {
    ...p,
    entryLamports:  BigInt(p.entryLamports),
    originalAmount: BigInt(p.originalAmount),
    tokenAmount:    BigInt(p.tokenAmount),
  };
}

function savePositions(): void {
  if (DRY_RUN) return; // never persist simulated positions to disk
  try {
    const data = Array.from(positions.values()).map(toJSON);
    fs.writeFileSync(STORE_FILE, JSON.stringify(data, null, 2));
  } catch {
    // non-fatal — worst case positions aren't persisted
  }
}

export function loadPositions(): void {
  try {
    if (!fs.existsSync(STORE_FILE)) return;
    const raw  = fs.readFileSync(STORE_FILE, 'utf-8');
    const data = JSON.parse(raw) as PositionJSON[];
    for (const p of data) {
      positions.set(p.mint, fromJSON(p));
    }
  } catch {
    // corrupt file — start fresh
  }
}

// ── Store operations (auto-save on every change) ──────────────────────────────

export function addPosition(p: Position): void {
  positions.set(p.mint, p);
  savePositions();
}

export function removePosition(mint: string): void {
  positions.delete(mint);
  savePositions();
}

// ── Token account lookup ──────────────────────────────────────────────────────

export async function findRawBalance(
  connection: Connection,
  mint: PublicKey,
  owner: PublicKey,
): Promise<string | null> {
  for (const programId of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
    try {
      const ata  = await getAssociatedTokenAddress(mint, owner, false, programId);
      const info = await connection.getTokenAccountBalance(ata);
      if (parseInt(info.value.amount) > 0) return info.value.amount;
    } catch {
      // not found under this program — try next
    }
  }
  return null;
}
