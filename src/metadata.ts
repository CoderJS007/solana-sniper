import axios from 'axios';
import { logger } from './logger';
import { METADATA_TIMEOUT_MS } from './config';

export interface TokenMetadata {
  name?: string;
  symbol?: string;
  image?: string;
  description?: string;
  twitter?: string;
  telegram?: string;
  website?: string;
}

export interface FilterResult {
  passed: boolean;
  reason: string;
  metadata: TokenMetadata | null;
  socials: { twitter: boolean; telegram: boolean; website: boolean };
}

function normalizeUri(uri: string): string {
  if (uri.startsWith('ipfs://')) {
    return `https://ipfs.io/ipfs/${uri.slice(7)}`;
  }
  return uri;
}

function hasValue(s: string | undefined): boolean {
  return typeof s === 'string' && s.trim().length > 0;
}

export async function fetchAndFilter(
  uri: string,
  name: string,
  symbol: string,
): Promise<FilterResult> {
  const url = normalizeUri(uri);

  let metadata: TokenMetadata | null = null;

  try {
    const res = await axios.get<TokenMetadata>(url, { timeout: METADATA_TIMEOUT_MS });
    metadata = res.data;
  } catch (err) {
    logger.warn('metadata_fetch_failed', { name, symbol, url, error: String(err) });
    return {
      passed: false,
      reason: 'Metadata fetch failed or timed out',
      metadata: null,
      socials: { twitter: false, telegram: false, website: false },
    };
  }

  const socials = {
    twitter:  hasValue(metadata.twitter),
    telegram: hasValue(metadata.telegram),
    website:  hasValue(metadata.website),
  };

  // Pass if twitter OR website is present
  const passed = socials.twitter || socials.website;

  return {
    passed,
    reason: passed ? 'Socials present' : 'No Twitter or website found',
    metadata,
    socials,
  };
}
