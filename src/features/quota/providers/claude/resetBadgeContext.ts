import { createContext } from 'react';
import type { AnthropicResetGrant, AnthropicResetWindow } from '@/services/api/claudeResetGrants';

export interface ClaudeResetBadges {
  grants: readonly AnthropicResetGrant[];
  canConfirm: (window: AnthropicResetWindow) => boolean;
  /** Opens the confirmation dialog; spends nothing by itself. */
  confirm: (window: AnthropicResetWindow) => void;
}

/** Supplied by the card that owns the grant reads; absent elsewhere. */
export const ClaudeResetBadgeContext = createContext<ClaudeResetBadges | null>(null);
